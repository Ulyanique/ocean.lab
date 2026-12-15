/* ── GPU IFFT: time evolution → butterfly chain → assemble ───────────── */
import { N, LOG2N, P } from '../config.js';
import { makePass, rtRaw } from '../gfx.js';
import { GL_HEAD, GL_DISPERSION } from '../shaders/chunks.js';
import { butterflyTex } from './butterfly.js';

/* FFT ping-pong (2 MRT slots carry 4 packed complex fields) */
const ppA = rtRaw(N, N, 2), ppB = rtRaw(N, N, 2);

/* PASS: time evolution → 4 packed complex spectra */
const specPass = makePass(`${GL_HEAD}${GL_DISPERSION}
uniform sampler2D uH0;
uniform float uN, uL, uTime, uDepth, uH2;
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
  /* Second-order (Stokes) height harmonic: the bound wave a fundamental at
     k/2 generates at k is h2(k) = (k/2)·h1(k/2)² (deep water; the exact
     self-interaction of the quadratic free-surface term).  It sharpens
     crests and flattens troughs — the signature of a real nonlinear sea —
     and it scales with amplitude², as the Stokes expansion requires.  Only
     the height (and its derivatives) receive h2: the horizontal-displacement
     Jacobian that drives whitecaps stays on the linear field. */
  vec2 h2 = vec2(0.0);
  if (uH2 > 0.0){
    ivec2 hid = id/2 + ivec2(int(uN)/4);            // texel at wavenumber k/2
    vec4 hh0  = texelFetch(uH0, hid, 0);
    float wh  = dispW(kl*0.5, uDepth);
    vec2  eph = vec2(cos(wh*uTime), sin(wh*uTime));
    vec2  hh  = cmul(hh0.xy, eph) + cmul(hh0.zw, vec2(eph.x, -eph.y));
    float fade = smoothstep(0.5, 2.0, kl*0.5*uDepth);   // deep-water expansion guard
    h2 = uH2*(kl*0.5)*vec2(hh.x*hh.x - hh.y*hh.y, 2.0*hh.x*hh.y)*fade;
  }
  vec2  ht = h + h2;                 // height with the 2nd harmonic
  vec2  kn = k/kl;
  // Pack1 = Dx + i·Dz | Pack2 = Dy + i·dDx/dz | Pack3 = dDy/dx + i·dDy/dz | Pack4 = dDx/dx + i·dDz/dz
  /* Packing rule: two real fields with spectra A and B travel through one
     complex IFFT as F = A + i·B (the real output carries A, the imaginary
     output carries B).  A and B must therefore be assembled INDEPENDENTLY.
     Pack2 mixes fields from different sources — the height carries the 2nd
     Stokes harmonic (ht) while the displacement-Jacobian term dDx/dz must
     stay on the LINEAR field (h), exactly like the other three Jacobian
     channels in Pack4.  A single complex multiply of ht by (1, kxky/kl) forms
     ht + i·(kxky/kl)·ht, which silently leaks h2 into the Jacobian and biases the
     λmin whitecap criterion.  Deriving BOTH halves from ht with a single
     complex multiply is the trap; build the two halves separately. */
  float kxz = k.x*k.y/kl;
  o0 = vec4( cmul(h,  vec2(kn.y, -kn.x)),
             vec2(ht.x - kxz*h.y, ht.y + kxz*h.x) );   // Dy + i·dDx/dz
  o1 = vec4( cmul(ht, vec2(-k.y, k.x)),   cmul(h,  vec2(k.x*k.x/kl, k.y*k.y/kl)) );
}`, { uH0:{value:null}, uN:{value:N}, uL:{value:1}, uTime:{value:0}, uDepth:{value:1},
      uH2:{value:1} });

/* PASS: Cooley-Tukey butterfly (2 MRT slots at once) */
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

/* PASS: unpack, normalise, fft-shift, build Jacobian */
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
  /* Min eigenvalue of the symmetric horizontal-displacement Jacobian
     [[1+dxdx, dxdz],[dxdz, 1+dzdz]].  λmin < 0 ⇒ the surface folds along
     some axis.  The determinant alone misses a one-sided (single-axis)
     fold, so λmin is the correct breaking criterion. */
  float a = 1.0 + dxdx, c = 1.0 + dzdz, b = dxdz;
  float lambdaMin = 0.5*(a + c) - sqrt(max(0.25*(a - c)*(a - c) + b*b, 0.0));
  oDisp  = vec4(A.x*lam, A.z, A.y*lam, lambdaMin);
  oDeriv = vec4(B.x, B.y, dxdx, dzdz);
}`, { uSrc0:{value:null}, uSrc1:{value:null}, uN:{value:N}, uChop:{value:1} });

/* evolve one cascade's spectrum and IFFT it into resTarget */
export function runIFFT(h0Tex, L, t, resTarget){
  specPass.u.uH0.value = h0Tex;
  specPass.u.uL.value = L;
  specPass.u.uTime.value = t;
  specPass.u.uDepth.value = P.depth;
  specPass.u.uH2.value = P.h2Strength;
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
  asmPass.to(resTarget);
}
