/* ══════════════════════════════════════════════════════════════════════
   POST — bloom, underwater god rays, composite (ACES + sRGB)
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { makePass, camera } from './gfx.js';
import { GL_HEAD, GL_DEPTH, GL_NOISE } from './shaders/chunks.js';
import { TONEMAP_GLSL, TONEMAP_LABELS } from './shaders/tonemap.js';
import { B } from './config.js';
import { defineComponent } from './app/backends.js';

export const BLOOM_LEVELS = 5;

/* ── scene-colour + depth blit (gives the ocean a depth buffer to test) ─ */
export const blitPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uColor, uDepth;
layout(location=0) out vec4 oC;
void main(){ oC = texture(uColor, vUv); gl_FragDepth = texture(uDepth, vUv).r; }`,
  { uColor:{ value: null }, uDepth:{ value: null } },
  { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth });

/* ── bloom: threshold → 5× down → 5× additive tent up ────────────────── */
export const brightPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThresh, uKnee;
layout(location=0) out vec4 oC;
/* Clamp only the bloom source, never the scene itself.  The former 420×
   cap let the solar disc flood every mip and turn the complete frame white. */
vec3 tap(vec2 o){ return min(texture(uTex, vUv + o*uTexel).rgb, vec3(24.0)); }
void main(){
  vec3 c = (tap(vec2(-1,-1)) + tap(vec2(1,-1)) + tap(vec2(-1,1)) + tap(vec2(1,1)))*0.25;
  float br = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float s  = clamp(br - uThresh + uKnee, 0.0, 2.0*uKnee);
  s = s*s/(4.0*uKnee + 1e-4);
  oC = vec4(c*max(s, br - uThresh)/max(br, 1e-4), 1.0);
}`, { uTex:{ value: null }, uTexel:{ value: new THREE.Vector2() }, uThresh:{ value: 1.0 }, uKnee:{ value: 0.6 } });

export const downPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
layout(location=0) out vec4 oC;
vec3 t(vec2 o){ return texture(uTex, vUv + o*uTexel).rgb; }
void main(){
  vec3 c = t(vec2(0,0))*0.125;
  c += (t(vec2(-1,-1)) + t(vec2(1,-1)) + t(vec2(-1,1)) + t(vec2(1,1)))*0.125;
  c += (t(vec2(-2,0)) + t(vec2(2,0)) + t(vec2(0,-2)) + t(vec2(0,2)))*0.0625;
  c += (t(vec2(-2,-2)) + t(vec2(2,-2)) + t(vec2(-2,2)) + t(vec2(2,2)))*0.03125;
  c += (t(vec2(-1,0)) + t(vec2(1,0)) + t(vec2(0,-1)) + t(vec2(0,1)))*0.0625;
  oC = vec4(c, 1.0);
}`, { uTex:{ value: null }, uTexel:{ value: new THREE.Vector2() } });

export const upPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uRadius;
layout(location=0) out vec4 oC;
vec3 t(vec2 o){ return texture(uTex, vUv + o*uTexel*uRadius).rgb; }
void main(){
  vec3 c = t(vec2(0,0))*0.25;
  c += (t(vec2(-1,0)) + t(vec2(1,0)) + t(vec2(0,-1)) + t(vec2(0,1)))*0.125;
  c += (t(vec2(-1,-1)) + t(vec2(1,-1)) + t(vec2(-1,1)) + t(vec2(1,1)))*0.0625;
  oC = vec4(c, 1.0);
}`, { uTex:{ value: null }, uTexel:{ value: new THREE.Vector2() }, uRadius:{ value: 1.0 } });
upPass.mat.blending = THREE.AdditiveBlending;
upPass.mat.transparent = true;

/* ── underwater god rays: separable radial scatter ────────────────────
   Classic crepuscular-ray post done properly: bright-pass prefilter at
   half res, then TWO iterative radial blurs of 16 taps each toward the
   projected sun (≈256 effective taps) — smooth shafts, no banding, no
   per-pixel white-noise dither.                                        */
export const raysPrePass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uScene, uDepth;
uniform vec2  uSunUV;
uniform vec2  uTexel;
uniform float uSunVis, uStrength, uAspect, uUnder;
uniform vec3  uTint;
uniform float uGate;
layout(location=0) out vec4 oC;
vec3 tap(vec2 o){ return texture(uScene, clamp(vUv + o*uTexel, vec2(0.001), vec2(0.999))).rgb; }
void main(){
  /* 4-tap box: stabilises the half-res source */
  vec3 c = (tap(vec2(-0.5,-0.5)) + tap(vec2(0.5,-0.5))
          + tap(vec2(-0.5, 0.5)) + tap(vec2(0.5, 0.5)))*0.25;
  /* under water, pixels at the far plane are sky leaking past the ocean
     grid rim (the composite turns them into water body): they must not
     seed the light shafts as a bright "Snell window" band */
  if (uUnder > 0.5 && texture(uDepth, vUv).r >= 0.99999) c = vec3(0.0);
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  /* keep only bright transmission through the surface (Snell window, sun).
     uGate: underwater the whole window is the light source, so the gate
     must sit below its p50 luminance (~0.7 measured) or the shafts starve;
     above water the sky/fog already saturate, 0.30 keeps them out. */
  vec3 b = c*smoothstep(uGate, uGate + 1.2, lum);
  float dist = length((uSunUV - vUv)*vec2(uAspect, 1.0));
  float fall = exp(-dist*0.8);
  oC = vec4(b*uTint*(fall*uSunVis*uStrength*2.2), 1.0);
}`, { uScene:{ value: null }, uDepth:{ value: null }, uSunUV:{ value: new THREE.Vector2(0.5, 0.8) },
      uTexel:{ value: new THREE.Vector2() }, uSunVis:{ value: 0 }, uUnder:{ value: 0 },
      uStrength:{ value: 0.8 }, uAspect:{ value: 1 },
      uTint:{ value: new THREE.Vector3(0.25, 0.65, 0.7) },
      uGate:{ value: 0.30 } });

export const raysBlurPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2  uSunUV;
uniform float uRange;          // fraction of the path to the sun per pass
layout(location=0) out vec4 oC;
void main(){
  /* interleaved gradient noise: ordered dither, no white-noise sparkle */
  float ign = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 acc = vec3(0.0);
  float w = 1.0, tot = 0.0;
  for (int j = 0; j < 16; j++){
    float t = (float(j) + ign)*uRange*(1.0/16.0);
    acc += texture(uTex, mix(vUv, uSunUV, t)).rgb*w;
    tot += w; w *= 0.93;
  }
  oC = vec4(acc/tot, 1.0);
}`, { uTex:{ value: null }, uSunUV:{ value: new THREE.Vector2(0.5, 0.8) },
      uRange:{ value: 1.0 } });

/* ── volumetric low marine fog (screen-space raymarch, half-res) ──────
   A low bank hugging the sea surface: exponential height falloff × drifting
   fBm fog banks.  March in world space to the nearest surface (scene depth)
   or uMaxDist, integrating in-scatter (RGB) and transmittance (A).  Light
   reaching each sample is the direct sun through the fog column (its slant
   optical depth along the sun ray) plus a sky-ambient fill in the shadowed
   parts — so the bank is lit warm at dawn/dusk, white-grey at noon, and
   faintly moonlit at night, with the spectrum carried by the uniforms
   rather than a fixed tint.                                             */
export const fogPass = makePass(`${GL_HEAD}${GL_DEPTH}${GL_NOISE}
in vec2 vUv;
uniform sampler2D uDepth;
uniform vec2  uTexel;
uniform vec3  uCamPos, uSunDir, uSunColor, uAmbient;
uniform mat4  uProjInv, uViewInv;
uniform float uDensity, uFalloff, uMaxDist, uG, uTime, uSteps, uSunShadow, uMode, uJitter, uCeiling;
uniform vec2  uWind;              // horizontal drift of the fog banks
layout(location=0) out vec4 oC;

vec3 worldRay(vec2 uv){
  vec4 ndc = vec4(uv*2.0 - 1.0, 1.0, 1.0);
  vec4 v = uProjInv*ndc;
  v.xyz /= v.w;
  return normalize((uViewInv*vec4(v.xyz, 0.0)).xyz);
}

/* Hue-preserving soft knee on the integrated in-scatter (same shape as the
   sky core's circumsolar roll-off).  The march integrates sun radiance with
   a Henyey-Greenstein lobe; a thick bank lit by a low bright sun could push
   the horizon band past the sky's own radiance, which reads as a torn white
   stripe instead of mist.  uCeiling is derived on the CPU from the same
   ambient/sun uniforms, so the fog can never outshine the sky it sits in. */
vec3 knee(vec3 c, float lim){
  float pk = max(c.r, max(c.g, c.b));
  if (pk > lim){
    float d = pk - lim;
    c *= (lim + d/(1.0 + d/1.2))/max(pk, 1e-5);
  }
  return c;
}

/* density: exponential height falloff above sea level, modulated by
   2-octave fBm so the bank breaks into drifting patches */
float fogDensity(vec3 p){
  float h = exp(-max(p.y, 0.0)/uFalloff);
  vec2 xz = p.xz*0.012 + uWind*uTime;
  float n = fbm(xz, 2);
  return uDensity*h*(0.55 + 0.85*n);
}

void main(){
  vec3 rd = worldRay(vUv);
  float sceneD = linearZ(texture(uDepth, vUv).r);
  float end = min(sceneD, uMaxDist);

  if (uMode > 0.5){
    /* O(1) closed-form analytical height-integrated Beer-Lambert fog (no raymarch) */
    float y0 = max(uCamPos.y, 0.0);
    float H = max(uFalloff, 0.1);
    float k = rd.y / H;
    float h0 = exp(-y0 / H);
    float tau = abs(k) > 1e-5 ? (uDensity * h0 / k) * (1.0 - exp(-k * end)) : uDensity * h0 * end;
    tau = max(tau, 0.0);
    float T = exp(-tau);
    float mu = dot(rd, uSunDir);
    float hg = (1.0 - uG*uG)/pow(1.0 + uG*uG - 2.0*uG*mu, 1.5);
    float phase = 0.35 + 0.65*hg;
    vec3 L = uSunColor * phase + uAmbient;
    vec3 acc = (1.0 - T) * L;
    oC = vec4(knee(acc, uCeiling), T);
    return;
  }

  /* Aperiodic hash jitter breaks marching banding.  The old interleaved
     gradient noise is periodic in x (~15 px) and, at high fog density,
     that lattice surfaced as a visible grid over the whole frame; a 3D
     hash has no such period. */
  /* The third hash component is the TAA jitter index, so the march offset
     changes every frame instead of being frozen to the pixel. A static
     jitter turns the ray-march step into fixed structural noise that the
     history can never average out — visible as a standing ripple over the
     lower frame at high fog density. Keyed to the TAA cycle (not wall
     clock) so reference captures stay bit-reproducible. */
  vec3 h3 = vec3(gl_FragCoord.xy, uJitter);
  h3 = fract(h3*0.1031);
  h3 += dot(h3, h3.zyx + 31.32);
  float jit = fract((h3.x + h3.y)*h3.z);
  /* Blend the white-noise hash with interleaved-gradient noise: IGN's
     error is almost all above the 3×3 resolve's cut-off, so the spatial
     filter in the final composite removes it; the 30% hash share breaks
     IGN's ~15 px lattice before it can surface at high density. */
  float ign = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  jit = fract(ign + jit*0.3);
  float dt = uMaxDist/uSteps;
  vec3 acc = vec3(0.0);
  float T = 1.0;
  float t = jit*dt;
  for (int i = 0; i < 96; i++){
    if (float(i) >= uSteps || t > end || T < 0.01) break;
    vec3 p = uCamPos + rd*t;
    float dens = fogDensity(p);
    if (dens > 1e-5){
      float step = min(dt, end - t);
      float tau = dens*step;
      float Tr = exp(-tau);
      /* direct sun through the local bank: a soft mean-free-path self-shadow
         (denser patches shade the bank, thin gaps let the sun through).
         The full slant-column integral would zero the sun at low elevation
         and leave the bank dead-flat; the local term keeps the warm dawn
         glow near the solar azimuth. */
      float sunT = exp(-dens*uSunShadow);
      /* Henyey-Greenstein with an isotropic floor: the forward lobe
         brightens the bank toward the sun and when the sun is behind the
         camera */
      float mu = dot(rd, uSunDir);
      float hg = (1.0 - uG*uG)/pow(1.0 + uG*uG - 2.0*uG*mu, 1.5);
      float phase = 0.35 + 0.65*hg;
      vec3 L = uSunColor*sunT*phase + uAmbient;
      acc += T*(1.0 - Tr)*L;
      T *= Tr;
    }
    t += dt;
  }
  oC = vec4(knee(acc, uCeiling), T);
}`, { uDepth:{ value: null }, uTexel:{ value: new THREE.Vector2() },
      uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0,1,0) },
      uSunColor:{ value: new THREE.Vector3(1,1,1) }, uAmbient:{ value: new THREE.Vector3() },
      uProjInv:{ value: new THREE.Matrix4() }, uViewInv:{ value: new THREE.Matrix4() },
      uDensity:{ value: 0.0 }, uFalloff:{ value: 6.0 }, uMaxDist:{ value: 1200.0 },
      uG:{ value: 0.4 }, uTime:{ value: 0.0 }, uJitter:{ value: 0.0 }, uSteps:{ value: 32.0 },
      uSunShadow:{ value: 10.0 }, uWind:{ value: new THREE.Vector2() }, uMode:{ value: 0.0 },
      uCeiling:{ value: 1.4 },
      uNear:{ value: camera.near }, uFar:{ value: camera.far } });

/* tonemapping backends: shaders/tonemap.js (registry component "tonemap").
   Each backend is a GLSL snippet defining `vec3 tonemap(vec3 x)` applied
   to the linear scene colour AFTER exposure. Switching rebuilds the
   final-pass shader (one program recompile). */
function tonemapGLSL(id){ return TONEMAP_GLSL[id] || TONEMAP_GLSL.neutral; }

/* ── final composite: supersample resolve, underwater fog + rays, tonemap */
export function finalPassFS(tonemapId){
return `${GL_HEAD}${GL_DEPTH}
in vec2 vUv;
uniform sampler2D uScene, uBloom, uDepth, uRays, uFog, uAdapt;
uniform vec2 uTexel, uFogTexel;
uniform float uAEOn, uAEKey;       // measured auto-exposure: on flag, mid-grey key
uniform vec3  uAEBounds;           // (min gain, max gain, glare factor)
uniform mat4 uProjInv, uViewInv;
uniform float uExposure, uBloomStr, uUnder, uUWDensity, uTime, uVignette, uGrain, uRaysOn;
uniform float uFogOn;
uniform float uNightVision;    // scotopic factor: Purkinje shift + rod desaturation
uniform float uCamDepth;       // camera depth below the surface, m
uniform float uUWAbsorb;       // mean water absorption for depth grading
uniform float uSnow;           // marine-snow particle density
uniform float uWet;            // wet-lens factor: droplets after surfacing
uniform vec3 uUWColor;
layout(location=0) out vec4 oC;

/* ── wet lens: refracting droplets sliding down after surfacing ──────
   Two hash-cell layers; each cell may hold one droplet that refracts
   the scene (radial UV push) and slowly runs downward. Purely
   procedural, active only while uWet > 0 (~3 s after surfacing). */
vec2 lensDrops(vec2 uv){
  vec2 off = vec2(0.0);
  for (int L = 0; L < 2; L++){
    float sc = (L == 0) ? 7.0 : 13.0;
    vec2 g = uv*vec2(sc, sc*0.62);
    g.y += uTime*(0.015 + 0.030*float(L));           // drops run down
    vec2 id = floor(g), f = fract(g);
    float rn = fract(sin(dot(id, vec2(127.1, 311.7)))*43758.5453);
    if (rn < 0.62){
      vec2 c = vec2(0.25 + 0.5*fract(rn*13.7), 0.25 + 0.5*fract(rn*7.3));
      vec2 d = f - c;
      d.x *= 0.72;                                   // slightly elongated
      float r = 0.10 + 0.12*fract(rn*5.1);
      float m = smoothstep(r, r*0.35, length(d));
      off += d*m*2.4;
    }
  }
  return off*uWet*0.055;
}

${tonemapGLSL(tonemapId)}
vec3 toSRGB(vec3 c){
  return mix(c*12.92, 1.055*pow(max(c, vec3(0.0)), vec3(1.0/2.4)) - 0.055, step(vec3(0.0031308), c));
}
void main(){
  /* wet lens: droplet refraction bends the sample coordinate */
  vec2 uvW = vUv;
  if (uWet > 0.004) uvW = clamp(vUv + lensDrops(vUv), vec2(0.001), vec2(0.999));
  // tent resolve of the supersampled buffer
  vec3 col = texture(uScene, uvW).rgb*0.4;
  col += (texture(uScene, uvW + vec2( uTexel.x,  uTexel.y)*0.75).rgb
        + texture(uScene, uvW + vec2(-uTexel.x,  uTexel.y)*0.75).rgb
        + texture(uScene, uvW + vec2( uTexel.x, -uTexel.y)*0.75).rgb
        + texture(uScene, uvW + vec2(-uTexel.x, -uTexel.y)*0.75).rgb)*0.15;

  if (uUnder > 0.5){
    float raw = texture(uDepth, vUv).r;
    float d = linearZ(raw);
    /* Anything beyond the ocean mesh (raw depth at the far plane) is sky
       leaking past the grid rim, not water: treat it as an infinitely
       long water path so the horizon under the surface closes instead of
       showing a white band (underwater probe: HDR 2.9–3.9 at the frame
       edges where depth = far). */
    float f = raw >= 0.99999 ? 1.0 : 1.0 - exp(-d*uUWDensity);
    /* depth-graded water colour: looking down is darker and bluer than
       looking up toward the bright surface (light comes from above).
       The gradient follows the actual world-space ray elevation — the old
       vUv.y proxy tilted with camera roll/pitch, not with the light. */
    vec4 vray = uProjInv*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
    vec3 wray = normalize((uViewInv*vec4(vray.xyz/vray.w, 0.0)).xyz);
    float up = sat(wray.y*0.5 + 0.5);
    vec3 fog = uUWColor*(0.45 + 1.05*up);
    fog *= exp(-max(uCamDepth, 0.0)*uUWAbsorb*0.55);   // deeper = darker overall
    col = mix(col, fog, sat(f));
    if (uRaysOn > 0.5) col += texture(uRays, vUv).rgb;
    /* marine snow: drifting suspended particles, two parallax layers */
    if (uSnow > 0.003){
      vec2 w1 = vUv*vec2(38.0, 22.0) + vec2(uTime*0.010, uTime*0.055);
      vec2 w2 = vUv*vec2(90.0, 54.0) + vec2(-uTime*0.017, uTime*0.11);
      float s1 = pow(fract(sin(dot(floor(w1), vec2(127.1, 311.7)))*43758.5453), 60.0);
      float s2 = pow(fract(sin(dot(floor(w2), vec2(269.5, 183.3)))*28001.83), 60.0);
      vec2 f1 = fract(w1) - 0.5, f2 = fract(w2) - 0.5;
      float m1 = s1*exp(-dot(f1, f1)*9.0);
      float m2 = s2*exp(-dot(f2, f2)*9.0)*0.6;
      col += uUWColor*(m1 + m2)*uSnow*2.6;
    }
  }
  /* crepuscular rays above water (underwater branch adds its own) */
  if (uUnder < 0.5 && uRaysOn > 0.5) col += texture(uRays, vUv).rgb;
  /* volumetric low marine fog: transmittance attenuates the resolved scene,
     the in-scatter (RGB) adds the spectrally lit bank */
  if (uUnder < 0.5 && uFogOn > 0.5){
    /* Depth-aware 3×3 resolve of the half-res march.  The march is
       jittered per pixel (no temporal history behind it — it is applied
       after TAA), so without a spatial filter the dither reached the
       screen as coarse speckle (sunset probe: sky neighbour-difference 4.6
       LDR levels vs ≤0.9 in dither-free scenes).  Weights fall off with
       the log-depth gap so the bank does not bleed across the boat or the
       island edge. */
    float dc = linearZ(texture(uDepth, vUv).r);
    vec4 fa = vec4(0.0); float wa = 0.0;
    for (int y = -1; y <= 1; y++)
      for (int x = -1; x <= 1; x++){
        vec2 o = vec2(float(x), float(y))*uFogTexel;
        float dn = linearZ(texture(uDepth, vUv + o).r);
        float w = exp(-abs(log(max(dn, 1e-3)) - log(max(dc, 1e-3)))*4.0);
        fa += texture(uFog, vUv + o)*w; wa += w;
      }
    vec4 fg = fa/max(wa, 1e-4);
    col = col*fg.a + fg.rgb;
  }
  if (uBloomStr > 0.0001) col += texture(uBloom, vUv).rgb*uBloomStr;
  float expo = uExposure;
  if (uAEOn > 0.5){
    float ev = texelFetch(uAdapt, ivec2(0), 0).r;
    expo = clamp(uAEKey/max(exp2(ev), 1e-5), uAEBounds.x, uAEBounds.y)*uAEBounds.z;
  }
  col *= expo;

  /* ── scotopic vision (Purkinje): at night the rods take over — they
     cannot resolve colour and their peak sensitivity shifts toward
     blue (507 nm vs 555 nm photopic). Blend toward a rod-luminance
     monochrome tinted steel-blue. Bright sources (moon, its glitter
     path) locally re-engage the cones, so highlights keep colour. */
  if (uNightVision > 0.003){
    float rodLum = dot(col, vec3(0.104, 0.655, 0.241));  // scotopic weighting
    vec3  rodCol = rodLum*vec3(0.62, 0.78, 1.08);
    /* re-entry: rodLum*9 kept the cones off until the highlight was nearly
       white on screen — the lunar glitter path stayed colourless sludge.
       4.5 lets bright specular re-engage the cones as soon as it reads. */
    float cone   = sat(rodLum*4.5);                      // mesopic re-entry
    col = mix(col, mix(rodCol, col, cone*0.55), uNightVision);
  }
  col = tonemap(col);

  vec2 q = vUv - 0.5;
  col *= 1.0 - uVignette*dot(q, q)*1.35;
  col += (fract(sin(dot(vUv*vec2(1.0 + uTime), vec2(12.9898, 78.233)))*43758.5453) - 0.5)*0.0035*uGrain;
  oC = vec4(toSRGB(max(col, vec3(0.0))), 1.0);
}`;
}

export const finalPass = makePass(finalPassFS(B.tonemap), {
  uScene:{ value: null }, uBloom:{ value: null }, uDepth:{ value: null }, uRays:{ value: null },
  uFog:{ value: null },
  uTexel:{ value: new THREE.Vector2() }, uFogTexel:{ value: new THREE.Vector2() },
  uProjInv:{ value: new THREE.Matrix4() }, uViewInv:{ value: new THREE.Matrix4() },
  uAdapt:{ value: null }, uAEOn:{ value: 0 }, uAEKey:{ value: 0.18 }, uAEBounds:{ value: new THREE.Vector3(0.1, 4, 1) },
  uExposure:{ value: 1 }, uBloomStr:{ value: 0.4 },
  uUnder:{ value: 0 }, uUWDensity:{ value: 0.035 }, uTime:{ value: 0 }, uVignette:{ value: 0.34 },
  uGrain:{ value: 1 }, uRaysOn:{ value: 0 }, uFogOn:{ value: 0 }, uNightVision:{ value: 0 },
  uCamDepth:{ value: 0 }, uUWAbsorb:{ value: 0.15 }, uSnow:{ value: 0.6 }, uWet:{ value: 0 },
  uUWColor:{ value: new THREE.Vector3(0.02, 0.14, 0.18) },
  uNear:{ value: camera.near }, uFar:{ value: camera.far }
});

/* tonemap registry entry: switching rebuilds the final-pass shader
   (one program recompile, visible within a frame) */
defineComponent('tonemap',
  Object.fromEntries(Object.keys(TONEMAP_GLSL).map(id => [id, { label: TONEMAP_LABELS[id] }])),
  id => {
    finalPass.mat.fragmentShader = finalPassFS(id);
    finalPass.mat.needsUpdate = true;
  });
