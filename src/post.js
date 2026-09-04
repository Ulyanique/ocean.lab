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
uniform sampler2D uScene;
uniform vec2  uSunUV;
uniform vec2  uTexel;
uniform float uSunVis, uStrength, uAspect;
uniform vec3  uTint;
layout(location=0) out vec4 oC;
vec3 tap(vec2 o){ return texture(uScene, clamp(vUv + o*uTexel, vec2(0.001), vec2(0.999))).rgb; }
void main(){
  /* 4-tap box: stabilises the half-res source */
  vec3 c = (tap(vec2(-0.5,-0.5)) + tap(vec2(0.5,-0.5))
          + tap(vec2(-0.5, 0.5)) + tap(vec2(0.5, 0.5)))*0.25;
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  /* keep direct sun transmission through Snell window; distance from uSunUV
     filters out distant crests while letting central sunbeams form shafts */
  float dist = length((uSunUV - vUv)*vec2(uAspect, 1.0));
  float fall = exp(-dist*1.2);
  float thresh = 0.22 + 0.65*smoothstep(0.0, 0.8, dist);
  vec3 b = c*smoothstep(thresh, thresh + 1.2, lum);
  oC = vec4(b*uTint*(fall*uSunVis*uStrength*3.2), 1.0);
}`, { uScene:{ value: null }, uSunUV:{ value: new THREE.Vector2(0.5, 0.8) },
      uTexel:{ value: new THREE.Vector2() }, uSunVis:{ value: 0 },
      uStrength:{ value: 0.8 }, uAspect:{ value: 1 },
      uTint:{ value: new THREE.Vector3(0.25, 0.65, 0.7) } });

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
uniform float uDensity, uFalloff, uMaxDist, uG, uTime, uSteps, uSunShadow, uMode;
uniform vec2  uWind;              // horizontal drift of the fog banks
layout(location=0) out vec4 oC;

vec3 worldRay(vec2 uv){
  vec4 ndc = vec4(uv*2.0 - 1.0, 1.0, 1.0);
  vec4 v = uProjInv*ndc;
  v.xyz /= v.w;
  return normalize((uViewInv*vec4(v.xyz, 0.0)).xyz);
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
    oC = vec4(acc, T);
    return;
  }

  /* Interleaved Gradient Noise: smooth, ordered dither for raymarching */
  float ign = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float jit = fract(ign + mod(uTime*7.0, 1.0));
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
  oC = vec4(acc, T);
}`, { uDepth:{ value: null }, uTexel:{ value: new THREE.Vector2() },
      uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0,1,0) },
      uSunColor:{ value: new THREE.Vector3(1,1,1) }, uAmbient:{ value: new THREE.Vector3() },
      uProjInv:{ value: new THREE.Matrix4() }, uViewInv:{ value: new THREE.Matrix4() },
      uDensity:{ value: 0.0 }, uFalloff:{ value: 6.0 }, uMaxDist:{ value: 1200.0 },
      uG:{ value: 0.4 }, uTime:{ value: 0.0 }, uSteps:{ value: 32.0 },
      uSunShadow:{ value: 10.0 }, uWind:{ value: new THREE.Vector2() }, uMode:{ value: 0.0 },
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
uniform sampler2D uScene, uBloom, uDepth, uRays, uFog;
uniform vec2 uTexel;
uniform float uExposure, uBloomStr, uUnder, uUWDensity, uTime, uVignette, uGrain, uRaysOn;
uniform float uFogOn;
uniform float uNightVision;    // scotopic factor: Purkinje shift + rod desaturation
uniform float uCamDepth;       // camera depth below the surface, m
uniform float uUWAbsorb;       // mean water absorption for depth grading
uniform float uSnow;           // marine-snow particle density
uniform float uWet;            // wet-lens factor: droplets after surfacing
uniform vec3 uUWColor, uCamPos, uSunDir;
uniform mat4 uProjInv, uViewInv;   // world-ray reconstruction (underwater grading)
layout(location=0) out vec4 oC;

/* World-space view ray through this pixel (matches fogPass.worldRay). */
vec3 worldRayDir(vec2 uv){
  vec4 ndc = vec4(uv*2.0 - 1.0, 1.0, 1.0);
  vec4 v = uProjInv*ndc;
  v.xyz /= v.w;
  return normalize((uViewInv*vec4(v.xyz, 0.0)).xyz);
}

/* ── 3D dynamic suspended marine snow / plankton motes in world space ─ */
float marineSnow3D(vec3 ro, vec3 rd, float time, vec3 sunD){
  float total = 0.0;
  for (int L = 0; L < 3; L++){
    float depth = (L == 0) ? 2.2 : ((L == 1) ? 5.5 : 12.0);
    vec3 p = ro + rd*depth;
    vec3 drift = vec3(sin(time*0.45 + p.z*0.35)*0.35, -time*0.14, cos(time*0.35 + p.x*0.35)*0.35);
    vec3 cell = (p + drift)*((L == 0) ? 1.6 : ((L == 1) ? 0.95 : 0.55));
    vec3 id = floor(cell), f = fract(cell) - 0.5;
    float h = fract(sin(dot(id, vec3(127.1, 311.7, 74.7)))*43758.5453);
    if (h < 0.48){
      vec3 pt = vec3(fract(h*13.3) - 0.5, fract(h*27.7) - 0.5, fract(h*41.1) - 0.5)*0.68;
      vec3 d = f - pt;
      float dist2 = dot(d, d);
      float sz = (L == 0) ? 0.014 : ((L == 1) ? 0.024 : 0.038);
      float m = exp(-dist2/sz);
      float phase = 0.4 + 0.8*max(0.0, dot(rd, sunD));
      total += m*(0.35 + 1.25*phase)*(1.0 - float(L)*0.25);
    }
  }
  return total;
}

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

  float up = sat(worldRayDir(vUv).y);
  float snellGate = smoothstep(0.18, 0.60, up);

  if (uUnder > 0.5){
    float d = linearZ(texture(uDepth, vUv).r);
    float f = 1.0 - exp(-d*uUWDensity);
    /* depth-graded water colour: looking down is darker and bluer than
       looking up toward the bright surface inside Snell's window.
       Outside Snell's window (up < 0.35) Total Internal Reflection blocks
       direct sky glow so the horizon underwater darkens with depth. */
    vec3 fog = uUWColor*(0.10 + 1.25*snellGate);
    fog *= exp(-max(uCamDepth, 0.0)*uUWAbsorb*0.65);   // deeper = darker overall
    col = mix(col, fog, sat(f));
    if (uRaysOn > 0.5) col += texture(uRays, vUv).rgb * snellGate;
    /* 3D dynamic marine snow: drifting sunlit plankton motes in world space */
    if (uSnow > 0.003){
      vec3 rd = worldRayDir(vUv);
      float motes = marineSnow3D(uCamPos, rd, uTime, uSunDir);
      float phase = 0.5 + 0.5*max(0.0, dot(rd, uSunDir));
      vec3 moteCol = mix(vec3(0.45, 0.82, 0.95), uUWColor*3.0 + vec3(0.65, 0.85, 0.70)*0.8, phase);
      col += moteCol * motes * uSnow * 1.8;
    }
  }
  /* crepuscular rays above water (underwater branch adds its own) */
  if (uUnder < 0.5 && uRaysOn > 0.5) col += texture(uRays, vUv).rgb;
  /* volumetric low marine fog: 4-tap box filter removes dither dither grain */
  if (uUnder < 0.5 && uFogOn > 0.5){
    vec2 off = uTexel * 0.75;
    vec4 fg = (texture(uFog, vUv)
             + texture(uFog, vUv + vec2( off.x,  off.y))
             + texture(uFog, vUv + vec2(-off.x,  off.y))
             + texture(uFog, vUv + vec2( off.x, -off.y))
             + texture(uFog, vUv + vec2(-off.x, -off.y))) * 0.20;
    col = col*fg.a + fg.rgb;
  }
  float bloomM = (uUnder > 0.5) ? snellGate * 0.15 : 1.0;
  if (uBloomStr > 0.0001) col += texture(uBloom, vUv).rgb*uBloomStr*bloomM;
  col *= uExposure;

  /* ── scotopic vision (Purkinje): at night the rods take over — they
     cannot resolve colour and their peak sensitivity shifts toward
     blue (507 nm vs 555 nm photopic). Blend toward a rod-luminance
     monochrome tinted steel-blue. Bright sources (moon, its glitter
     path) locally re-engage the cones, so highlights keep colour. */
  if (uNightVision > 0.003){
    float rodLum = dot(col, vec3(0.104, 0.655, 0.241));  // scotopic weighting
    vec3  rodCol = rodLum*vec3(0.62, 0.78, 1.08);
    float cone   = sat(rodLum*9.0);                      // mesopic re-entry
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
  uTexel:{ value: new THREE.Vector2() }, uExposure:{ value: 1 }, uBloomStr:{ value: 0.4 },
  uUnder:{ value: 0 }, uUWDensity:{ value: 0.035 }, uTime:{ value: 0 }, uVignette:{ value: 0.34 },
  uGrain:{ value: 1 }, uRaysOn:{ value: 0 }, uFogOn:{ value: 0 }, uNightVision:{ value: 0 },
  uCamDepth:{ value: 0 }, uUWAbsorb:{ value: 0.15 }, uSnow:{ value: 0.6 }, uWet:{ value: 0 },
  uUWColor:{ value: new THREE.Vector3(0.02, 0.14, 0.18) },
  uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0, 1, 0) },
  uProjInv:{ value: new THREE.Matrix4() }, uViewInv:{ value: new THREE.Matrix4() },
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
