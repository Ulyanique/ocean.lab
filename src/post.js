/* ══════════════════════════════════════════════════════════════════════
   POST — bloom, underwater god rays, composite (ACES + sRGB)
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { makePass, camera } from './gfx.js';
import { GL_HEAD, GL_DEPTH, GL_NOISE } from './shaders/chunks.js';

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
vec3 tap(vec2 o){ return min(texture(uTex, vUv + o*uTexel).rgb, vec3(420.0)); }
void main(){
  vec3 c = (tap(vec2(-1,-1)) + tap(vec2(1,-1)) + tap(vec2(-1,1)) + tap(vec2(1,1)))*0.25;
  float br = max(c.r, max(c.g, c.b));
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

/* ── underwater god rays: radial scattering of scene brightness ───────
   Classic crepuscular-ray post (GPU Gems 3): march from each pixel
   toward the projected sun, accumulating bright pixels — the Snell
   window and the sun disc seen through the surface become the light
   source, so the shafts wobble naturally with the waves.             */
export const raysPass = makePass(`${GL_HEAD}${GL_NOISE}
in vec2 vUv;
uniform sampler2D uScene;
uniform vec2  uSunUV;          // projected sun position in screen space
uniform float uSunVis;         // 0 when the sun is behind the camera
uniform float uAspect;
uniform float uTime, uStrength;
uniform vec3  uTint;
layout(location=0) out vec4 oC;
const int TAPS = 32;

vec3 bright(vec2 uv){
  vec3 c = texture(uScene, clamp(uv, vec2(0.001), vec2(0.999))).rgb;
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  /* keep only the bright transmission through the surface (Snell window,
     sun disc); soft knee so shafts fade smoothly */
  return c*smoothstep(0.35, 1.6, lum);
}
void main(){
  vec2 d = uSunUV - vUv;
  vec2 stepv = d/float(TAPS);
  float dither = vhash(vUv*913.7 + fract(uTime)*7.31);
  vec2 p = vUv + stepv*dither;
  vec3 acc = vec3(0.0);
  float w = 1.0, tot = 0.0;
  for (int i = 0; i < TAPS; i++){
    acc += bright(p)*w;
    tot += w; w *= 0.94;
    p += stepv;
  }
  acc /= tot;
  float dist = length(d*vec2(uAspect, 1.0));
  float fall = exp(-dist*0.9);
  float flick = 0.85 + 0.30*fbm(vUv*3.5 + vec2(uTime*0.35, -uTime*0.22), 3);
  oC = vec4(acc*uTint*(fall*flick*uStrength*uSunVis*2.4), 1.0);
}`, { uScene:{ value: null }, uSunUV:{ value: new THREE.Vector2(0.5, 0.8) },
      uSunVis:{ value: 0 }, uAspect:{ value: 1 }, uTime:{ value: 0 },
      uStrength:{ value: 0.8 },
      uTint:{ value: new THREE.Vector3(0.25, 0.65, 0.7) } });

/* ── final composite: supersample resolve, underwater fog + rays, ACES ─ */
export const finalPass = makePass(`${GL_HEAD}${GL_DEPTH}
in vec2 vUv;
uniform sampler2D uScene, uBloom, uDepth, uRays;
uniform vec2 uTexel;
uniform float uExposure, uBloomStr, uUnder, uUWDensity, uTime, uVignette, uGrain, uRaysOn;
uniform vec3 uUWColor;
layout(location=0) out vec4 oC;

vec3 aces(vec3 x){
  const mat3 m1 = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777);
  const mat3 m2 = mat3( 1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602);
  vec3 v = m1*x;
  vec3 a = v*(v + 0.0245786) - 0.000090537;
  vec3 b = v*(0.983729*v + 0.4329510) + 0.238081;
  return sat3(m2*(a/b));
}
vec3 toSRGB(vec3 c){
  return mix(c*12.92, 1.055*pow(max(c, vec3(0.0)), vec3(1.0/2.4)) - 0.055, step(vec3(0.0031308), c));
}
void main(){
  // tent resolve of the supersampled buffer
  vec3 col = texture(uScene, vUv).rgb*0.4;
  col += (texture(uScene, vUv + vec2( uTexel.x,  uTexel.y)*0.75).rgb
        + texture(uScene, vUv + vec2(-uTexel.x,  uTexel.y)*0.75).rgb
        + texture(uScene, vUv + vec2( uTexel.x, -uTexel.y)*0.75).rgb
        + texture(uScene, vUv + vec2(-uTexel.x, -uTexel.y)*0.75).rgb)*0.15;

  if (uUnder > 0.5){
    float d = linearZ(texture(uDepth, vUv).r);
    float f = 1.0 - exp(-d*uUWDensity);
    col = mix(col, uUWColor, sat(f));
    if (uRaysOn > 0.5) col += texture(uRays, vUv).rgb;
  }
  if (uBloomStr > 0.0001) col += texture(uBloom, vUv).rgb*uBloomStr;
  col *= uExposure;
  col = aces(col);

  vec2 q = vUv - 0.5;
  col *= 1.0 - uVignette*dot(q, q)*1.35;
  col += (fract(sin(dot(vUv*vec2(1.0 + uTime), vec2(12.9898, 78.233)))*43758.5453) - 0.5)*0.0035*uGrain;
  oC = vec4(toSRGB(max(col, vec3(0.0))), 1.0);
}`, {
  uScene:{ value: null }, uBloom:{ value: null }, uDepth:{ value: null }, uRays:{ value: null },
  uTexel:{ value: new THREE.Vector2() }, uExposure:{ value: 1 }, uBloomStr:{ value: 0.4 },
  uUnder:{ value: 0 }, uUWDensity:{ value: 0.035 }, uTime:{ value: 0 }, uVignette:{ value: 0.34 },
  uGrain:{ value: 1 }, uRaysOn:{ value: 0 },
  uUWColor:{ value: new THREE.Vector3(0.02, 0.14, 0.18) },
  uNear:{ value: camera.near }, uFar:{ value: camera.far }
});
