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

step('building ocean grid…', 0.55);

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
  /* sub-grid capillary ripples (see FS micro-ripple block) */
  uWindSpeed:{ value: P.windSpeed },
  uRainMSS:{ value: 0.0 },      // rain ring-wave mean-square slope (app/weather.js)
  uMicro:{ value: [ new THREE.Vector4(), new THREE.Vector4(),
                    new THREE.Vector4(), new THREE.Vector4() ] },
  /* interactive ripple field */
  uRip:{ value: null }, uRipCenter:{ value: new THREE.Vector2() },
  uRipSize:{ value: RIP_SIZE }, uRippleAmp:{ value: 1.0 }, uUseRip:{ value: 1.0 },
  /* Rain "frosting": mean-square slope added by the impact-ring field
     (app/precip.js ringWaveMSS). Rain roughens the specular lobe — at
     50 mm/h the ring mss is ~40% of the Cox-Munk clean-surface mss at
     5 m/s, which is why heavy rain visibly dulls a calm sea. */
  uRainMSS:{ value: 0.0 },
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
              uShoreFoam,uWindSpeed,uRainMSS${REPRO_MODE ? ',uReproOutput' : ''};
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
  /* Radius from the first real-GPU profile:
     the regatta preset — the one that turns the wake up — is the most
     expensive scene at 22.8 ms, and this block is 3 wakeH taps per water
     pixel, each with an atan and an exp.

     The wedge amplitude decays as exp(-s/200)/(1+0.012s), so measured
     against the projected size of one pixel at 818 px and a 55° FOV it is
     already only 0.10 px tall at 300 m and 0.02 px at 450 m — far below
     anything the shading normal can express. The old 900 m radius paid for
     three transcendentals per pixel over a band where the result is
     provably invisible. Fade out over 300–450 m instead of cutting hard, so
     the wedge does not pop as the boat recedes. */
  if (uWakeAmp > 0.001 && dist < 450.0){
    float wakeFade = 1.0 - smoothstep(300.0, 450.0, dist);
    float e = 0.55;
    float w0 = wakeH(vW.xz);
    wakeG = vec2(wakeH(vW.xz + vec2(e, 0.0)) - w0,
                 wakeH(vW.xz + vec2(0.0, e)) - w0)/e*wakeFade;
    /* churned water along the wedge arms and close behind the stern */
    vec2 sq = wakeCoords(vW.xz);
    float arm = exp(-pow((abs(sq.y) - 0.36397*sq.x)*0.30, 2.0));
    float stern = exp(-sq.x*0.04)*exp(-sq.y*sq.y*0.06);
    /* Propeller wash: the screw leaves a band of aerated water astern that
       spreads slowly with distance, distinct from the Kelvin wedge itself.
       Beam grows ~3.5 cm per metre run; the bubbles outlive the wedge foam
       close in but decay faster than the arms. Adopted from
       arena/01a056eb, which had it and this branch did not. */
    float propBeam = 2.4 + sq.x*0.035;
    float propWash = exp(-sq.y*sq.y/(propBeam*propBeam))*exp(-sq.x*0.022);
    /* Smooth head/tail, not a hard window: the previous range test on sq.x
       clipped the foam abruptly, which is visible as a straight edge where
       the trail ends. */
    float fFade = smoothstep(0.0, 10.0, sq.x)*(1.0 - smoothstep(320.0, 420.0, sq.x));
    wakeF = sat(uWakeAmp*(arm*0.5*exp(-sq.x*0.007) + stern*1.4 + propWash*1.2))
            *fFade*wakeFade;
  }
  /* ---- micro-ripples: capillary tail below the grid's resolution -----
     The coarsest cascade (cell ~1.5 m) resolves nothing shorter than
     ~3 m. The spectrum's high-k Phillips band (5–50 cm capillary streaks)
     is added here as four analytic ripples — three wind-aligned at
     different scales plus one cross-wind decimeter wave — with the
     capillary-gravity dispersion ω=sqrt(g·k + (σ/ρ)·k³). They enter as
     extra slope, so the Jacobian denominator keeps applying. Slopes
     scale with wind speed (more capillaries at higher wind) and fade
     out beyond ~280 m where a 0.3 m ripple is sub-pixel. */
  vec2 ms = vec2(0.0);
  float mu = (0.35 + 0.085*max(0.0, uWindSpeed - 3.0))
             *(1.0 - smoothstep(40.0, 280.0, dist))
             *(0.3 + 0.7*vShoal);
  for (int i = 0; i < 4; i++){
    vec4 m4 = uMicro[i];
    float om = sqrt(9.81*m4.z + 7.3e-5*m4.z*m4.z*m4.z);
    ms += m4.xy*m4.w*cos(dot(m4.xy, vW.xz)*m4.z - om*uTime);
  }
  vec3 N = normalize(vec3(-(dv.x*sn + rip.y*rw*1.6 + wakeG.x + ms.x*mu)/(1.0 + dv.z), 1.0,
                          -(dv.y*sn + rip.z*rw*1.6 + wakeG.y + ms.y*mu)/(1.0 + dv.w)));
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
    /* rain: the ring-wave field of millions of impacts (λ 2–20 cm, far
       below the ripple texel) adds its mean-square slope to the specular
       lobe — Bliven 1997 / Balasubramaniam & Ruf 2020; 50 mm/h ≈ 0.012,
       40 % of the clean Cox–Munk mss at 5 m/s.  α² = 2·mss for a GGX-like
       lobe (Beckmann convention), hence the factor 2. */
    rough = clamp(sqrt(rough*rough + footVar + ripVar + 2.0*uRainMSS), rough, 0.42);
  }

  /* ---- foam: whitecaps (Jacobian) + ambient breakup + shoreline ------
     The raw whitecap field is a SOFT coverage map (binary recharge blurred
     over 9 taps, then summed across three cascades): it says "how much
     foam is here", not "which pixel is foam". Used directly as alpha it
     saturates to a flat cream plateau with a soft edge and combed
     streaks — the «белёсое» look. The block below thresholds it against a
     multi-scale breakup field so every patch resolves into cells, lace and
     gaps; the threshold is chosen so the mean alpha tracks the field
     (calibrated in JS: cov 0.3 → 0.21, 0.5 → 0.43, 0.8 → 0.79). */
  float foam = 0.0;
  if (uFoamAmount > 0.001){
    float cov = texture(uF0, vW.xz/uL0).r*0.7;
    if (uCasc > 1) cov += texture(uF1, vW.xz/uL1).r*n1;
    if (uCasc > 2) cov += texture(uF2, vW.xz/uL2).r*n2*0.85;
    cov = sat(cov*uFoamAmount);
    if (uIsland > 0.5){
      float bed = vBed;
      if (bed > -200.0){
        /* ── waterline wash ──────────────────────────────────────────────
           Foam belongs to the SWASH ZONE: water shallow enough to run up
           (the wd gate, riding the wave face) AND fenced to the beach by
           seabed height. The previous «beach» factor was 1 under water, so
           on a flat reef shelf (bed −0.5…−2.6 spanning hundreds of metres)
           the depth gate alone laid a noisy cream film over the whole flat
           in ANY weather — this term carries no wave energy of its own, so
           its extent has to be structural. face dies offshore over the
           shelf/lagoon and above the runup line on dry sand. */
        float wd = max(0.0, vW.y - bed);
        float shore = 1.0 - smoothstep(0.0, uShoreWidth, wd);
        shore *= smoothstep(-0.9, -0.25, bed) * (1.0 - smoothstep(0.15, 0.6, bed));
        shore *= max(0.0, 0.45 + 0.55*sin(wd*2.7 - uTime*1.7 + fbm(vW.xz*0.22, 3)*7.0));
        shore *= 0.55 + 0.75*fbm(vW.xz*0.55 + vec2(uTime*0.05, -uTime*0.04), 3);
        cov = min(1.15, cov + shore*1.05);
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
        cov = min(1.15, cov + vSurf.z*(face*1.6 + wash)*stk*0.85);
      }
      /* persistent swash trail (G13): the receding-water foam memory — shows
         where the wave JUST pulled back, fading over ~6 s.  shore.js now
         recharges only the flickering waterline band (the shelf can no
         longer saturate it), so this gate just fades the trail off the dry
         beach where the water surface is occluded anyway. */
      cov = min(1.15, cov + vShoreTrail*uShoreFoam*0.75*(1.0 - smoothstep(0.1, 0.7, bed)));
    }
    /* splash rings whiten slightly */
    cov = min(1.15, cov + abs(rip.x)*rw*2.5);
    /* propeller wash + wedge-arm whitening */
    cov = min(1.15, cov + wakeF*(0.55 + 0.45*fbm(vW.xz*0.7 + vec2(uTime*0.05), 3))*0.85);

    /* ── multi-scale breakup: clumps → wind-combed strands → cells ──────
       Wind-aligned coordinates (pa along the wind, pc across it) so the
       streaks stretch downwind. The finest octaves are kept only near
       the camera, where their cells exceed a pixel; far field falls back to
       clump+lace so foam stays coherent instead of shimmering. */
    vec2  wDir = normalize(uMicro[0].xy);    // wind-aligned (first capillary streak)
    float pa = dot(vW.xz, wDir), pc = dot(vW.xz, vec2(-wDir.y, wDir.x));
    float nB  = fbm(vec2(pa*0.045 + uTime*0.010, pc*0.130 - uTime*0.006), 3);
    float nM  = fbm(vec2(pa*0.250 - uTime*0.050 + 7.3, pc*0.640 + uTime*0.030), 3);
    float detail = 1.0 - smoothstep(60.0, 260.0, dist);
    float lace = 1.0 - abs(2.0*nM - 0.92);
    float pat = 0.5 + 1.30*(nB - 0.4375) + 0.60*detail*(lace - 0.795);
    float nF  = fbm(vec2(pa*0.950 + uTime*0.090 - 3.1, pc*2.100 - uTime*0.060), 2);
    pat += 0.80*detail*(nF - 0.375);
    float thr = 0.86 - 0.70*cov;             // cov→coverage: 0.3→0.21, 0.5→0.43, 0.8→0.79
    foam = smoothstep(thr - 0.09, thr + 0.09, pat)*(0.80 + 0.20*min(cov, 1.0));
  }

  /* ---- refraction, absorption, in-scattering ------------------------- */
  vec2 suv = gl_FragCoord.xy/uResolution;
  /* zenith ambient: cached 1×1 per-frame texture (identical for all pixels) */
  vec3 zenAmb = texelFetch(uZenith, ivec2(0), 0).rgb;
  /* cloud shadows: drifting dark patches — every direct-sun term dims */
  float cShad = cloudShadow(vW.xz, uCamPos.xz);
  vec3 sunC = uSunColor*cShad;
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
    /* Chromatic refraction (G2): three screen-space taps with a spectral
       dispersion.  In real sea water blue (shorter λ) has the higher index,
       so it refracts *more* than red and its image shifts *less* (closer to
       the surface normal); the two outer taps sit a fraction of the
       refraction offset apart and fringe red/blue on crests and along the
       Snell-window edge.  The physical index spread is ~0.6% — sub-pixel at
       screen scale — so uDispersion is an angular amplification that lifts
       it to a visible rim (0 = monochromatic).  The index magnitudes that
       drive the colour split are folded into uDispersion (a single slider)
       rather than read from a constant, because only the *ratio* of the
       R/G/B offsets survives the screen-space projection. */
    vec2 disp = off*uDispersion;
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
  if (uSSSStrength > 0.001){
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
    float crest = sat(vDisp.y*0.5 + 0.30);
    /* path through the crest: grows with crest height and when the sun is
       edge-on (low sun → light crosses the crest at a shallow angle) */
    float path = (0.25 + 1.4*crest)*(1.0 + 0.6*(1.0 - sat(dot(N, uSunDir))));
    /* Henyey–Greenstein forward lobe replacing the old pow4 */
    float mu = sat(dot(V, -rd));
    float g  = 0.55;
    float hg = (1.0 - g*g)/pow(1.0 + g*g - 2.0*g*mu, 1.5);
    vec3  T  = exp(-uAbsorb*path);                // spectral transmittance
    /* back-lit gate: only the far (sun-shadowed) side of the crest glows */
    float back  = sat(1.0 - dot(N, uSunDir));
    float sunUp = sat(uSunDir.y*4.0);
    /* Scotopic fade: this term is a stylised single-scatter (HG peak ≈7.7×
       at g 0.55, ×uSSSStrength) calibrated for the sun behind a crest.
       Under a low moon every crest is back-lit and the glow floods the
       whole body (measured 26× the sky at moonI 0.12).  At scotopic
       luminance the eye's contrast sensitivity collapses (CSF peak falls
       ~30× from photopic — Barten 1999), so a low-contrast diffuse glow is
       invisible while the high-contrast road remains; fade it with the
       same uNight the Purkinje term in post uses. */
    sssCol = sunC*T*hg*crest*back*sunUp*uSSSStrength*(1.0 - 0.85*uNight);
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
      vec4 clip = projectionMatrix*viewMatrix*vec4(pos, 1.0);
      if (clip.w <= 0.0) break;
      vec2 up = clip.xy/clip.w*0.5 + 0.5;
      if (up.x < 0.0 || up.x > 1.0 || up.y < 0.0 || up.y > 1.0) break;
      float pz = -(viewMatrix*vec4(pos, 1.0)).z;
      float sz = linearZ(texture(uSceneDepth, up).r);
      if (sz < pz && pz - sz < sl*3.0 + 1.5){
        /* binary refinement: the exponential march overshoots by up to a
           full step — bisect between the last two positions to land the
           sample on the true intersection (sharper, stable reflections) */
        vec3 lo = pos - R*sl, hi = pos;
        for (int k = 0; k < 5; k++){
          vec3 mid = (lo + hi)*0.5;
          vec4 mc = projectionMatrix*viewMatrix*vec4(mid, 1.0);
          vec2 mu = mc.xy/mc.w*0.5 + 0.5;
          float mz = -(viewMatrix*vec4(mid, 1.0)).z;
          if (linearZ(texture(uSceneDepth, mu).r) < mz) hi = mid; else lo = mid;
        }
        vec4 hc = projectionMatrix*viewMatrix*vec4(hi, 1.0);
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
       roughness single facets flash like sparks and bloom blows them up */
    float aF = 0.013 + uNight*0.045;
    float a  = max(rough, aF) + 0.0047; a *= a;
    vec3  H  = normalize(uSunDir + V);
    float nh = sat(dot(N, H)), nv = max(dot(N, V), 1e-3), nl = sat(dot(N, uSunDir));
    float D  = a*a/(PI*pow(nh*nh*(a*a - 1.0) + 1.0, 2.0));
    float kk = a*0.5;
    float G  = (nv/(nv*(1.0-kk)+kk))*(nl/(nl*(1.0-kk)+kk));
    float Fs = fresnel(sat(dot(H, V)));
    /* Energy bound: a mirror facet can at most reflect the photosphere's
       own radiance (solarDisc: uSolarColor·64·uSkyGain) times Fresnel and
       the local cloud transmittance.  The former flat 600 cap sat far
       above that, so single facets flashed as fireflies that TAA's
       neighbourhood clamp lets through. */
    /* At night the shading light is the moon, so the cap must be the MOON's
       photosphere, not the set sun's: uSolarColor carries the solar slant
       transmittance fx, which at −12° is (0.9, 0.2, 0.05) — deep red — and
       clamping the lunar lobe to it painted a red moon road (measured
       HDR 0.0245/0.0055/0.0083 on the road, capture night-v4).  A full moon
       is ~2500 cd/m² with a slightly warm regolith tint; the disc in
       shaders/sky/night.js is albedo·4·regolith ≈ 0.85 in HDR units, so
       the cap becomes that neutral radiance scaled by the same 64·skyGain
       basis as the sun, blended by uNight. */
    vec3 srcRad = mix(uSolarColor, vec3(0.90, 0.86, 0.78)*0.014, uNight);
    vec3 discRad = srcRad*(64.0*uSkyGain)*Fs*cShad;
    /* Moon road: under moonlight the specular lobe is boosted relative to
       the diffuse terms (sky.js keeps moonI low so the water BODY stays
       black as in nature; the road is what the eye actually sees).  The
       gain is applied inside the energy bound so the per-facet cap still
       holds.  ×7 at full night with moonI 0.045 puts the road at ≈0.08
       HDR ≈ 12× the moonlit sky (real moon roads: F(grazing)·L_moon·
       Ω_moon/Ω_lobe ≈ 0.05·2500 cd/m²·6e-5/0.05 ≈ 0.15 cd/m² against a
       0.003–0.01 cd/m² sky, i.e. 15–50×) while the body stays where the
       old calibration had it. */
    float moonGain = mix(1.0, 7.0, uNight);
    spec = min(sunC*(D*G*Fs)/(4.0*nv)*uGlitter*moonGain, discRad);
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
