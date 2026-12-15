/* ── initial spectrum h0(k): JONSWAP+TMA wind sea + parametric swell ─── */
import * as THREE from 'three';
import { N, CASC, CASC_L, CUT_LO, CUT_HI, P, F } from '../config.js';
import { makePass } from '../gfx.js';
import { GL_HEAD, GL_DISPERSION } from '../shaders/chunks.js';
import { h0RT } from './rt.js';

export const h0Pass = makePass(`${GL_HEAD}${GL_DISPERSION}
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
/* Gaussian swell spectrum around wp, variance = Hs²/16.

   Bandwidth matters visually far more than it looks. A swell that is narrow
   in frequency stays phase-coherent over a long distance, and coherent means
   endless parallel ridges — the "corduroy" the user reported, plus visible
   repetition at the cascade tile.

   The relative bandwidth sets the coherence length: σ_k = 2·w_p·σ_w/g, and
   the train decorrelates over ~1/σ_k. The old σ_w = 0.045·w_p gave, at the
   default Tp = 11.5 s, σ_k = 0.0027 /m and a coherence length of 365 m —
   half the 768 m cascade-0 tile, so the swell never broke into groups
   anywhere in view.

   Measured ocean swell runs σ_w/w_p ≈ 0.10–0.15 (a JONSWAP-like peak that
   has dispersed over its travel), which puts the coherence length at
   110–160 m: groups every few wavelengths, which is what a real swell looks
   like from a boat. 0.11 sits in the middle of that band. */
float swellSpectrum(float w){
  float sg = max(uSwWp*0.11, 0.008);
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

/* re-render h0 for all cascades from the current P/F state */
export function rebuildSpectrum(){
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
}
