/* ══════════════════════════════════════════════════════════════════════
   SHORE SWASH MEMORY — persistent foam band + wet sand (G13)
   ══════════════════════════════════════════════════════════════════════
   A world-space grid fixed around the island (the terrain is always centred
   on the world origin) records how recently each patch of the swash zone was
   covered by water.  The field recharges to 1 where the surface currently
   covers the beach and decays with two time constants:
     channel R — fast (~6 s) — the lingering foam trail left behind as the
       surf recedes (sampled by ocean/surface.js),
     channel G — slow (~30 s) — the wet sand that dries over time (sampled
       by terrain.js).
   This is the "receding-wave memory" the shoreline lacked: the instantaneous
   waterline foam (surface.js) still shows where the wave IS, and this buffer
   shows where the wave JUST WAS, fading out.

   The island is static, so the grid never recentres — one world mapping
   `uv = p/SHORE_SIZE + 0.5` for the life of the session. */
import * as THREE from 'three';
import { CASC_L, TERRAIN_SIZE, SHORE_N, SHORE_SIZE, P } from '../config.js';
import { makePass, renderer, SIM_RT_TYPE } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';
import { GL_SURF } from '../shaders/surf.js';
import { terrainTex } from '../terrain.js';

/* Persistence: a foam patch on the swash lives ~6 s, the wet sand ~30 s. */
export const SHORE_TAU_FOAM = 6.0;
export const SHORE_TAU_WET = 30.0;

function shoreRT(){
  const rt = new THREE.WebGLRenderTarget(SHORE_N, SHORE_N, {
    type: SIM_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
const rtA = shoreRT(), rtB = shoreRT();
let cur = rtA, prv = rtB;

const shorePass = makePass(`${GL_HEAD}
uniform sampler2D uPrev;
uniform sampler2D uD0, uD1, uTerrain;
uniform float uN, uSize, uDt, uDecayR, uDecayG;
uniform float uSurf, uTerrainSize, uL0, uL1, uTime;
layout(location=0) out vec4 oC;

/* terrain height lookup — must precede GL_SURF (surfDisplace calls it) */
float bedAt(vec2 p){
  vec2 uv = p/uTerrainSize + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -400.0;
  return textureLod(uTerrain, uv, 0.0).r;
}
${GL_SURF}

void main(){
  vec2 uv = gl_FragCoord.xy/uN;
  vec2 wp = (uv - 0.5)*uSize;            // world xz, island centred at origin

  float bed = bedAt(wp);
  float shoal = smoothstep(0.0, 9.0, -bed);
  /* water height = spectral displacement (cascades 0+1, shoal-damped) + the
     surf breaker that drives the runup — mirroring the surface vertex shader */
  vec3 disp = textureLod(uD0, wp/uL0, 0.0).xyz + textureLod(uD1, wp/uL1, 0.0).xyz;
  disp.y *= mix(0.20, 1.0, shoal);
  if (uSurf > 0.001) surfDisplace(wp, bed, disp);
  float wd = disp.y - bed;

  /* covered = water currently over the shallow swash zone (waterline band).
     The lower bound stays above the permanently-submerged shelf: on a flat
     reef floor (bed −1…−2.6) the old −1.2 edge was always under water, so
     covered saturated to 1 and the foam trail re-painted the whole shelf
     even in a flat calm. The band now only flickers where waves actually
     draw the waterline back and forth. */
  float runup = smoothstep(-0.6, -0.15, bed)*(1.0 - smoothstep(0.5, 1.4, bed));
  float covered = step(0.0, wd)*runup;

  vec2 prev = textureLod(uPrev, uv, 0.0).rg;

  /* edge fade so a clamped border is always 0 (guards against an island
     grown past the grid by ISL.size — no infinite foam smear) */
  vec2 m = abs(uv - 0.5);
  float edge = 1.0 - smoothstep(0.46, 0.5, max(m.x, m.y));

  /* recharge to 1 while covered, decay after (max form = wet-when-covered,
     drying-when-exposed, matching the whitecap accumulator semantics) */
  float r = max(prev.r*exp(-uDt*uDecayR), covered)*edge;
  float g = max(prev.g*exp(-uDt*uDecayG), covered)*edge;
  oC = vec4(r, g, 0.0, 1.0);
}`, {
  uPrev:{ value:null }, uD0:{ value:null }, uD1:{ value:null }, uTerrain:{ value:terrainTex },
  uN:{ value:SHORE_N }, uSize:{ value:SHORE_SIZE }, uDt:{ value:0.016 },
  uDecayR:{ value:1/SHORE_TAU_FOAM }, uDecayG:{ value:1/SHORE_TAU_WET },
  uSurf:{ value:0 }, uTerrainSize:{ value:TERRAIN_SIZE },
  uL0:{ value:CASC_L[0] }, uL1:{ value:CASC_L[1] }, uTime:{ value:0 }
});

/* advance the swash memory one step (disp0/disp1 = the active displacement
   textures for cascades 0 and 1 — resRT or the WebGPU handoff) */
export function stepShore(dt, time, disp0, disp1){
  const u = shorePass.u;
  u.uPrev.value = prv.texture;
  u.uD0.value = disp0;
  u.uD1.value = disp1;
  u.uDt.value = Math.min(Math.max(dt, 0.0), 0.05);
  u.uDecayR.value = P.shoreDecay/SHORE_TAU_FOAM;
  u.uDecayG.value = P.shoreDecay/SHORE_TAU_WET;
  u.uSurf.value = P.surf;
  u.uTime.value = time;
  shorePass.to(cur);

  const tmp = cur; cur = prv; prv = tmp;
}

export function shoreTexture(){ return cur.texture; }
export function shoreTarget(){ return cur; }

export function clearShore(){
  renderer.setClearColor(0x000000, 1);
  [rtA, rtB].forEach(rt => { renderer.setRenderTarget(rt); renderer.clear(true, false, false); });
  renderer.setRenderTarget(null);
}
