/* ══════════════════════════════════════════════════════════════════════
   SPECTRAL FFT OCEAN SIMULATION
   ── JONSWAP + TMA wind sea, Donelan-Banner spreading
   ── independent parametric swell system (crossed seas)
   ── full gravity-capillary dispersion  w² = (gk + (σ/ρ)k³)·tanh(kD)
   ── 3 non-overlapping cascades, Cooley-Tukey GPU IFFT (2 MRT slots)
   ── Jacobian foam with wind-drift advection
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { N, LOG2N, CASC, CASC_L, CUT_LO, CUT_HI, P, F, Q } from '../config.js';
import { makePass, rtRaw, rtSmooth, renderer } from '../gfx.js';
import { GL_HEAD, GL_DISPERSION } from '../shaders/chunks.js';

/* ── butterfly (twiddle + index) lookup texture ──────────────────────── */
function makeButterflyTexture(n){
  const stages = Math.round(Math.log2(n));
  const rev = new Int32Array(n);
  for (let i = 0; i < n; i++){
    let x = i, r = 0;
    for (let b = 0; b < stages; b++){ r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const data = new Float32Array(stages * n * 4);
  for (let s = 0; s < stages; s++){
    for (let y = 0; y < n; y++){
      const k    = (y * (n >> (s + 1))) % n;
      const ang  = 2.0 * Math.PI * k / n;            // +i : inverse transform
      const span = 1 << s;
      const top  = (y % (1 << (s + 1))) < span;
      let z, w;
      if (s === 0){
        if (top){ z = rev[y];   w = rev[y + 1]; }
        else    { z = rev[y - 1]; w = rev[y];   }
      } else {
        if (top){ z = y;        w = y + span; }
        else    { z = y - span; w = y;        }
      }
      const o = (y * stages + s) * 4;
      data[o] = Math.cos(ang); data[o + 1] = Math.sin(ang); data[o + 2] = z; data[o + 3] = w;
    }
  }
  const t = new THREE.DataTexture(data, stages, n, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}
const butterflyTex = makeButterflyTexture(N);

/* ── simulation targets ──────────────────────────────────────────────── */
const ppA = rtRaw(N, N, 2), ppB = rtRaw(N, N, 2);            // FFT ping-pong (2 MRT slots)
export const h0RT = [], resRT = [], foamRT = [];
for (let c = 0; c < CASC; c++){
  h0RT.push(rtRaw(N, N, 1));                                  // h0(k) | conj(h0(-k))
  resRT.push(rtSmooth(N, N, 2));                              // [0]=displacement+J  [1]=derivatives
  foamRT.push([rtSmooth(N, N, 1), rtSmooth(N, N, 1)]);        // temporal foam ping-pong
}
export let foamIdx = 0;

/* ── PASS 1 : initial spectrum h0(k) — wind sea + secondary swell ────── */
const h0Pass = makePass(`${GL_HEAD}${GL_DISPERSION}
uniform float uN, uL, uWind, uFetch, uDepth, uSwell, uSpread, uShort, uCutLo, uCutHi, uAmp;
uniform vec2  uWindDir;
uniform float uSwHs, uSwWp, uSwSpread;
uniform vec2  uSwDir;
uniform int   uSeed;
layout(location=0) out vec4 oH0;
const float G = 9.81;

uint pcg(uint v){ uint s = v*747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s)*277803737u; return (w >> 22u) ^ w; }
float rnd(uint s){ return float(pcg(s))*(1.0/4294967296.0); }
vec2 gauss2(int nx, int nz, uint salt){
  uint h = pcg(uint(nx + 262144)*1973u + uint(nz + 262144)*9277u + uint(uSeed)*26699u + salt*7919u);
  float u1 = max(1e-7, rnd(h));
  float u2 = rnd(h ^ 0x9E3779B9u);
  float r  = sqrt(-2.0*log(u1));
  return vec2(r*cos(2.0*PI*u2), r*sin(2.0*PI*u2));
}
float jonswap(float w, float wp, float alpha){
  float sg = (w <= wp) ? 0.07 : 0.09;
  float r  = exp(-(w-wp)*(w-wp)/(2.0*sg*sg*wp*wp));
  float iw = 1.0/max(w, 1e-4);
  float p  = wp*iw; p = p*p*p*p;
  return alpha*G*G*pow(iw, 5.0)*exp(-1.25*p)*pow(3.3, r);
}
float tma(float w){
  float wh = w*sqrt(uDepth/G);
  if (wh <= 1.0) return 0.5*wh*wh;
  if (wh <  2.0) return 1.0 - 0.5*(2.0-wh)*(2.0-wh);
  return 1.0;
}
float normFac(float s){
  float s2 = s*s, s3 = s2*s, s4 = s3*s;
  if (s < 5.0) return -0.000564*s4 + 0.00776*s3 - 0.044*s2 + 0.192*s + 0.163;
  return -4.80e-8*s4 + 1.07e-5*s3 - 9.53e-4*s2 + 5.90e-2*s + 3.93e-1;
}
float cos2s(float th, float s){ return normFac(s)*pow(abs(cos(0.5*th)), 2.0*s); }
float spreadPow(float w, float wp){ return (w > wp) ? 9.77*pow(w/wp, -2.5) : 6.97*pow(w/wp, 5.0); }
float dirSpectrum(float th, float w, float wp){
  float s = spreadPow(w, wp) + 16.0*tanh(min(w/wp, 20.0))*uSwell*uSwell;
  float c = cos(th);
  return mix((2.0/PI)*c*c*step(0.0, c), cos2s(th, s), uSpread);
}
/* narrow Gaussian swell spectrum around wp, variance = Hs²/16 */
float swellSpectrum(float w){
  float sg = max(uSwWp*0.045, 0.008);
  float g  = exp(-(w - uSwWp)*(w - uSwWp)/(2.0*sg*sg));
  return (uSwHs*uSwHs/16.0)*g/(sg*2.5066282746);
}
float swellDir(float th){
  float s = min(1.0/max(uSwSpread*uSwSpread, 1e-4), 800.0);
  /* the quartic normFac fit diverges for large s — switch to the
     asymptotic normalisation  N(s) → sqrt(s)/(2·sqrt(π))            */
  float nrm = (s < 30.0) ? normFac(s) : sqrt(s)*0.2820947918;
  return nrm*pow(abs(cos(0.5*th)), 2.0*s);
}
void main(){
  ivec2 id = ivec2(gl_FragCoord.xy);
  int nx = id.x - int(uN)/2;
  int nz = id.y - int(uN)/2;
  float dk = 2.0*PI/uL;
  vec2  k  = vec2(float(nx), float(nz))*dk;
  float kl = length(k);
  vec2 a = vec2(0.0), b = vec2(0.0);
  if (kl > 1e-6 && kl >= uCutLo && kl < uCutHi){
    float U     = max(uWind, 0.6);
    float F     = max(uFetch, 100.0);
    float wp    = 22.0*pow(G*G/(U*F), 1.0/3.0);
    float alpha = 0.076*pow(U*U/(F*G), 0.22);
    float w     = dispW(kl, uDepth);
    float jac   = abs(dispWd(kl, uDepth))/kl * dk*dk;      // k-space area element
    float base  = jonswap(w, wp, alpha)*tma(w)
                * exp(-kl*kl*uShort*uShort) * jac;
    float thK = atan(k.y, k.x);
    float thW = atan(uWindDir.y, uWindDir.x);
    float dth = thK - thW;
    float thS = atan(uSwDir.y, uSwDir.x);
    float dts = thK - thS;
    /* Tessendorf  h0 = (xi_r + i·xi_i)·sqrt(P).  KCAL is calibrated so that
       uAmp = 1 reproduces the Hasselmann fetch-limited law to within ~2%. */
    const float KCAL = 0.13;
    float sw  = swellSpectrum(w)*tma(w)*jac;
    float pA  = KCAL*base*dirSpectrum(dth, w, wp)*uAmp*uAmp + 0.5*sw*swellDir(dts);
    float pB  = KCAL*base*dirSpectrum(dth + PI, w, wp)*uAmp*uAmp + 0.5*sw*swellDir(dts + PI);
    a = gauss2( nx,  nz, 0u)*sqrt(max(pA, 0.0));
    b = gauss2(-nx, -nz, 0u)*sqrt(max(pB, 0.0));
  }
  oH0 = vec4(a, b.x, -b.y);
}`, {
  uN:{value:N}, uL:{value:1}, uWind:{value:1}, uFetch:{value:1}, uDepth:{value:1},
  uSwell:{value:0}, uSpread:{value:0}, uShort:{value:0}, uCutLo:{value:0}, uCutHi:{value:0},
  uAmp:{value:1}, uWindDir:{value:new THREE.Vector2(1,0)},
  uSwHs:{value:0}, uSwWp:{value:0.5}, uSwSpread:{value:0.15}, uSwDir:{value:new THREE.Vector2(1,0)},
  uSeed:{value:1337}
});

/* ── PASS 2 : time evolution → 4 packed complex spectra ──────────────── */
const specPass = makePass(`${GL_HEAD}${GL_DISPERSION}
uniform sampler2D uH0;
uniform float uN, uL, uTime, uDepth;
layout(location=0) out vec4 o0;
layout(location=1) out vec4 o1;
void main(){
  ivec2 id = ivec2(gl_FragCoord.xy);
  vec2  k  = (vec2(id) - uN*0.5)*(2.0*PI/uL);
  float kl = length(k);
  if (kl < 1e-6){ o0 = vec4(0.0); o1 = vec4(0.0); return; }
  vec4  h0 = texelFetch(uH0, id, 0);
  float w  = dispW(kl, uDepth);
  float c  = cos(w*uTime), s = sin(w*uTime);
  vec2  h  = cmul(h0.xy, vec2(c, s)) + cmul(h0.zw, vec2(c, -s));
  vec2  kn = k/kl;
  // Pack1 = Dx + i·Dz | Pack2 = Dy + i·dDx/dz | Pack3 = dDy/dx + i·dDy/dz | Pack4 = dDx/dx + i·dDz/dz
  o0 = vec4( cmul(h, vec2(kn.y, -kn.x)),        cmul(h, vec2(1.0, k.x*k.y/kl)) );
  o1 = vec4( cmul(h, vec2(-k.y, k.x)),          cmul(h, vec2(k.x*k.x/kl, k.y*k.y/kl)) );
}`, { uH0:{value:null}, uN:{value:N}, uL:{value:1}, uTime:{value:0}, uDepth:{value:1} });

/* ── PASS 3 : Cooley-Tukey butterfly (2 MRT slots at once) ───────────── */
const bfPass = makePass(`${GL_HEAD}
uniform sampler2D uSrc0, uSrc1, uBf;
uniform int uStage, uDir;
layout(location=0) out vec4 o0;
layout(location=1) out vec4 o1;
void main(){
  ivec2 id = ivec2(gl_FragCoord.xy);
  int   ix = (uDir == 0) ? id.x : id.y;
  vec4  bf = texelFetch(uBf, ivec2(uStage, ix), 0);
  ivec2 pa = (uDir == 0) ? ivec2(int(bf.z), id.y) : ivec2(id.x, int(bf.z));
  ivec2 pb = (uDir == 0) ? ivec2(int(bf.w), id.y) : ivec2(id.x, int(bf.w));
  vec2  tw = bf.xy;
  vec4 a0 = texelFetch(uSrc0, pa, 0), b0 = texelFetch(uSrc0, pb, 0);
  vec4 a1 = texelFetch(uSrc1, pa, 0), b1 = texelFetch(uSrc1, pb, 0);
  o0 = vec4(a0.rg + cmul(tw, b0.rg), a0.ba + cmul(tw, b0.ba));
  o1 = vec4(a1.rg + cmul(tw, b1.rg), a1.ba + cmul(tw, b1.ba));
}`, { uSrc0:{value:null}, uSrc1:{value:null}, uBf:{value:butterflyTex},
      uStage:{value:0}, uDir:{value:0} });

/* ── PASS 4 : unpack, normalise, fft-shift, build Jacobian ───────────── */
const asmPass = makePass(`${GL_HEAD}
uniform sampler2D uSrc0, uSrc1;
uniform float uN, uChop;
layout(location=0) out vec4 oDisp;
layout(location=1) out vec4 oDeriv;
void main(){
  ivec2 id = ivec2(gl_FragCoord.xy);
  float perm = (mod(float(id.x + id.y), 2.0) < 0.5) ? 1.0 : -1.0;
  float inv  = perm;               // the butterfly IS the unnormalised centred IDFT
  vec4 A = texelFetch(uSrc0, id, 0)*inv;   // A = (Dx, Dz, Dy, dDx/dz)
  vec4 B = texelFetch(uSrc1, id, 0)*inv;   // B = (dDy/dx, dDy/dz, dDx/dx, dDz/dz)
  float lam  = uChop;
  float dxdx = B.z*lam, dzdz = B.w*lam, dxdz = A.w*lam;
  float J    = (1.0 + dxdx)*(1.0 + dzdz) - dxdz*dxdz;   // < 0 ⇒ surface folds ⇒ breaking
  oDisp  = vec4(A.x*lam, A.z, A.y*lam, J);
  oDeriv = vec4(B.x, B.y, dxdx, dzdz);
}`, { uSrc0:{value:null}, uSrc1:{value:null}, uN:{value:N}, uChop:{value:1} });

/* ── PASS 5 : temporal foam — inject, wind-advect, diffuse, decay ────── */
const foamPass = makePass(`${GL_HEAD}
uniform sampler2D uDisp, uPrev;
uniform float uN, uThresh, uStrength, uDecay, uDt;
uniform vec2  uAdv;          // wind drift in tile-UV per second
layout(location=0) out vec4 oFoam;
void main(){
  vec2 uv = gl_FragCoord.xy/uN;
  float J  = texture(uDisp, uv).w;
  float inj = sat((uThresh - J)*uStrength);
  vec2 puv = uv - uAdv*uDt;          // semi-Lagrangian advection with the wind
  float t = 1.0/uN;
  float p = texture(uPrev, puv).r*0.40
          + (texture(uPrev, puv + vec2( t, 0.0)).r + texture(uPrev, puv + vec2(-t, 0.0)).r
          +  texture(uPrev, puv + vec2(0.0, t)).r + texture(uPrev, puv + vec2(0.0,-t)).r)*0.12
          + (texture(uPrev, puv + vec2( t, t)).r + texture(uPrev, puv + vec2( t,-t)).r
          +  texture(uPrev, puv + vec2(-t, t)).r + texture(uPrev, puv + vec2(-t,-t)).r)*0.03;
  p *= exp(-uDecay*uDt);
  oFoam = vec4(max(p - 0.03*uDt, inj));
}`, { uDisp:{value:null}, uPrev:{value:null}, uN:{value:N},
      uThresh:{value:0.6}, uStrength:{value:1}, uDecay:{value:0.4}, uDt:{value:0.016},
      uAdv:{value:new THREE.Vector2()} });

/* ── PASS 6 : 1×1 water-height probe (encoded to RGBA8 for readback) ─── */
const probeRT = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
  minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false });
export const probePass = makePass(`${GL_HEAD}
uniform sampler2D uD0, uD1, uD2;
uniform vec2  uPos;
uniform float uL0, uL1, uL2;
layout(location=0) out vec4 oC;
vec3 D(vec2 p){
  return texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
}
void main(){
  vec2 p = uPos;
  for (int i = 0; i < 4; i++) p = uPos - D(p).xz;   // invert horizontal displacement
  float h = D(p).y;
  float v = sat((h + 40.0)/80.0)*65535.0;
  float hi = floor(v/256.0);
  oC = vec4(hi/255.0, (v - hi*256.0)/255.0, 0.0, 1.0);
}`, { uD0:{value:null}, uD1:{value:null}, uD2:{value:null},
      uPos:{value:new THREE.Vector2()}, uL0:{value:CASC_L[0]}, uL1:{value:CASC_L[1]}, uL2:{value:CASC_L[2]} });
const probeBuf = new Uint8Array(4);

for (let c = 0; c < CASC; c++) probePass.u['uD' + c].value = resRT[c].textures[0];

/* async height probe: renders the 1×1 probe now, reads it back without
   stalling the pipeline; the latest completed value is returned.
   Falls back to the sync path if async readback is unavailable. */
let probeValue = 0, probePending = false;
const hasAsync = typeof renderer.readRenderTargetPixelsAsync === 'function';

export function probeHeight(x, z){
  probePass.u.uPos.value.set(x, z);
  probePass.to(probeRT);
  if (hasAsync){
    if (!probePending){
      probePending = true;
      renderer.readRenderTargetPixelsAsync(probeRT, 0, 0, 1, 1, probeBuf)
        .then(() => {
          probeValue = ((probeBuf[0] * 256 + probeBuf[1]) / 65535.0) * 80.0 - 40.0;
          probePending = false;
        })
        .catch(() => { probePending = false; });
    }
    return probeValue;
  }
  try {
    renderer.readRenderTargetPixels(probeRT, 0, 0, 1, 1, probeBuf);
    probeValue = ((probeBuf[0] * 256 + probeBuf[1]) / 65535.0) * 80.0 - 40.0;
  } catch (e){ /* keep previous */ }
  return probeValue;
}

/* ── drive the whole simulation for one frame ────────────────────────── */
export let h0Dirty = true;
export function markDirty(){ h0Dirty = true; }

function rebuildSpectrum(){
  const ang = P.windDir * Math.PI / 180;
  const angS = P.swellDir * Math.PI / 180;
  const wpS = 2 * Math.PI / Math.max(P.swellPeriod, 1.0);
  for (let c = 0; c < CASC; c++){
    const u = h0Pass.u;
    u.uL.value = CASC_L[c]; u.uWind.value = P.windSpeed; u.uFetch.value = P.fetch * 1000;
    u.uDepth.value = P.depth; u.uSwell.value = P.swell; u.uSpread.value = P.spread;
    u.uShort.value = P.shortWaves; u.uCutLo.value = CUT_LO[c]; u.uCutHi.value = CUT_HI[c];
    u.uAmp.value = P.amplitude; u.uWindDir.value.set(Math.cos(ang), Math.sin(ang));
    u.uSwHs.value = F.swell2 ? P.swellHs : 0.0;      // secondary swell is toggleable
    u.uSwWp.value = wpS;
    u.uSwSpread.value = P.swellSpread;
    u.uSwDir.value.set(Math.cos(angS), Math.sin(angS));
    h0Pass.to(h0RT[c]);
  }
  h0Dirty = false;
}

/* simulate the active cascades; foam sim can be skipped entirely */
export function simulate(t, dt){
  if (h0Dirty) rebuildSpectrum();
  const nCasc = Math.max(1, Math.min(CASC, Q.cascades | 0));
  const ang = P.windDir * Math.PI / 180;
  const drift = 0.008 * P.windSpeed * P.foamDrift;   // surface drift ≈ 0.8% of U10
  for (let c = 0; c < nCasc; c++){
    specPass.u.uH0.value = h0RT[c].texture;
    specPass.u.uL.value = CASC_L[c];
    specPass.u.uTime.value = t;
    specPass.u.uDepth.value = P.depth;
    specPass.to(ppA);

    let src = ppA, dst = ppB;
    for (let d = 0; d < 2; d++){
      for (let s = 0; s < LOG2N; s++){
        bfPass.u.uSrc0.value = src.textures[0];
        bfPass.u.uSrc1.value = src.textures[1];
        bfPass.u.uStage.value = s;
        bfPass.u.uDir.value = d;
        bfPass.to(dst);
        const tmp = src; src = dst; dst = tmp;
      }
    }
    asmPass.u.uSrc0.value = src.textures[0];
    asmPass.u.uSrc1.value = src.textures[1];
    asmPass.u.uChop.value = P.choppiness;
    asmPass.to(resRT[c]);

    if (F.foam){
      foamPass.u.uDisp.value = resRT[c].textures[0];
      foamPass.u.uPrev.value = foamRT[c][foamIdx].texture;
      foamPass.u.uThresh.value = P.foamThreshold;
      foamPass.u.uStrength.value = P.foamStrength;
      foamPass.u.uDecay.value = P.foamDecay;
      foamPass.u.uDt.value = dt;
      foamPass.u.uAdv.value.set(Math.cos(ang) * drift / CASC_L[c], Math.sin(ang) * drift / CASC_L[c]);
      foamPass.to(foamRT[c][1 - foamIdx]);
    }
  }
  if (F.foam) foamIdx = 1 - foamIdx;
}

export function clearFoam(){
  renderer.setClearColor(0x000000, 1);
  for (let c = 0; c < CASC; c++) for (let i = 0; i < 2; i++){
    renderer.setRenderTarget(foamRT[c][i]); renderer.clear(true, false, false);
  }
  renderer.setRenderTarget(null);
}
