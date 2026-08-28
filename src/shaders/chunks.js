/* ══════════════════════════════════════════════════════════════════════
   SHARED GLSL CHUNKS
   ══════════════════════════════════════════════════════════════════════ */

export const GL_HEAD = `
precision highp float;
precision highp int;
#define PI 3.141592653589793
vec2 cmul(vec2 a, vec2 b){ return vec2(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
float sat(float x){ return clamp(x, 0.0, 1.0); }
vec3  sat3(vec3 x){ return clamp(x, 0.0, 1.0); }
`;

/* gravity-capillary dispersion — shared by spectrum synthesis and time
   evolution so group velocity and phase speed stay consistent.
   w²(k) = (g·k + (σ/ρ)·k³)·tanh(k·D)   with σ/ρ = 7.4e-5 m³/s² for seawater */
export const GL_DISPERSION = `
const float G_ACC   = 9.81;
const float SIG_RHO = 7.4e-5;
float dispW(float k, float depth){
  float t = tanh(min(k*depth, 20.0));
  return sqrt((G_ACC*k + SIG_RHO*k*k*k)*t);
}
float dispWd(float k, float depth){
  float a  = min(k*depth, 20.0);
  float th = tanh(a), ch = cosh(a);
  float w  = max(dispW(k, depth), 1e-6);
  float num = (G_ACC + 3.0*SIG_RHO*k*k)*th
            + (G_ACC*k + SIG_RHO*k*k*k)*depth/(ch*ch);
  return num/(2.0*w);
}
`;

/* ── Preetham analytic sky, evaluated per-pixel and shared by the sky
      dome, the water reflection and the ambient term on the terrain ─── */
export const GL_SKY = `
uniform vec3  uSunDir;
uniform vec3  uBetaR;
uniform vec3  uBetaM;
uniform float uSunE;
uniform float uMieG;
uniform float uSkyGain;
uniform float uSkySimple;      // 1 → cheap gradient sky (F.sky off)
uniform float uCloudCover;     // 0 → clouds skipped entirely
uniform float uCloudTime;
const float RAY_ZENITH = 8.4e3;
const float MIE_ZENITH = 1.25e3;
const float SUN_COS    = 0.9999566769464484;

/* ── procedural cloud layer (2-D fbm on a virtual plane) ─────────────── */
float chash(vec2 p){
  p = fract(p*vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x*p.y);
}
float cnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(chash(i), chash(i+vec2(1,0)), u.x),
             mix(chash(i+vec2(0,1)), chash(i+vec2(1,1)), u.x), u.y);
}
float cfbm(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a*cnoise(p); p = p*2.13 + 31.7; a *= 0.5; }
  return s;
}
vec3 applyClouds(vec3 res, vec3 dir){
  if (uCloudCover < 0.004 || dir.y < 0.02) return res;
  vec2 cp  = dir.xz/(dir.y + 0.09);                    // project onto cloud plane
  vec2 cuv = cp*1.15 + vec2(uCloudTime*0.020, uCloudTime*0.012);
  float f  = cfbm(cuv) + 0.30*cnoise(cp*4.1 - vec2(uCloudTime*0.05));
  float th = 1.02 - uCloudCover*0.92;
  float d  = smoothstep(th, th + 0.34, f);
  if (d < 0.004) return res;
  float fade = smoothstep(0.02, 0.14, dir.y);
  /* cloud colour derives from local sky luminance → consistent at sunset */
  float lum = clamp(dot(res, vec3(0.35, 0.50, 0.15)), 0.0, 1.4);
  float ct  = dot(dir, uSunDir)*0.5 + 0.5;
  vec3 cg = vec3(lum)*vec3(1.65, 1.62, 1.58)*(0.72 + 0.55*pow(ct, 3.0));
  cg *= mix(1.0, 0.52, smoothstep(0.15, 0.95, d));     // darker cores
  return mix(res, cg, d*fade*0.92);
}

float rayleighPhase(float c){ return (3.0/(16.0*PI))*(1.0 + c*c); }
float hgPhase(float c, float g){
  float g2 = g*g;
  return (1.0/(4.0*PI))*((1.0-g2)/pow(max(1.0 - 2.0*g*c + g2, 1e-4), 1.5));
}
/* direct solar disc visibility:
   - dips with the sun through the refraction band (gone below ~-0.6°)
   - clipped by the sea horizon: directions below dir.y≈0 are ocean,
     so the disc physically sets INTO the water instead of shining
     through fog or the Snell window */
float sunDiscVis(vec3 dir){
  float up = sat((uSunDir.y + 0.010)/0.045);
  up = up*up*(3.0 - 2.0*up);
  float horizon = smoothstep(-0.0015, 0.0025, dir.y);
  return up*horizon;
}
/* cheap analytic gradient tuned to roughly match Preetham at mid elevations */
vec3 skySimple(vec3 dir){
  float h = sat(dir.y*0.5 + 0.5);
  vec3 horizon = vec3(0.62, 0.71, 0.78), zenith = vec3(0.11, 0.26, 0.48);
  vec3 c = mix(horizon, zenith, pow(h, 0.55));
  float sunAmt = pow(sat(dot(dir, uSunDir)), 8.0);
  c += vec3(1.0, 0.75, 0.45)*sunAmt*0.55;
  c += vec3(40.0)*smoothstep(SUN_COS, SUN_COS + 0.00006, dot(dir, uSunDir))*sunDiscVis(dir);
  return applyClouds(c*uSkyGain*sat(uSunDir.y*3.0 + 0.25), dir);
}
vec3 skyRadiance(vec3 dir){
  if (uSkySimple > 0.5) return skySimple(dir);
  vec3 up = vec3(0.0,1.0,0.0);
  float zen = acos(max(0.0, dot(up, dir)));
  float inv = 1.0/(cos(zen) + 0.15*pow(max(93.885 - degrees(zen), 1e-3), -1.253));
  vec3 Fex = exp(-(uBetaR*(RAY_ZENITH*inv) + uBetaM*(MIE_ZENITH*inv)));
  float ct = dot(dir, uSunDir);
  vec3 bR = uBetaR * rayleighPhase(ct*0.5 + 0.5);
  vec3 bM = uBetaM * hgPhase(ct, uMieG);
  vec3 tot = max(uBetaR + uBetaM, vec3(1e-9));
  vec3 Lin = pow(uSunE*((bR+bM)/tot)*(1.0 - Fex), vec3(1.5));
  Lin *= mix(vec3(1.0),
             pow(uSunE*((bR+bM)/tot)*Fex, vec3(0.5)),
             sat(pow(1.0 - dot(up, uSunDir), 5.0)));
  vec3 L0 = 0.1*Fex;
  L0 += (uSunE*19000.0*Fex) * smoothstep(SUN_COS, SUN_COS + 0.000018, ct)*sunDiscVis(dir);
  vec3 res = min(((Lin + L0)*0.04 + vec3(0.0, 0.0003, 0.00075))*uSkyGain, vec3(600.0));
  return applyClouds(res, dir);
}
// horizon-band average, used as a cheap "blurred" reflection for rough water
vec3 skyRough(vec3 dir, float r){
  vec3 a = skyRadiance(normalize(mix(dir, vec3(dir.x, abs(dir.y)+0.55, dir.z), sat(r*2.2))));
  return mix(skyRadiance(dir), a, sat(r*3.0));
}
`;

/* ── value-noise fBm (world-space detail, foam breakup, sand) ────────── */
export const GL_NOISE = `
float vhash(vec2 p){
  p = fract(p*vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x*p.y);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(vhash(i), vhash(i+vec2(1,0)), u.x),
             mix(vhash(i+vec2(0,1)), vhash(i+vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    s += a*vnoise(p); p = p*2.03 + 17.1; a *= 0.5;
  }
  return s;
}
`;

export const GL_DEPTH = `
uniform float uNear;
uniform float uFar;
float linearZ(float d){
  float z = d*2.0 - 1.0;
  return (2.0*uNear*uFar)/(uFar + uNear - z*(uFar - uNear));
}
`;

/* ── interactive ripple field: height + analytic gradient sampling ───── */
export const GL_RIPPLE = `
uniform sampler2D uRip;
uniform vec2  uRipCenter;
uniform float uRipSize, uRippleAmp;
// returns (height, dh/dx, dh/dz, edgeFade)
vec4 rippleAt(vec2 wp){
  vec2 uv = (wp - uRipCenter)/uRipSize + 0.5;
  vec2 m  = abs(uv - 0.5);
  float fade = 1.0 - smoothstep(0.38, 0.5, max(m.x, m.y));
  if (fade <= 0.0) return vec4(0.0);
  float e = 1.5/512.0;
  float h  = texture(uRip, uv).r;
  float hx = texture(uRip, uv + vec2(e, 0.0)).r - texture(uRip, uv - vec2(e, 0.0)).r;
  float hz = texture(uRip, uv + vec2(0.0, e)).r - texture(uRip, uv - vec2(0.0, e)).r;
  float ws = uRipSize*2.0*e;    // world span of the central difference
  return vec4(vec3(h, hx/ws, hz/ws)*uRippleAmp*fade, fade);
}
`;
