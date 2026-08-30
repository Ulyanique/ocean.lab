/* ══════════════════════════════════════════════════════════════════════
   CLOUD GLSL — strings for the volumetric cloud backend (clouds.js).
   Kept in shaders/ with all other GLSL so tools/glsl-check.mjs can lint
   them without importing three.js. The module side composes them with
   GL_HEAD exactly as before.
   ══════════════════════════════════════════════════════════════════════ */

/* shared uniforms (referenced by the noise/envelope chunk below) */
export const GL_CLOUD_UNIFORMS = `
uniform mat4 uInvProj, uInvView;
uniform vec3 uCamPos, uSunDir, uDrift;
uniform float uBase, uHeight, uHalfXZ, uDensity, uCoverage, uCoverageEdge,
              uNoiseScale, uHeightFalloff, uEdgeFade;
`;

/* shared noise/envelope (view march + shadow pass must agree) */
export const GL_CLOUD_NOISE = `
float ch13(vec3 p){
  p = fract(p*0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x*p.y*p.z*(p.x + p.y + p.z));
}
float cvn(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f*f*(3.0 - 2.0*f);
  return mix(
    mix(mix(ch13(i+vec3(0,0,0)), ch13(i+vec3(1,0,0)), f.x),
        mix(ch13(i+vec3(0,1,0)), ch13(i+vec3(1,1,0)), f.x), f.y),
    mix(mix(ch13(i+vec3(0,0,1)), ch13(i+vec3(1,0,1)), f.x),
        mix(ch13(i+vec3(0,1,1)), ch13(i+vec3(1,1,1)), f.x), f.y), f.z);
}
float cfbm(vec3 p, int oct){
  float v = 0.0, a = 0.5;
  mat3 m = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
  for (int i = 0; i < 5; i++){
    if (i >= oct) break;
    v += a*cvn(p); p = m*p*2.02; a *= 0.5;
  }
  return v;
}
/* vertical / slab-wall envelope, 0 outside the layer; yl = 0..1 in-layer */
float cprof(vec3 p, out float yl){
  yl = (p.y - uBase) / max(uHeight, 1e-3);
  vec2 rel = abs(p.xz - uCamPos.xz);
  vec2 e = uHalfXZ - rel;
  float edge = smoothstep(0.0, uEdgeFade, min(e.x, e.y));
  if (yl <= 0.0 || yl >= 1.0 || edge <= 0.001) return 0.0;
  return edge * smoothstep(0.0, 0.10, yl) * smoothstep(1.0, 0.80, yl);
}
/* cheap density (shadow pass, light march): 3 octaves, no detail erosion */
float cdens(vec3 p){
  float yl;
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  float n = cfbm(p*uNoiseScale + uDrift, 3)*1.07;
  float cov = uCoverage*(1.0 - uHeightFalloff*yl);
  float th = 1.0 - cov;
  return smoothstep(th - uCoverageEdge, th + uCoverageEdge, n)*prof*uDensity;
}
`;

/* pass 1 body: the volume march (half-res HDR, scatter.rgb + transmittance.a) */
export const GL_CLOUD_VOL = `
in vec2 vUv;
uniform vec3 uSunColor, uFogColor, uHazeColor;
uniform float uFrame, uDetail, uDetailScale, uSteps, uMaxSpan, uLightStepSize,
              uAniso, uAmbient, uSunStrength;
layout(location=0) out vec4 oC;

/* full density (view march): 4 octaves + a detail octave that frays edges */
float cdensFull(vec3 p, out float yl){
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  vec3 q = p*uNoiseScale + uDrift;
  float n = cfbm(q, 4);
  float cov = uCoverage*(1.0 - uHeightFalloff*yl);
  float th = 1.0 - cov;
  float d = smoothstep(th - uCoverageEdge, th + uCoverageEdge, n);
  if (d > 0.001 && uDetail > 0.0)
    d = clamp(d - (1.0 - d)*cfbm(q*uDetailScale + uDrift*2.0 + 19.0, 3)*uDetail, 0.0, 1.0);
  return d*prof*uDensity;
}
/* sun-ward optical depth: 5 exponentially spaced cheap samples */
float ctau(vec3 p, vec3 L){
  float d0 = uLightStepSize;
  return cdens(p + L*(0.5*d0))*(1.0*d0) + cdens(p + L*(1.5*d0))*(1.4*d0)
       + cdens(p + L*(3.2*d0))*(2.4*d0) + cdens(p + L*(6.0*d0))*(3.6*d0)
       + cdens(p + L*(10.5*d0))*(5.0*d0);
}
float hg(float c, float g){
  float g2 = g*g;
  return (1.0 - g2)/(12.5663706*pow(1.0 + g2 - 2.0*g*c, 1.5));
}
vec2 hitBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax){
  vec3 inv = 1.0/rd;
  vec3 t0 = (bmin - ro)*inv, t1 = (bmax - ro)*inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  return vec2(max(max(tmin.x, tmin.y), tmin.z),
              min(min(tmax.x, tmax.y), tmax.z));
}
void main(){
  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  vec3 cen = vec3(uCamPos.x, 0.0, uCamPos.z);
  vec2 hit = hitBox(uCamPos, rd,
                    cen + vec3(-uHalfXZ, uBase, -uHalfXZ),
                    cen + vec3( uHalfXZ, uBase + uHeight, uHalfXZ));
  float tN = max(hit.x, 0.0);
  float tF = min(hit.y, tN + uMaxSpan);
  if (tF <= tN){ oC = vec4(0.0); return; }

  float span = tF - tN;
  float stepLen = span/uSteps;
  float cosT = dot(rd, uSunDir);
  /* per-ray multi-scatter phase set: sharp forward lobe + back lobe,
     flattening toward isotropic with each "scattering" */
  float ph0 = mix(hg(cosT, uAniso), hg(cosT, -0.22), 0.22);
  float ph1 = mix(hg(cosT, uAniso*0.55), 0.0796, 0.35);
  const float ph2 = 0.0796;

  /* per-frame jitter — the temporal resolve averages it to smoothness */
  float dither = ch13(vec3(gl_FragCoord.xy, mod(uFrame, 64.0)));
  float t = tN + stepLen*dither;
  float trans = 1.0;
  vec3 scat = vec3(0.0);

  for (int i = 0; i < 128; i++){
    if (float(i) >= uSteps || t > tF) break;
    vec3 p = uCamPos + rd*t;
    float yl;
    float d = cdensFull(p, yl);
    if (d > 0.001){
      float tau = ctau(p, uSunDir);
      float sunE = ph0*exp(-tau) + ph1*0.55*exp(-tau*0.40) + ph2*0.25*exp(-tau*0.15);
      float pw = 1.0 - 0.6*exp(-d*10.0);                     // Beer–Powder
      vec3 amb = uFogColor*uAmbient*(0.35 + 0.65*yl);        // height-graded
      vec3 lum = uSunColor*(uSunStrength*sunE*pw) + amb;
      float ai = 1.0 - exp(-d*stepLen);
      scat += trans*ai*lum;
      trans *= 1.0 - ai;
      if (trans < 0.03) break;
    }
    t += stepLen;
  }

  /* aerial perspective: distant clouds melt into horizon haze */
  float hazeAmt = 1.0 - exp(-tN*0.00016);
  scat = mix(scat, uHazeColor*(1.0 - trans), hazeAmt);
  oC = vec4(scat, trans);
}`;

/* pass 2 body: top-down XZ sun-transmittance map (cloud shadows).
   Every screen pixel is unprojected onto the y=0 plane; the result is a
   map of transmittance of a ray shot UP the sun direction from that
   point. Water/terrain sample it with (vW.xz - uCamPos.xz)/2h + 0.5. */
export const GL_CLOUD_SHADOW = `
in vec2 vUv;
layout(location=0) out vec4 oC;
void main(){
  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 ro = uCamPos;
  vec3 rd = (uInvView*view).xyz - ro;
  if (abs(rd.y) < 1e-7){ oC = vec4(1.0); return; }
  float tP = -ro.y/rd.y;
  if (tP <= 0.0){ oC = vec4(1.0); return; }        // sky pixel: nothing below
  vec3 p0 = ro + rd*tP;
  vec2 uvw = (p0.xz - uCamPos.xz)/uHalfXZ*0.5 + 0.5;
  if (uvw.x < 0.0 || uvw.x > 1.0 || uvw.y < 0.0 || uvw.y > 1.0){ oC = vec4(1.0); return; }
  if (uSunDir.y < 0.015){ oC = vec4(1.0); return; } // sun below horizon
  vec3 cen = vec3(uCamPos.x, 0.0, uCamPos.z);
  vec3 bmin = cen + vec3(-uHalfXZ, uBase, -uHalfXZ);
  vec3 bmax = cen + vec3( uHalfXZ, uBase + uHeight, uHalfXZ);
  vec3 inv = 1.0/uSunDir;
  vec3 ta = (bmin - p0)*inv, tb = (bmax - p0)*inv;
  float tN = max(max(ta.x, ta.y), ta.z);
  float tF = min(min(tb.x, tb.y), tb.z);
  if (tF <= tN){ oC = vec4(1.0); return; }
  float st = (tF - tN)/12.0;
  float tau = 0.0;
  for (int i = 0; i < 12; i++)
    tau += cdens(p0 + uSunDir*(tN + st*(float(i) + 0.5)))*st;
  oC = vec4(exp(-tau));
}`;

/* pass 3 body: temporal resolve — reproject last frame's result and blend.
   Reprojection runs through a representative point on the layer midplane
   (stable for any camera motion); a 5-tap neighbourhood clamp kills
   ghosting at cloud boundaries. */
export const GL_CLOUD_RESOLVE = `
in vec2 vUv;
uniform sampler2D tCurrent, tHistory;
uniform mat4 uInvProj, uInvView, uPrevViewProj;
uniform vec3 uCamPos;
uniform vec2 uTexel;
uniform float uMidY, uBlend;
layout(location=0) out vec4 oC;
void main(){
  vec4 cur = texture(tCurrent, vUv);
  vec4 c1 = texture(tCurrent, vUv + vec2( uTexel.x, 0.0));
  vec4 c2 = texture(tCurrent, vUv + vec2(-uTexel.x, 0.0));
  vec4 c3 = texture(tCurrent, vUv + vec2(0.0,  uTexel.y));
  vec4 c4 = texture(tCurrent, vUv + vec2(0.0, -uTexel.y));
  vec4 mn = min(cur, min(min(c1, c2), min(c3, c4)));
  vec4 mx = max(cur, max(max(c1, c2), max(c3, c4)));
  vec4 ex = (mx - mn)*0.25 + 0.002;

  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  float denom = abs(rd.y) < 0.02 ? sign(rd.y + 1e-5)*0.02 : rd.y;
  float tMid = (uMidY - uCamPos.y)/denom;
  tMid = tMid <= 0.0 ? 3000.0 : clamp(tMid, 250.0, 9000.0);
  vec3 wp = uCamPos + rd*tMid;
  vec4 pc = uPrevViewProj*vec4(wp, 1.0);
  vec2 puv = pc.xy/max(pc.w, 1e-4)*0.5 + 0.5;
  float blend = uBlend;
  if (pc.w <= 0.0 || puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0) blend = 0.0;
  vec4 hist = clamp(texture(tHistory, puv), mn - ex, mx + ex);
  oC = mix(cur, hist, blend);
}`;
