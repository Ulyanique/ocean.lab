/* ══════════════════════════════════════════════════════════════════════
   OCEAN SURFACE — camera-centred exponential radial grid to the horizon.
   Infinite by construction: the grid follows the camera, cascades tile
   all of k-space.  Every shading component is individually switchable
   via uniforms (no shader recompilation, no quality loss when off).
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { OCEAN_RMIN, OCEAN_RMAX, CASC_L, TERRAIN_SIZE, RIP_SIZE, SHORE_SIZE, Q, P, N, REPRO_MODE } from "../config.js";
import { camera, step } from '../gfx.js';
import { SKY_U, SUN, mix2 } from '../sky.js';
import { terrainTex } from '../terrain.js';
import { GL_HEAD, GL_SKY, GL_NOISE, GL_DEPTH, GL_RIPPLE, GL_WAKE } from '../shaders/chunks.js';
import { GL_SURF } from '../shaders/surf.js';

step('building ocean grid…');

/* rebuildable radial grid — quality knob can change density at runtime */
export function buildOceanGeo(rings, segs){
  const geo = new THREE.BufferGeometry();
  const growth = Math.pow(OCEAN_RMAX / OCEAN_RMIN, 1 / rings);
  const nv = (rings + 1) * segs + 1;
  const pos = new Float32Array(nv * 3);
  let p = 3;                                   // vertex 0 = centre (0,0,0)
  for (let i = 0; i <= rings; i++){
    const r = OCEAN_RMIN * Math.pow(growth, i);
    for (let j = 0; j < segs; j++){
      const a = j / segs * Math.PI * 2;
      pos[p++] = Math.cos(a) * r; pos[p++] = 0; pos[p++] = Math.sin(a) * r;
    }
  }
  const idx = new Uint32Array(segs * 3 + rings * segs * 6);
  let q = 0;
  for (let j = 0; j < segs; j++){ idx[q++] = 0; idx[q++] = 1 + ((j + 1) % segs); idx[q++] = 1 + j; }
  for (let i = 0; i < rings; i++){
    const a0 = 1 + i * segs, a1 = 1 + (i + 1) * segs;
    for (let j = 0; j < segs; j++){
      const jn = (j + 1) % segs;
      idx[q++] = a0 + j; idx[q++] = a1 + jn; idx[q++] = a1 + j;
      idx[q++] = a0 + j; idx[q++] = a0 + jn; idx[q++] = a1 + jn;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

export const oceanU = mix2(SKY_U, {
  uCamPos:{ value: new THREE.Vector3() },
  uSunColor:{ value: SUN.color },
  uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
  uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
  uF0:{ value: null }, uF1:{ value: null }, uF2:{ value: null },
  uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
  uCasc:{ value: 3 },                                     // active cascade count
  uRingGrowth:{ value: Math.pow(OCEAN_RMAX/OCEAN_RMIN, 1/Q.meshRings) - 1 },
  uTerrain:{ value: terrainTex }, uTerrainSize:{ value: TERRAIN_SIZE },
  uIsland:{ value: 0.0 },                                 // 0 → infinite open ocean
  uSceneColor:{ value: null }, uSceneDepth:{ value: null },
  uResolution:{ value: new THREE.Vector2(1, 1) },
  uNear:{ value: camera.near }, uFar:{ value: camera.far },
  uTime:{ value: 0 },
  uAbsorb:{ value: new THREE.Vector3(0.34, 0.085, 0.048) },
  uScatter:{ value: new THREE.Vector3(0.06, 0.37, 0.42) },
  uFoamColor:{ value: new THREE.Vector3(0.92, 0.96, 0.98) },
  uSSSStrength:{ value: 1.5 }, uFoamAmount:{ value: 0.9 }, uShoreWidth:{ value: 2.6 },
  uRefract:{ value: 0.55 }, uUseRefract:{ value: 1.0 }, uDispersion:{ value: 0.6 },
  uSSR:{ value: 1.0 }, uSSRSteps:{ value: 40 },
  uUnderwater:{ value: 0.0 },
  uGlitter:{ value: 1.0 },
  /* night factor — MUST be fed from SUN.night every frame (main loop).  The
     FS reads it for the night roughness/energy of the sun(moon) specular and
     the absorption scaling; declared by the shared sky chunk, so a missing
     entry here silently reads 0 and every night-water branch stays dead. */
  uNight:{ value: 0.0 },
  /* storm coupling (app/storm.js + uniformSync):
     uFlash — lightning multi-stroke envelope, boosts the direct term coherently
              with the sky-dome glow (sky/core.js reads the same value);
     uRainN — rain rate normalised 0..1 (55 mm/h storm → 1): ring ripples,
              wind-wave damping and splash speckle below. */
  uFlash:{ value: 0.0 },
  uRainN:{ value: 0.0 },
  /* sub-grid capillary ripples (see FS micro-ripple block) */
  uWindSpeed:{ value: P.windSpeed },
  uMicro:{ value: [ new THREE.Vector4(), new THREE.Vector4(),
                    new THREE.Vector4(), new THREE.Vector4() ] },
  /* interactive ripple field */
  uRip:{ value: null }, uRipCenter:{ value: new THREE.Vector2() },
  uRipSize:{ value: RIP_SIZE }, uRippleAmp:{ value: 1.0 }, uUseRip:{ value: 1.0 },
  /* persistent shore swash memory (G13) — sampled in the VERTEX shader so it
     costs no fragment texture unit (the fragment shader sits at 15 of 16) */
  uShore:{ value: null },
  uShoreSize:{ value: SHORE_SIZE }, uShoreFoam:{ value: 1.0 },
  /* 1×1 per-frame zenith ambient cache (see app/zenith.js) */
  uZenith:{ value: null },
  /* parametric shoaling breaker on the island shelf (0 = off) */
  uSurf:{ value: 1.0 },
  /* Kelvin wake of the circling boat (see shaders/wake.js, boat.js) */
  uWakeAmp:{ value: 0.0 }, uBoatPhase:{ value: 0.0 },
  uBoatR:{ value: 650.0 }, uBoatU:{ value: 7.0 },
  /* Reference capture reroutes colour to encoded shading-normal + foam. */
  uReproOutput:{ value: 0.0 }
});

export const oceanMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: oceanU,
  vertexShader: `${GL_HEAD}${GL_RIPPLE}${GL_WAKE}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
uniform sampler2D uD0, uD1, uD2, uTerrain;
uniform sampler2D uShore;            // island-fixed swash memory (G13)
uniform float uShoreSize;
uniform float uL0, uL1, uL2, uTerrainSize, uIsland, uUseRip, uSurf, uTime;
uniform float uRingGrowth;           // (growth − 1) of the log-spaced ring grid
uniform int uCasc;
const float OCEAN_RMIN_M = ${OCEAN_RMIN.toFixed(2)};
out vec3 vW; out vec3 vDisp; out float vDist; out float vShoal; out float vViewZ;
out vec3 vSurf;                       // (breaker phase, amplitude, breaking)
out float vBed;                       // seabed height under this vertex (m, -400 = open water)
out float vShoreTrail;                // receding-swash foam memory (0..1)
float bedAt(vec2 p){
  vec2 uv = p/uTerrainSize + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -400.0;
  return textureLod(uTerrain, uv, 0.0).r;
}
${GL_SURF}
void main(){
  vec3 p = vec3(position.x + uCamPos.x, 0.0, position.z + uCamPos.z);
  float d = length(position.xz);
  float w0 = 1.0 - smoothstep(6000.0, 15000.0, d);
  float w1 = 1.0 - smoothstep(3000.0, 11000.0, d);
  float w2 = 1.0 - smoothstep( 300.0,  1600.0, d);
  /* vertex footprint = local ring spacing (radial) — pick the mip whose
     texel matches it so sub-grid waves average out instead of aliasing */
  float foot = max(d*uRingGrowth, OCEAN_RMIN_M);
  float lod0 = log2(max(foot*float(${N})/uL0, 1.0));
  float lod1 = log2(max(foot*float(${N})/uL1, 1.0));
  float lod2 = log2(max(foot*float(${N})/uL2, 1.0));
  vec3 disp = textureLod(uD0, p.xz/uL0, lod0).xyz*w0;
  if (uCasc > 1) disp += textureLod(uD1, p.xz/uL1, lod1).xyz*w1;
  if (uCasc > 2) disp += textureLod(uD2, p.xz/uL2, lod2).xyz*w2;
  float shoal = 1.0;
  vBed = -400.0;
  vSurf = vec3(0.0);
  if (uIsland > 0.5){
    float bed = bedAt(p.xz);
    vBed = bed;
    shoal = smoothstep(0.0, 9.0, -bed);
    disp.xz *= mix(0.12, 1.0, shoal);
    disp.y  *= mix(0.20, 1.0, shoal);
    vSurf = surfDisplace(p.xz, bed, disp);       // shoaling breaker (GL_SURF)
  }
  /* interactive ripples ride on top of the spectral field */
  if (uUseRip > 0.5) disp.y += rippleAt(p.xz).x;
  /* Kelvin wake of the circling boat */
  if (uWakeAmp > 0.001) disp.y += wakeH(p.xz);
  p += disp;
  /* persistent swash foam trail (G13): the receding-wave memory shows foam
     where the water has JUST pulled back (not covered now, but the buffer
     still holds a recent coverage). */
  float shoreTrail = 0.0;
  if (uIsland > 0.5 && vBed > -3.0){
    float coveredNow = step(0.0, p.y - vBed);
    vec2 suv = p.xz/uShoreSize + 0.5;
    shoreTrail = textureLod(uShore, suv, 0.0).r*(1.0 - coveredNow);
  }
  vShoreTrail = shoreTrail;
  vW = p; vDisp = disp; vShoal = shoal; vDist = d;
  vec4 mv = viewMatrix*vec4(p, 1.0);
  vViewZ = -mv.z;
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}${GL_NOISE}${GL_DEPTH}${GL_RIPPLE}${GL_WAKE}
in vec3 vW; in vec3 vDisp; in float vDist; in float vShoal; in float vViewZ;
in vec3 vSurf; in float vBed; in float vShoreTrail;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos, uSunColor, uAbsorb, uScatter, uFoamColor;
uniform sampler2D uV0,uV1,uV2,uF0,uF1,uF2,uSceneColor,uSceneDepth,uZenith;
uniform float uL0,uL1,uL2,uTerrainSize,uIsland,uTime,uFoamAmount,uShoreWidth,
              uSSSStrength,uRefract,uUseRefract,uDispersion,uSSR,uUnderwater,uGlitter,uUseRip,uSurf,
              uShoreFoam,uWindSpeed,uRainN${REPRO_MODE ? ',uReproOutput' : ''};
uniform vec4 uMicro[4];    /* (dirx, dirz, k 1/m, slope) — sub-grid capillary ripples */
uniform int uCasc, uSSRSteps;
uniform vec2 uResolution;
layout(location=0) out vec4 oC;

/* ── exact dielectric Fresnel (air→water, n = 1.34) ───────────────────
   R(θ) = ½(Rs² + Rp²) for unpolarised light.  Replaces Schlick
   (0.02 + 0.98·(1−ct)⁵), which underestimates reflectance by up to ~4
   percentage points near the Brewster/mid range and is wrong beyond it.
   F0 = ((n−1)/(n+1))² = 0.0211 at normal incidence, → 1 at grazing.
   One shared constant so the fresnel/refraction/Snell path use the same
   sea-water index. */
const float WATER_IOR = 1.34;
/* Spectral refractive indices of sea water across the visible band —
   blue (shorter λ) has the higher index, so it refracts *more* than red.
   R↔B spread ≈ 0.6% (real water: ~1.331 red → ~1.340 blue at the display
   primaries).  Used by the chromatic refraction taps below. */
const vec3 WATER_N = vec3(1.336, 1.340, 1.344);   // R, G, B
/* Relative R/B offset of the refraction tap, derived FROM those indices
   rather than assumed: the screen-space offset scales like the transmitted
   tangent, so to first order dδ/δ = −dn/n between two channels.  Red bends
   least (lowest n) so it lands furthest from the normal, blue the least —
   hence the ± split around the green tap below.  Keeping this tied to
   WATER_N means the constants above are the single source of truth instead
   of decoration next to a hand-tuned number. */
const float WATER_DISP_RB = (WATER_N.b - WATER_N.r)/WATER_N.g;   // ≈ 0.006
float fresnel(float cosTheta){
  cosTheta = clamp(cosTheta, 0.0, 1.0);
  float sin2 = 1.0 - cosTheta*cosTheta;
  float t = 1.0 - sin2/(WATER_IOR*WATER_IOR);   // cos² of the transmitted angle
  if (t < 0.0) return 1.0;                       // total internal reflection
  float cosT = sqrt(t);
  float rs = (cosTheta - WATER_IOR*cosT)/(cosTheta + WATER_IOR*cosT);
  float rp = (WATER_IOR*cosTheta - cosT)/(WATER_IOR*cosTheta + cosT);
  return 0.5*(rs*rs + rp*rp);
}

void main(){
  vec3  toEye = uCamPos - vW;
  float dist  = length(toEye);
  vec3  V     = toEye/max(dist, 1e-4);

  /* ---- surface normal from the cascade slope fields ------------------ */
  float n1 = 1.0 - smoothstep(2500.0, 9000.0, dist);
  float n2 = 1.0 - smoothstep( 260.0, 1500.0, dist);
  vec4 dv = texture(uV0, vW.xz/uL0);
  if (uCasc > 1) dv += texture(uV1, vW.xz/uL1)*n1;
  if (uCasc > 2) dv += texture(uV2, vW.xz/uL2)*n2;
  float sn = mix(0.22, 1.0, vShoal);
  /* ripple gradient perturbs the slope near the camera */
  vec4 rip = vec4(0.0);
  float rw = 0.0;
  if (uUseRip > 0.5){
    rip = rippleAt(vW.xz);
    rw  = (1.0 - smoothstep(30.0, 90.0, dist));
  }
  /* Kelvin wake: numerical gradient bends the normal so the wedge reads
     in reflections even where the vertex grid is coarse */
  vec2 wakeG = vec2(0.0);
  float wakeF = 0.0;
  if (uWakeAmp > 0.001 && dist < 900.0){
    float e = 0.55;
    float w0 = wakeH(vW.xz);
    wakeG = vec2(wakeH(vW.xz + vec2(e, 0.0)) - w0,
                 wakeH(vW.xz + vec2(0.0, e)) - w0)/e;
    /* churned water along the wedge arms and close behind the stern */
    vec2 sq = wakeCoords(vW.xz);
    float arm = exp(-pow((abs(sq.y) - 0.36397*sq.x)*0.30, 2.0));
    float stern = exp(-sq.x*0.04)*exp(-sq.y*sq.y*0.06);
    if (sq.x > 1.0 && sq.x < 420.0)
      wakeF = sat(uWakeAmp*(arm*0.5*exp(-sq.x*0.007) + stern*1.4));
  }
  /* ---- micro-ripples: capillary tail below the grid's resolution -----
     The coarsest cascade (cell ~1.5 m) resolves nothing shorter than
     ~3 m. The spectrum's high-k Phillips band (5–50 cm capillary streaks)
     is added here as four analytic ripples — three wind-aligned at
     different scales plus one cross-wind decimeter wave — with the
     capillary-gravity dispersion ω=sqrt(g·k + (σ/ρ)·k³). They enter as
     extra slope, so the Jacobian denominator keeps applying. Slopes
     scale with wind speed (more capillaries at higher wind) and fade
     out beyond ~280 m where a 0.3 m ripple is sub-pixel.
     RAIN adds two documented effects:
     • cm-scale ring ripples from drop impacts add high-frequency slope
       near the camera (they are ~5 cm wide — sub-pixel past ~200 m);
     • rain DAMPS short wind waves: droplets inject bubbles and turbulence
       that drain capillary energy — measured wave-height reduction of up
       to ~15 % at heavy rain (Tsimplis & Thorpe 1989, "The damping of
       short waves by rain", Nature; Reynolds-number argument in Katsaros
       & Buettner 1969).  We apply it to the micro slope only — the FFT
       spectrum itself stays the JONSWAP reference. */
  vec2 ms = vec2(0.0);
  float rainFade = (1.0 - smoothstep(50.0, 200.0, dist))*uRainN;
  float mu = (0.35 + 0.085*max(0.0, uWindSpeed - 3.0))*(1.0 - 0.30*rainFade)
             *(1.0 - smoothstep(40.0, 280.0, dist))
             *(0.3 + 0.7*vShoal);
  /* skip the capillary loop beyond its fade distance / off the shoal — the
     amplitude is exactly zero there, so the 4 iterations are pure waste */
  if (mu > 0.001){
    for (int i = 0; i < 4; i++){
      vec4 m4 = uMicro[i];
      float om = sqrt(9.81*m4.z + 7.3e-5*m4.z*m4.z*m4.z);
      ms += m4.xy*m4.w*cos(dot(m4.xy, vW.xz)*m4.z - om*uTime);
    }
  }
  vec3 N = normalize(vec3(-(dv.x*sn + rip.y*rw*1.6 + wakeG.x + ms.x*mu)/(1.0 + dv.z), 1.0,
                          -(dv.y*sn + rip.z*rw*1.6 + wakeG.y + ms.y*mu)/(1.0 + dv.w)));
  /* rain ring ripples: a 2-3 mm drop makes an expanding cm-scale ring that
     lives ~0.15 s (canonical rain-ripple phenomenology).  Each 1/14 m cell
     spawns one hashed drop; the ring's slope enters the normal directly.
     Amplitude from uRainN, camera-faded with rainFade (sub-pixel far). */
  if (rainFade > 0.003){
    vec2  cell = floor(vW.xz*14.0);
    float r1 = fract(sin(dot(cell, vec2(127.1, 311.7)))*43758.5453);
    float r2 = fract(sin(dot(cell + 41.0, vec2(269.5, 183.3)))*43758.5453);
    vec2  lp = fract(vW.xz*14.0) - vec2(r1, r2);
    float dd = length(lp);
    float ph = fract(uTime*6.5 + r1*7.0);        // drop phase, staggered
    float ring = sin((dd - ph)*38.0)*exp(-dd*9.0)*exp(-ph*3.5);
    N = normalize(N + vec3(lp.x/max(dd, 1e-3)*ring*rainFade*0.09, 0.0,
                           lp.y/max(dd, 1e-3)*ring*rainFade*0.09));
  }
  float facing = dot(V, N);

  /* microfacet roughness rises as we lose cascades to distance --------- */
  float lodBoost = (uCasc > 2) ? 0.0 : 0.05;      // fewer cascades ⇒ rougher micro-scale
  float rough = clamp(0.008 + lodBoost + 0.115*(1.0 - n2) + 0.075*(1.0 - n1), 0.006, 0.32);
  /* Toksvig-style pixel-footprint roughness: the slope variance the pixel
     integrates but the shading normal no longer resolves.  Screen-space
     derivatives of the (unnormalised) slope give the sub-pixel spread; the
     micro-ripple slope amplitude that faded out by distance is added back
     as variance, so the specular lobe widens exactly where the ripples
     stop being resolvable instead of collapsing to a razor-thin lobe that
     lights single fragments as fireflies (golden-hour/sun-gaze probes:
     isolated HDR 26–67 pixels on flat normals). */
  {
    vec2 slope = -N.xz/max(N.y, 1e-3);
    vec2 dsx = dFdx(slope), dsy = dFdy(slope);
    float footVar = 0.25*(dot(dsx, dsx) + dot(dsy, dsy));
    /* variance of the four analytic ripples at full strength (Σ s²/2 with
       the uMicro slopes) scaled by the wind factor, times the fraction that
       the distance fade removed from the shading normal */
    float muFull = 0.35 + 0.085*max(0.0, uWindSpeed - 3.0);
    float ripVar = 0.0021*muFull*muFull*(1.0 - sat(mu/max(muFull, 1e-3)));
    rough = clamp(sqrt(rough*rough + footVar + ripVar), rough, 0.42);
  }

  /* ---- foam: whitecaps (Jacobian) + ambient breakup + shoreline ------ */
  float foam = 0.0;
  if (uFoamAmount > 0.001){
    foam = texture(uF0, vW.xz/uL0).r*0.7;
    if (uCasc > 1) foam += texture(uF1, vW.xz/uL1).r*n1;
    if (uCasc > 2) foam += texture(uF2, vW.xz/uL2).r*n2*0.85;
    /* the breakup fbm only modulates a positive foam field: where the
       whitecap textures are exactly zero the 4-octave fbm result is
       discarded by the multiply anyway — skip it (calm open water) */
    if (foam > 0.0){
      float fn = fbm(vW.xz*0.85 + vec2(uTime*0.04, -uTime*0.03), 4);
      foam = sat(foam*uFoamAmount*(0.45 + 1.05*fn));
    }
    if (uIsland > 0.5){
      float bed = vBed;
      if (bed > -200.0){
        float wd = max(0.0, vW.y - bed);
        float shore = 1.0 - smoothstep(0.0, uShoreWidth, wd);
        shore *= 0.5 + 0.5*sin(wd*2.7 - uTime*1.7 + fbm(vW.xz*0.22, 3)*7.0);
        foam = sat(foam + shore*1.25);
      }
      /* ── breaker foam: whitewater rides the surf crest ──────────────
         vSurf = (phase, amplitude, breaking). Foam is born just ahead
         of the crest (spilling face), streaked by fbm along the front,
         and a residual wash lingers behind for a couple of radians. */
      if (uSurf > 0.001 && vSurf.z > 0.003){
        float cph  = cos(vSurf.x);
        float face = smoothstep(0.15, 0.95, cph);      // spilling front face
        float wash = smoothstep(-0.6, 0.4, cph)*0.45;  // trailing whitewater
        float stk  = 0.55 + 0.75*fbm(vW.xz*0.9 + vec2(uTime*0.10, -uTime*0.07), 3);
        foam = sat(foam + vSurf.z*(face*1.6 + wash)*stk);
      }
      /* persistent swash trail (G13): the receding-water foam memory — shows
         where the wave JUST pulled back, fading over ~6 s */
      foam = sat(foam + vShoreTrail*uShoreFoam);
    }
    /* splash rings whiten slightly */
    foam = sat(foam + abs(rip.x)*rw*4.5);
    /* propeller wash + wedge-arm whitening */
    foam = sat(foam + wakeF*(0.55 + 0.45*fbm(vW.xz*0.7 + vec2(uTime*0.05), 3)));
    /* rain splash speckle: every impact bursts into a millimetre bubble
       patch that whitens the surface for ~0.2 s.  Hashed per 0.8 m cell,
       flickering at 7 Hz — the same stochastic-dots trick procedural-foam
       write-ups use (e.g. the Voronoi/depth foam breakdowns), driven here
       by the physical drop population (uRainN), camera-faded. */
    if (uRainN > 0.02){
      float speck = fract(sin(dot(floor(vW.xz*1.25) + floor(uTime*7.0)*17.0,
                                  vec2(41.3, 289.1)))*43758.5453);
      foam = sat(foam + uRainN*0.10*step(0.93, speck)*(1.0 - smoothstep(30.0, 160.0, dist)));
    }
  }

  /* ---- refraction, absorption, in-scattering ------------------------- */
  vec2 suv = gl_FragCoord.xy/uResolution;
  /* zenith ambient: cached 1×1 per-frame texture (identical for all pixels) */
  vec3 zenAmb = texelFetch(uZenith, ivec2(0), 0).rgb;
  /* cloud shadows: drifting dark patches — every direct-sun term dims */
  float cShad = cloudShadow(vW.xz, uCamPos.xz);
  vec3 sunC = uSunColor*cShad;
  /* lightning: the stroke adds a cool-white direct term on the water,
     coherent with the sky-dome glow (both read uFlash).  Only the specular
     path should really see a source this high — but at flash intensities
     the foam/in-scatter floor lifting by the same amount is what the eye
     expects (everything flashes together). */
  sunC += vec3(0.62, 0.70, 0.85)*uFlash*0.45;
  vec3 inScat = uScatter*(sunC*0.30 + zenAmb*0.75);
  vec3 behind = vec3(0.0);
  vec3 refracted;
  if (uUseRefract > 0.5){
    float z0 = linearZ(texture(uSceneDepth, suv).r);
    vec2 off = N.xz*uRefract*min(0.09, 3.2/max(vViewZ, 1.0));
    vec2 ruv = clamp(suv + off, vec2(0.0015), vec2(0.9985));
    float zr = linearZ(texture(uSceneDepth, ruv).r);
    if (zr < vViewZ){ ruv = suv; zr = z0; }
    float path = max(zr - vViewZ, 0.0);
    /* Chromatic refraction (G2): three screen-space taps whose RELATIVE
       offsets come from water's spectral indices WATER_N.  Blue (higher n)
       bends the ray closer to the normal, so its image shifts *less* than
       red's — the two outer taps fringe red/blue on crests and along the
       Snell-window edge.  The physical red–blue index spread is
       WATER_DISP_RB ≈ 0.006, sub-pixel at screen scale; it is normalised
       out of uDispersion so the slider keeps its 0..1 range and its
       previous strength while the R:G:B ratio itself stays physical. */
    vec2 disp = off*uDispersion*(WATER_DISP_RB/0.006);
    vec3 col;
    col.r = texture(uSceneColor, clamp(ruv + disp, vec2(0.0015), vec2(0.9985))).r;
    col.g = texture(uSceneColor, ruv).g;
    col.b = texture(uSceneColor, clamp(ruv - disp, vec2(0.0015), vec2(0.9985))).b;
    behind = col;
    vec3 T = exp(-uAbsorb*min(path, 600.0));
    refracted = behind*T + inScat*(vec3(1.0) - T);
  } else {
    /* volumetric fallback: view-angle path through deep water — keeps the
       colour response identical for deep pixels, just skips the lookups  */
    float path = clamp(14.0/max(abs(V.y), 0.08), 8.0, 600.0);
    vec3 T = exp(-uAbsorb*path);
    refracted = inScat*(vec3(1.0) - T);
  }

  /* ---- subsurface scattering through wave crests (Poseidon-style) ---- */
  vec3 sssCol = vec3(0.0);
  /* back/sun/crest are the exact zero-terms of the final product — if any
     of them is zero the whole sssCol is zero, so skip refract/pow/exp. */
  float sssCrest = sat(vDisp.y*0.5 + 0.30);
  float sssBack  = sat(1.0 - dot(N, uSunDir));
  float sssSunUp = sat(uSunDir.y*4.0);
  if (uSSSStrength > 0.001 && sssCrest > 0.001 && sssBack > 0.001 && sssSunUp > 0.001){
    /* Sunlight refracts into the crest and is forward-scattered (HG,
       g≈0.55) while crossing a short translucent path.  A single spectral
       exponential exp(-uAbsorb·d) carries the colour — thin crest tips
       stay sun-gold (short path), thicker water turns jade (red absorbed)
       — so the flat uSSSColor is gone and the tint now follows the sun
       spectrum and the water's own absorption.  The far-face (water→air)
       exit transmittance is applied by the main composite's (1 − Fr)
       mix, so it is not double-counted here. */
    vec3  L  = normalize(-uSunDir);               // light travel direction
    vec3  rd = refract(L, N, 1.0/WATER_IOR);      // transmitted in-water beam
    /* path through the crest: grows with crest height and when the sun is
       edge-on (low sun → light crosses the crest at a shallow angle) */
    float path = (0.25 + 1.4*sssCrest)*(1.0 + 0.6*(1.0 - sat(dot(N, uSunDir))));
    /* Henyey–Greenstein forward lobe.  The raw lobe peaks ×7.65 at g=0.55
       — sun-facing crests flared far past the sky's own radiance and the
       open sea read brighter than the horizon (measured 3.7× in HDR).
       g=0.50 + the energy bound below keep the jade/gold gradient while
       bounding the peak to the water's radiance budget. */
    float mu = sat(dot(V, -rd));
    float g  = 0.50;
    float hg = (1.0 - g*g)/pow(1.0 + g*g - 2.0*g*mu, 1.5);
    vec3  T  = exp(-uAbsorb*path);                // spectral transmittance
    sssCol = sunC*T*hg*sssCrest*sssBack*sssSunUp*uSSSStrength;
    /* Energy bound: hue-preserving cap on the flare — the crest glow may
       reach ~1.5× the direct-sun transmittance but never a multiple of it. */
    sssCol = min(sssCol, sunC*T*sssCrest*(1.15 + 0.35*sssBack)*uSSSStrength);
  }

  /* ---- reflection: sky + screen-space ray march ---------------------- */
  vec3 R = reflect(-V, N);
  if (R.y < 0.0) R = normalize(vec3(R.x, -R.y*0.5, R.z));
  vec3 refl = skyRough(R, rough);

  if (uSSR > 0.5 && facing > 0.0){
    /* early-out: the march result is blended by Fresnel × (1−rough·3).
       Looking down at water Fresnel is ~0.02 and roughness kills the
       rest — for most pixels the potential SSR contribution is under
       0.5% and the 40-step march is wasted. Skip those pixels. */
    float ct0  = sat(max(dot(N, V), 1e-3));
    float Fr0  = fresnel(ct0);
    float wPot = Fr0*(1.0 - sat(rough*3.0));
    if (wPot > 0.005){
    vec3 pos = vW + N*0.06;
    float sl = max(0.4, dist*0.004);
    for (int i = 0; i < 64; i++){
      if (i >= uSSRSteps) break;
      pos += R*sl; sl *= 1.20;
      /* one view transform per step: clip = proj·(view·pos), pz = view z.
         The old code re-multiplied viewMatrix·pos for pz after already
         computing it inside clip — two identical matrix·vector products
         per march step. Reuse the single result. */
      vec4 vp = viewMatrix*vec4(pos, 1.0);
      vec4 clip = projectionMatrix*vp;
      if (clip.w <= 0.0) break;
      vec2 up = clip.xy/clip.w*0.5 + 0.5;
      if (up.x < 0.0 || up.x > 1.0 || up.y < 0.0 || up.y > 1.0) break;
      float pz = -vp.z;
      float sz = linearZ(texture(uSceneDepth, up).r);
      if (sz < pz && pz - sz < sl*3.0 + 1.5){
        /* binary refinement: the exponential march overshoots by up to a
           full step — bisect between the last two positions to land the
           sample on the true intersection (sharper, stable reflections) */
        vec3 lo = pos - R*sl, hi = pos;
        for (int k = 0; k < 5; k++){
          vec3 mid = (lo + hi)*0.5;
          vec4 mvp = viewMatrix*vec4(mid, 1.0);
          vec4 mc = projectionMatrix*mvp;
          vec2 mu = mc.xy/mc.w*0.5 + 0.5;
          float mz = -mvp.z;
          if (linearZ(texture(uSceneDepth, mu).r) < mz) hi = mid; else lo = mid;
        }
        vec4 hvp = viewMatrix*vec4(hi, 1.0);
        vec4 hc = projectionMatrix*hvp;
        up = clamp(hc.xy/hc.w*0.5 + 0.5, vec2(0.001), vec2(0.999));
        vec2 e = abs(up - 0.5)*2.0;
        float edge = 1.0 - sat(max(e.x, e.y)*7.0 - 6.0);
        refl = mix(refl, texture(uSceneColor, up).rgb, edge*(1.0 - sat(rough*3.0)));
        break;
      }
    }
    }
  }

  /* ---- sun specular (GGX, widened by solar disc) --------------------- */
  vec3 spec = vec3(0.0);
  if (uGlitter > 0.001){
    /* under moonlight widen the lobe and clamp the energy: with a razor
       roughness single facets flash like sparks and bloom blows them up.
       NOTE the shader's convention: a is squared again inside D (a*a both
       in the numerator and the (a*a-1) denominator term), so the EFFECTIVE
       roughness is a² — a nominal aF of 0.088 is an α_eff ≈ 0.008 razor.
       The night width needs aF ≈ 0.3 (α_eff ≈ 0.09) for the lunar glitter
       path to spread off the specular point into a visible stripe. */
    float aF = 0.013 + uNight*0.30;
    float a  = max(rough, aF) + 0.0047; a *= a;
    vec3  H  = normalize(uSunDir + V);
    float nh = sat(dot(N, H)), nv = max(dot(N, V), 1e-3), nl = sat(dot(N, uSunDir));
    float D  = a*a/(PI*pow(nh*nh*(a*a - 1.0) + 1.0, 2.0));
    float kk = a*0.5;
    float G  = (nv/(nv*(1.0-kk)+kk))*(nl/(nl*(1.0-kk)+kk));
    float Fs = fresnel(sat(dot(H, V)));
    /* Energy bound: a mirror facet can at most reflect the photosphere's
       own radiance (solarDisc: uSolarColor·64·uSkyGain) times Fresnel and
       the local cloud transmittance — the former flat 600 cap sat far
       above that, so single facets flashed as fireflies that TAA's
       neighbourhood clamp lets through.  At night the relevant
       photosphere is the LUNAR disc: in this renderer's compressed
       radiance budget (moonI 0.42 stands in for the real 400000× sun/moon
       ratio, see sky.js) the moon-disc reflection budget is 600·0.05 = 30,
       and the measured lunar glitter path lives just under it.  uNight is
       real here: it is fed per-frame from SUN.night (see oceanU note) —
       an earlier version of this line shipped with uNight unbound, which
       silently froze every night branch at its day value. */
    vec3 specCap = mix(uSolarColor*(64.0*uSkyGain)*Fs*cShad, vec3(30.0), uNight);
    spec = min(sunC*(D*G*Fs)/(4.0*nv)*uGlitter, specCap);
  }

  /* ---- composite ----------------------------------------------------- */
  float ct = sat(max(dot(N, V), 1e-3));
  float Fr = fresnel(ct);
  Fr *= (1.0 - foam*0.85);
  vec3 col = mix(refracted + sssCol, refl, Fr) + spec*(1.0 - foam*0.7);

  vec3 foamLit = uFoamColor*(sunC*(0.30 + 0.70*sat(dot(N, uSunDir)))
               + zenAmb*1.25);
  col = mix(col, foamLit, foam);

  /* ---- seen from below: Snell's window + total internal reflection --- */
  if (facing < 0.0){
    vec3 Nb = -N;
    vec3 rr = refract(-V, Nb, WATER_IOR);
    vec3 uc;
    /* what the underside mirrors: the water body below (in-scatter along
       the reflected path, darkening with depth) — never the bright sky */
    vec3 body = inScat*0.55;
    if (dot(rr, rr) < 1e-6){
      /* total internal reflection outside the ~97° Snell cone */
      uc = body;
    } else {
      /* Snell window: exact dielectric Fresnel for the water→air exit.
         By reciprocity R(θ_water) = R(θ_air), so the air-side cosine goes
         through the same fresnel(); transmittance collapses to zero at the
         critical angle, which gives the window its bright core and dark
         rim without an ad-hoc smoothstep. */
      float Ft = 1.0 - fresnel(sat(dot(rr, N)));
      uc = skyRough(normalize(rr), rough*0.5)*Ft + body*(1.0 - Ft);
    }
    uc = mix(uc, foamLit*0.8, foam*0.6);
    /* extinction along the underwater path: a distant surface patch is
       unreachable light — it dissolves into the water body */
    vec3 Tw = exp(-uAbsorb*min(dist*1.4, 600.0));
    uc = uc*Tw + inScat*0.85*(vec3(1.0) - Tw);
    col = uc;
  }

  /* ---- aerial perspective: spectral haze melts water into the sky -----
     Physical single-scatter transmittance from the shared sky extinction
     (Rayleigh + Mie + marine haze), so the water reddens at sunset and stays
     blue-hazed at noon, and the horizon dissolves seamlessly. */
  if (uUnderwater < 0.5){
    vec3 skyH = skyRough(-V, 0.10);
    vec3 T = aerialT(-V, dist);
    col = col*T + skyH*(vec3(1.0) - T);
  }
  ${REPRO_MODE
    ? 'vec4 normalFoam = vec4(N*0.5 + 0.5, foam);\n  oC = uReproOutput > 0.5 ? normalFoam : vec4(min(col, vec3(900.0)), 1.0);'
    : 'oC = vec4(min(col, vec3(900.0)), 1.0);'}
}`
});

export const oceanMesh = new THREE.Mesh(buildOceanGeo(Q.meshRings, Q.meshSegs), oceanMat);
oceanMesh.frustumCulled = false;

/* hot-swap grid density without touching the material */
export function rebuildOceanMesh(){
  const old = oceanMesh.geometry;
  oceanMesh.geometry = buildOceanGeo(Q.meshRings, Q.meshSegs);
  oceanU.uRingGrowth.value = Math.pow(OCEAN_RMAX/OCEAN_RMIN, 1/Q.meshRings) - 1;
  old.dispose();
}
