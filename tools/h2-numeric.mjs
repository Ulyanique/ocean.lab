#!/usr/bin/env node
/* CPU mirror of ocean/spectrum.js + ocean/fft.js specPass for the SHIPPED
   config (P defaults), all 3 cascades.  Predicts the surface-elevation
   skewness at h2 = 0 / 1 / 2 that the GPU pipeline should produce if the
   H2 (Stokes 2nd-harmonic) term is wired correctly.  Compare with
   pxprobe waveAsymmetry(): a large gap => GPU bug; a small gap => the
   effect is genuinely calibrated small and the ROADMAP metric needs a
   cleaner scene / a slope-based measure. */
const N = 512;
const CASC_L = [768.0, 121.0, 19.0];
const BOUND = [2*Math.PI*6.0/CASC_L[1], 2*Math.PI*6.0/CASC_L[2]];
const CUT_LO = [0.0001, BOUND[0], BOUND[1]];
const CUT_HI = [BOUND[0], BOUND[1], 9999.0];
const G = 9.81, SIG = 7.4e-5;
/* CLI overrides: node tools/h2-numeric.mjs [--wind 24] [--fetch 700000]
   [--swell 0] [--swell-hs 2.6] [--mono] [--h2 1] */
const ARG = {};
for (let i = 2; i < process.argv.length; i++){
  const k = process.argv[i].replace(/^--/, '');
  const v = process.argv[i + 1];
  if (v !== undefined && !v.startsWith('--')){ ARG[k] = parseFloat(v); i++; }
  else ARG[k] = true;
}
const P = {
  windSpeed: ARG.wind ?? 11.0, windDir: 38.0, fetch: ARG.fetch ?? 210000,
  depth: 420.0, swell: ARG.swell ?? 0.72, spread: 0.62, shortWaves: 0.0075,
  amplitude: 1.0, swellHs: ARG['swell-hs'] ?? 0.9, swellPeriod: 11.5,
  swellDir: 305.0, swellSpread: 0.16
};
let SEED = 1337;
const SEEDS = Math.max(1, Math.round(ARG.seeds ?? 1));

function dispW(k, d){ return Math.sqrt((G*k + SIG*k*k*k)*Math.tanh(Math.min(k*d,20))); }
function dispWd(k, d){
  const a = Math.min(k*d,20), th=Math.tanh(a), ch=Math.cosh(a);
  const w = Math.max(dispW(k,d),1e-6);
  return ((G+3*SIG*k*k)*th + (G*k+SIG*k*k*k)*d/(ch*ch))/(2*w);
}
function jonswap(w,wp,alpha){
  const sg = w<=wp?0.07:0.09;
  const r = Math.exp(-(w-wp)*(w-wp)/(2*sg*sg*wp*wp));
  const iw = 1/Math.max(w,1e-4), p=(wp*iw)**4;
  return alpha*G*G*iw**5*Math.exp(-1.25*p)*3.3**r;
}
function tma(w){ const wh=w*Math.sqrt(P.depth/G); if(wh<=1)return 0.5*wh*wh; if(wh<2)return 1-0.5*(2-wh)*(2-wh); return 1; }
function normFac(s){ const s2=s*s,s3=s2*s,s4=s3*s; return s<5?-0.000564*s4+0.00776*s3-0.044*s2+0.192*s+0.163:-4.80e-8*s4+1.07e-5*s3-9.53e-4*s2+5.90e-2*s+3.93e-1; }
function cos2s(th,s){ return normFac(s)*Math.pow(Math.abs(Math.cos(0.5*th)),2*s); }
function spreadPow(w,wp){ return w>wp?9.77*Math.pow(w/wp,-2.5):6.97*Math.pow(w/wp,5); }
function dirSpectrum(th,w,wp){
  const s = spreadPow(w,wp)+16*Math.tanh(Math.min(w/wp,20))*P.swell*P.swell;
  const c = Math.cos(th);
  return (2/Math.PI)*c*c*(c>0?1:0)*(1-P.spread) + cos2s(th,s)*P.spread;
}
function swellSpectrum(w){
  const sg=Math.max(2*Math.PI/P.swellPeriod*0.045,0.008), wp=2*Math.PI/P.swellPeriod;
  return (P.swellHs*P.swellHs/16)*Math.exp(-(w-wp)*(w-wp)/(2*sg*sg))/(sg*2.5066282746);
}
function swellDir(th){
  const s=Math.min(1/Math.max(P.swellSpread*P.swellSpread,1e-4),800);
  const nrm=s<30?normFac(s):Math.sqrt(s)*0.2820947918;
  return nrm*Math.pow(Math.abs(Math.cos(0.5*th)),2*s);
}
function pcg(v){ let s=(Math.imul(v,747796405)+2891336453)>>>0; const sh=(s>>>28)+4; const w=Math.imul(((s>>>sh)^s)>>>0,277803737)>>>0; return ((w>>>22)^w)>>>0; }  /* >>>0: JS ^ is signed; GLSL uint is not */
function rnd(s){ return pcg(s)*(1/4294967296); }
function gauss2(nx,nz,salt){
  const raw=(Math.imul(nx+262144,1973)+Math.imul(nz+262144,9277)+Math.imul(SEED,26699)+Math.imul(salt,7919))|0;
  const h=pcg(raw); const u1=Math.max(1e-7,rnd(h)); const u2=rnd(h^0x9E3779B9);
  const r=Math.sqrt(-2*Math.log(u1)); return [r*Math.cos(2*Math.PI*u2), r*Math.sin(2*Math.PI*u2)];
}

/* iterative radix-2 FFT (1D), in-place on complex pairs; invert=true => +i */
function fft1d(re, im, invert){
  const n = re.length;
  for(let i=1,j=0;i<n;i++){ let bit=n>>1; for(;j&bit;bit>>=1) j^=bit; j^=bit; if(i<j){ [re[i],re[j]]=[re[j],re[i]]; [im[i],im[j]]=[im[j],im[i]]; } }
  for(let len=2;len<=n;len<<=1){
    const ang=(invert?2:-2)*Math.PI/len;
    const wr=Math.cos(ang), wi=Math.sin(ang);
    for(let i=0;i<n;i+=len){
      let cr=1, ci=0;
      for(let k=0;k<len/2;k++){
        const ur=re[i+k], ui=im[i+k];
        const vr=re[i+k+len/2]*cr - im[i+k+len/2]*ci;
        const vi=re[i+k+len/2]*ci + im[i+k+len/2]*cr;
        re[i+k]=ur+vr; im[i+k]=ui+vi;
        re[i+k+len/2]=ur-vr; im[i+k+len/2]=ui-vi;
        const ncr=cr*wr-ci*wi; ci=cr*wi+ci*wr; cr=ncr;
      }
    }
  }
  if(invert) for(let i=0;i<n;i++){ re[i]/=n; im[i]/=n; }
}
function fft2d(re, im, invert){
  const n = Math.round(Math.sqrt(re.length));
  const rowRe=new Float64Array(n), rowIm=new Float64Array(n);
  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++){ const o=(y*n+x); rowRe[x]=re[o]; rowIm[x]=im[o]; }
    fft1d(rowRe,rowIm,invert);
    for(let x=0;x<n;x++){ const o=(y*n+x); re[o]=rowRe[x]; im[o]=rowIm[x]; }
  }
  for(let x=0;x<n;x++){
    for(let y=0;y<n;y++){ const o=(y*n+x); rowRe[y]=re[o]; rowIm[y]=im[o]; }
    fft1d(rowRe,rowIm,invert);
    for(let y=0;y<n;y++){ const o=(y*n+x); re[o]=rowRe[y]; im[o]=rowIm[y]; }
  }
}

/* build one cascade: h1(k) Hermitian spectrum, t=0; returns {h1} complex */
function cascadeSpectrum(c){
  const dk = 2*Math.PI/CASC_L[c], L=CASC_L[c];
  const U = Math.max(P.windSpeed,0.6), F=Math.max(P.fetch,100);
  const wp = 22*Math.pow(G*G/(U*F),1/3);
  const alpha = 0.076*Math.pow(U*U/(F*G),0.22);
  const wang=P.windDir*Math.PI/180, sang=P.swellDir*Math.PI/180;
  const wdx=[Math.cos(wang),Math.sin(wang)], swd=[Math.cos(sang),Math.sin(sang)];
  const wpS=2*Math.PI/P.swellPeriod, KCAL=0.13;
  const h1=new Float64Array(N*N*2);
  for(let y=0;y<N;y++) for(let x=0;x<N;x++){
    const nx=x-N/2, nz=y-N/2;
    const kx=nx*dk, kz=nz*dk, kl=Math.hypot(kx,kz);
    let a=[0,0], b=[0,0];
    if(kl>1e-6 && kl>=CUT_LO[c] && kl<CUT_HI[c]){
      const w=dispW(kl,P.depth), jac=Math.abs(dispWd(kl,P.depth))/kl*dk*dk;
      const base=jonswap(w,wp,alpha)*tma(w)*Math.exp(-kl*kl*P.shortWaves*P.shortWaves)*jac;
      const thK=Math.atan2(kz,kx);
      const dth=thK-Math.atan2(wdx[1],wdx[0]);
      const dts=thK-Math.atan2(swd[1],swd[0]);
      const sw=swellSpectrum(w)*tma(w)*jac;
      const pA=KCAL*base*dirSpectrum(dth,w,wp)*P.amplitude*P.amplitude + 0.5*sw*swellDir(dts);
      const pB=KCAL*base*dirSpectrum(dth+Math.PI,w,wp)*P.amplitude*P.amplitude + 0.5*sw*swellDir(dts+Math.PI);
      const ga=gauss2(nx,nz,0), gb=gauss2(-nx,-nz,0);
      a=[ga[0]*Math.sqrt(Math.max(pA,0)), ga[1]*Math.sqrt(Math.max(pA,0))];
      b=[gb[0]*Math.sqrt(Math.max(pB,0)), gb[1]*Math.sqrt(Math.max(pB,0))];
    }
    const o=(y*N+x)*2;
    h1[o]=a[0]+b[0];          // h0(k) + conj(h0(-k)) at t=0
    h1[o+1]=a[1]-b[1];
  }
  return { h1, dk, L };
}

/* h2(k) = (kl/2)·h1(k/2)²·fade  (same cascade band), shader-faithful */
function cascadeH2(h1, dk, depth){
  const h2=new Float64Array(N*N*2);
  for(let y=0;y<N;y++) for(let x=0;x<N;x++){
    const nx=x-N/2, nz=y-N/2;
    const kx=nx*dk, kz=nz*dk, kl=Math.hypot(kx,kz);
    if(kl<1e-6) continue;
    /* shader: hid = id/2 + N/4 (GLSL integer division truncates toward 0) */
    const hx = Math.trunc(x/2)+N/4, hy = Math.trunc(y/2)+N/4;
    const o=(hy*N+hx)*2;
    const a=h1[o], b=h1[o+1];
    const sq=[a*a-b*b, 2*a*b];
    const fade=Math.min(1,Math.max(0,(kl*0.5*depth-0.5)/(2.0-0.5)));
    const m=kl*0.5*fade;
    const o2=(y*N+x)*2;
    h2[o2]=m*sq[0]; h2[o2+1]=m*sq[1];
  }
  return h2;
}

function skewness(hs){
  let s=0,s2=0,s3=0,n=hs.length;
  for(let i=0;i<n;i++){ const h=hs[i]; s+=h; s2+=h*h; s3+=h*h*h; }
  const mean=s/n, v=Math.max(1e-12,s2/n-mean*mean), sd=Math.sqrt(v);
  return { mean, sd, skew:(s3/n-3*mean*v-mean*mean*mean)/(sd**3) };
}
/* slope asymmetry along wind: mean upwind-face slope / mean downwind-face */
function slopeRatio(hs, dk){
  const ang=P.windDir*Math.PI/180, wx=Math.cos(ang), wz=Math.sin(ang);
  let posSum=0,posN=0,negSum=0,negN=0;
  for(let y=0;y<N;y++) for(let x=0;x<N;x++){
    const xp=hs[y*N+((x+1)%N)], xm=hs[y*N+((x-1+N)%N)];
    const zp=hs[((y+1)%N)*N+x], zm=hs[((y-1+N)%N)*N+x];
    const sx=(xp-xm)/(2*dk), sz=(zp-zm)/(2*dk);   // world slope (per metre)
    const sw=sx*wx+sz*wz;
    if(sw>0){ posSum+=sw; posN++; } else { negSum-=sw; negN++; }
  }
  const pm=posN?posSum/posN:0, nm=negN?negSum/negN:0;
  const lo=Math.min(pm,nm), hi=Math.max(pm,nm);
  return { upwind:pm, downwind:nm, ratio: lo>1e-9?hi/lo:1 };
}

function run(h2Strength){
  const total=new Float64Array(N*N);
  for(let c=0;c<3;c++){
    const { h1, dk } = cascadeSpectrum(c);
    const h2 = h2Strength>0 ? cascadeH2(h1, dk, P.depth) : null;
    const re=new Float64Array(N*N), im=new Float64Array(N*N);
    for(let i=0;i<N*N;i++){
      re[i]=h1[i*2]+(h2?h2Strength*h2[i*2]:0);
      im[i]=h1[i*2+1]+(h2?h2Strength*h2[i*2+1]:0);
    }
    fft2d(re,im,true);
    /* the GPU butterfly is the unnormalised centred IDFT; asmPass removes the
       fftshift sign with perm = (-1)^(x+y).  Without it the (−1) factor shifts
       every frequency by ±½ cycle and the odd moments cancel exactly. */
    for(let y=0;y<N;y++) for(let x=0;x<N;x++){
      const perm = ((x + y) & 1) ? -1 : 1;
      total[y*N + x] += re[y*N + x]*perm;
    }
  }
  return { skew:skewness(total), slope:slopeRatio(total, 2*Math.PI/CASC_L[0]), field:total };
}

/* crest/trough amplitude ratio: (p99.9 crest)/(|p0.1 trough|).  The vertical
   Stokes 2nd harmonic raises crests and fills troughs, so this ratio grows
   from 1 — unlike the upwind/downwind *slope* ratio, which the cos2θ term
   leaves unchanged (its slope vanishes at the inflection points). */
function crestTroughRatio(hs){
  const a=[...hs].sort((x,y)=>x-y);
  const n=a.length;
  const crest=a[Math.min(n-1,Math.floor((n-1)*0.999))];
  const trough=a[Math.floor((n-1)*0.001)];
  return trough<0 ? crest/(-trough) : 1;
}

/* self-check: a single deep-water wave a·cos(k0 x) must give the textbook
   Stokes skewness 1.0607·k0·a when h2=1 (this pins the mirror's absolute
   scale against the analytic result before any broadband number is read). */
function monoCheck(){
  const k0 = 8*2*Math.PI/768.0, a = 0.7;
  const h1 = new Float64Array(N*N*2), h2 = new Float64Array(N*N*2);
  const set = (kx, ky, re, im) => {
    const x = Math.round(kx/(2*Math.PI/768.0))+N/2, y = Math.round(ky/(2*Math.PI/768.0))+N/2;
    const o = (y*N+x)*2; h1[o]=re; h1[o+1]=im;
  };
  set(k0,0,a/2,0); set(-k0,0,a/2,0);
  const dk=2*Math.PI/768.0;
  for(let y=0;y<N;y++) for(let x=0;x<N;x++){
    const kl=Math.hypot((x-N/2)*dk,(y-N/2)*dk); if(kl<1e-6) continue;
    const hx=Math.trunc(x/2)+N/4, hy=Math.trunc(y/2)+N/4;
    const o=(hy*N+hx)*2, A=h1[o], B=h1[o+1], o2=(y*N+x)*2;
    h2[o2]=kl*0.5*(A*A-B*B); h2[o2+1]=kl*0.5*(2*A*B);
  }
  const render = (g) => {
    const re=new Float64Array(N*N), im=new Float64Array(N*N);
    for(let i=0;i<N*N;i++){ re[i]=h1[i*2]+g*h2[i*2]; im[i]=h1[i*2+1]+g*h2[i*2+1]; }
    fft2d(re,im,true);
    for(let y=0;y<N;y++) for(let x=0;x<N;x++) re[y*N+x]*=((x+y)&1)?-1:1;
    return re;
  };
  const s0=skewness(render(0)), s1=skewness(render(1));
  console.log(`[self-check] monochromatic k0·a=${(k0*a).toFixed(4)}: skew h2=1 = ${s1.skew.toFixed(4)} (theory 1.0607·k0·a = ${(1.0607*k0*a).toFixed(4)})`);
  return { measured:s1.skew, theory:1.0607*k0*a, linear:s0.skew };
}

if (ARG.mono){ monoCheck(); process.exit(0); }

/* --check: CI gate.  (1) the monochromatic Stokes wave must reproduce the
   textbook skewness within 5 %; (2) for the shipped broadband spectrum the
   skewness must INCREASE with h2 (crests sharpen, troughs flatten).  A sign
   flip here means the H2 wiring (k/2 lookup, perm sign, conj pairing) broke. */
if (ARG.check){
  const mc = monoCheck();
  let ok = Math.abs(mc.measured - mc.theory) <= 0.05*mc.theory && Math.abs(mc.linear) < 0.01;
  console.log(`  ${ok ? 'ok ' : '✗  '} monochromatic Stokes skewness within 5% of theory`);
  const s0 = run(0).skew.skew, s1 = run(1).skew.skew;
  const inc = s1 - s0 > 0;
  console.log(`  ${inc ? 'ok ' : '✗  '} broadband skewness increases with h2 (${s0.toFixed(4)} → ${s1.toFixed(4)})`);
  ok = ok && inc;
  console.log(`h2-numeric --check: ${ok ? 'all pass' : 'FAILURE'}`);
  process.exit(ok ? 0 : 1);
}

/* average over SEEDS independent realizations: a single 768 m tile has only
   ~(L/λ)² independent patches, so one realization's sample skewness is noise
   (≈√(6/N_eff)).  Ensemble-averaging isolates the true Stokes H2 signal. */
const acc = [[0,0,0,0],[0,0,0,0],[0,0,0,0]];   // [h2][Σskew, Σct, Σslope, Σrms]
let lastField = null;
for (let i = 0; i < SEEDS; i++){
  SEED = 1337 + i;
  for (const [j, h2s] of [0,1,2].entries()){
    const r = run(h2s);
    acc[j][0] += r.skew.skew; acc[j][1] += crestTroughRatio(r.field);
    acc[j][2] += r.slope.ratio; acc[j][3] += r.skew.sd;
    if (h2s === 0 && i === 0) lastField = r.field;
  }
}
console.log(`wind=${P.windSpeed} m/s fetch=${(P.fetch/1000).toFixed(0)} km swellHs=${P.swellHs} m  seeds=${SEEDS}  rms=${(acc[0][3]/SEEDS).toFixed(4)} m`);
for (const [j, lab] of ['h2=0','h2=1','h2=2'].entries())
  console.log(`  ${lab}: skew ${(acc[j][0]/SEEDS).toFixed(4)}  crest/trough ${(acc[j][1]/SEEDS).toFixed(4)}  slopeRatio ${(acc[j][2]/SEEDS).toFixed(4)}`);
console.log(`  Δskew per unit h2: 0→1 = ${((acc[1][0]-acc[0][0])/SEEDS).toFixed(4)}, 1→2 = ${((acc[2][0]-acc[1][0])/SEEDS).toFixed(4)}`);

