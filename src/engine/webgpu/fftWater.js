/* ── WebGPU compute water IFFT backend (switchable, CPU handoff) ───────
   The FFT chain (spectrum → time evolution → Cooley-Tukey → assemble)
   runs as WGSL compute (see wgsl.js — a line-by-line port of the WebGL2
   passes). Results are handed back to the UNCHANGED WebGL2 rendering
   pipeline via a CPU round-trip: compute → MAP_READ buffer → f32→f16 →
   HalfFloat DataTextures that the surface/foam/buoy/boat shaders sample
   exactly as they sample the WebGL2 FFT result.

   Why hybrid: WebGPU and WebGL2 cannot share GPU memory directly, so the
   handoff crosses the CPU. At the default N=512 that is ~25 MB/frame
   (well within budget) and the compute pipeline is far more
   memory-efficient than 60 fragment passes. A full 1024²+ water field is
   the end-state of the TSL migration (Phase 3 follow-up); this backend
   demonstrates the compute architecture and is a clean, switchable win.

   Perfect fallback: no navigator.gpu / device creation fails →
   wgpuActive() stays false → the WebGL2 FFT path is used (default). */
import * as THREE from 'three';
import { N, CASC, CASC_L, CUT_LO, CUT_HI, P, F, LOG2N } from '../config.js';
/* device.js and the ~15 KB of WGSL kernels are only needed once the WebGPU
   backend is actually selected, so _boot() imports them on demand. */
let gpu = () => null, initWebGPU = async () => false;
let WGSL_SPEC = '', WGSL_BF = '', WGSL_ASM = '';

export const wgpuState = { active: false, ready: false, init: false };

/* ── output DataTextures (HalfFloat, matching the WebGL2 resRT) ────────
   Allocated lazily on first use: at module load they would cost 2 cascades'
   worth of CPU RAM (up to 48 MB at N=1024) for every visitor on the default
   WebGL2 'fft' path, where they are never read. */
export const webDisp = [], webDeriv = [];
let webTexReady = false;
function ensureWebTextures(){
  if (webTexReady) return;
  webTexReady = true;
  for (let c = 0; c < CASC; c++){
    const mk = () => {
      const t = new THREE.DataTexture(new Uint16Array(N * N * 4), N, N,
        THREE.RGBAFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
      return t;
    };
    webDisp.push(mk()); webDeriv.push(mk());
  }
}

/* ── CPU mirrors of the GPU spectrum + butterfly LUT ─────────────────── */
/* uint32 pcg (GLSL: ocean/spectrum.js) */
function pcg(v){
  const s = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const sh = (s >>> 28) + 4;
  const w = Math.imul(((s >>> sh) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
function rnd32(s){ return pcg(s) * (1 / 4294967296); }
function gauss2(nx, nz, seed){
  /* GLSL (spectrum.js): h = pcg(rawHash); u1 = rnd(h) = pcg(h) → double pcg */
  const raw = (Math.imul((nx + 262144) | 0, 1973) +
               Math.imul((nz + 262144) | 0, 9277) +
               Math.imul(seed | 0, 26699)) >>> 0;
  const h = pcg(raw);
  const u1 = Math.max(1e-7, rnd32(h));
  const u2 = rnd32(h ^ 0x9e3779b9);
  const r = Math.sqrt(-2 * Math.log(u1));
  return [ r * Math.cos(2 * Math.PI * u2), r * Math.sin(2 * Math.PI * u2) ];
}
/* dispersion (must match src/shaders/dispersion.js) */
const G_ACC = 9.81, SIG_RHO = 7.4e-5;
function dispW(k, depth){ return Math.sqrt((G_ACC * k + SIG_RHO * k ** 3) * Math.tanh(Math.min(k * depth, 20))); }
function dispWd(k, depth){
  const a = Math.min(k * depth, 20), th = Math.tanh(a), ch = Math.cosh(a);
  const w = Math.max(dispW(k, depth), 1e-6);
  return ((G_ACC + 3 * SIG_RHO * k * k) * th + (G_ACC * k + SIG_RHO * k ** 3) * depth / (ch * ch)) / (2 * w);
}
function jonswap(w, wp, alpha){
  const sg = w <= wp ? 0.07 : 0.09;
  const r = Math.exp(-((w - wp) ** 2) / (2 * sg * sg * wp * wp));
  const iw = 1 / Math.max(w, 1e-4), p = (wp * iw) ** 4;
  return alpha * G_ACC * G_ACC * iw ** 5 * Math.exp(-1.25 * p) * 3.3 ** r;
}
function tma(w, depth){
  const wh = w * Math.sqrt(depth / G_ACC);
  if (wh <= 1) return 0.5 * wh * wh;
  if (wh < 2) return 1 - 0.5 * (2 - wh) ** 2;
  return 1;
}
function normFac(s){
  const s2 = s * s, s3 = s2 * s, s4 = s3 * s;
  return s < 5 ? -0.000564 * s4 + 0.00776 * s3 - 0.044 * s2 + 0.192 * s + 0.163
               : -4.80e-8 * s4 + 1.07e-5 * s3 - 9.53e-4 * s2 + 5.90e-2 * s + 3.93e-1;
}
function cos2s(th, s){ return normFac(s) * Math.pow(Math.abs(Math.cos(0.5 * th)), 2 * s); }
function spreadPow(w, wp){ return w > wp ? 9.77 * (w / wp) ** -2.5 : 6.97 * (w / wp) ** 5; }
function dirSpectrum(th, w, wp, spread, swell){
  const s = spreadPow(w, wp) + 16 * Math.tanh(Math.min(w / wp, 20)) * swell * swell;
  const c = Math.cos(th);
  const uni = (2 / Math.PI) * c * c * (c > 0 ? 1 : 0);
  return uni * (1 - spread) + cos2s(th, s) * spread;
}
function swellSpectrum(w, hs, wp){
  const sg = Math.max(wp * 0.045, 0.008);
  return (hs * hs / 16) * Math.exp(-((w - wp) ** 2) / (2 * sg * sg)) / (sg * 2.5066282746);
}
function swellDir(th, spr){
  const s = Math.min(1 / Math.max(spr * spr, 1e-4), 800);
  const nrm = s < 30 ? normFac(s) : Math.sqrt(s) * 0.2820947918;
  return nrm * Math.pow(Math.abs(Math.cos(0.5 * th)), 2 * s);
}
/* one cascade's h0(k) on the CPU — mirrors ocean/spectrum.js main() */
export function genH0(c, seed = 1337){
  const out = new Float32Array(N * N * 4);
  const L = CASC_L[c], dk = 2 * Math.PI / L;
  const ang = P.windDir * Math.PI / 180, angS = P.swellDir * Math.PI / 180;
  const wd = [Math.cos(ang), Math.sin(ang)], swd = [Math.cos(angS), Math.sin(angS)];
  const wpS = 2 * Math.PI / Math.max(P.swellPeriod, 1);
  const U = Math.max(P.windSpeed, 0.6), Fk = Math.max(P.fetch * 1000, 100);
  const wp = 22 * Math.pow(G_ACC * G_ACC / (U * Fk), 1 / 3);
  const alpha = 0.076 * Math.pow(U * U / (Fk * G_ACC), 0.22);
  const cutLo = CUT_LO[c], cutHi = CUT_HI[c];
  for (let y = 0; y < N; y++){
    for (let x = 0; x < N; x++){
      const nx = x - N / 2, nz = y - N / 2;
      const kx = nx * dk, kz = nz * dk, kl = Math.hypot(kx, kz);
      let a0 = 0, a1 = 0, b0 = 0, b1 = 0;
      if (kl > 1e-6 && kl >= cutLo && kl < cutHi){
        const w = dispW(kl, P.depth);
        const jac = Math.abs(dispWd(kl, P.depth)) / kl * dk * dk;
        const base = jonswap(w, wp, alpha) * tma(w, P.depth)
                   * Math.exp(-kl * kl * P.shortWaves * P.shortWaves) * jac;
        const thK = Math.atan2(kz, kx);
        const dth = thK - Math.atan2(wd[1], wd[0]);
        const dts = thK - Math.atan2(swd[1], swd[0]);
        const KCAL = 0.13;
        const sw = F.swell2 ? swellSpectrum(w, P.swellHs, wpS) * tma(w, P.depth) * jac : 0;
        const pA = KCAL * base * dirSpectrum(dth, w, wp, P.spread, P.swell) * P.amplitude ** 2
                 + 0.5 * sw * swellDir(dts, P.swellSpread);
        const pB = KCAL * base * dirSpectrum(dth + Math.PI, w, wp, P.spread, P.swell) * P.amplitude ** 2
                 + 0.5 * sw * swellDir(dts + Math.PI, P.swellSpread);
        const ga = gauss2(nx, nz, seed), gb = gauss2(-nx, -nz, seed);
        a0 = ga[0] * Math.sqrt(Math.max(pA, 0)); a1 = ga[1] * Math.sqrt(Math.max(pA, 0));
        b0 = gb[0] * Math.sqrt(Math.max(pB, 0)); b1 = gb[1] * Math.sqrt(Math.max(pB, 0));
      }
      const o = (y * N + x) * 4;
      out[o] = a0; out[o + 1] = a1; out[o + 2] = b0; out[o + 3] = -b1;
    }
  }
  return out;
}
/* butterfly twiddle+index LUT (mirrors ocean/butterfly.js) */
export function genBfLUT(n){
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
      const k = (y * (n >> (s + 1))) % n, ang = 2 * Math.PI * k / n;
      const span = 1 << s, top = (y % (1 << (s + 1))) < span;
      let z, w;
      if (s === 0){ if (top){ z = rev[y]; w = rev[y + 1]; } else { z = rev[y - 1]; w = rev[y]; } }
      else { if (top){ z = y; w = y + span; } else { z = y - span; w = y; } }
      const o = (y * stages + s) * 4;
      data[o] = Math.cos(ang); data[o + 1] = Math.sin(ang); data[o + 2] = z; data[o + 3] = w;
    }
  }
  return data;
}

/* f32 → f16 scalar (round-to-nearest-even, IEEE-754 binary16) */
const _f32 = new Float32Array(1), _u32 = new Uint32Array(_f32.buffer);
function h16(x){
  _f32[0] = x;
  const v = _u32[0];
  const sign = (v >>> 16) & 0x8000, exp = (v >>> 23) & 0xff, frac = v & 0x7fffff;
  if (exp === 0xff) return sign | (frac ? 0x7e00 : 0x7c00);
  /* f16 exponent = f32 exponent − 127 + 15  (15 = f16 bias) */
  const e = exp - 112;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0){
    if (e < -10) return sign;
    const f = frac | 0x800000, shift = 14 - e;
    let m = f >>> shift;
    const rem = f & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && (m & 1))) m++;
    return sign | m;
  }
  let m = frac >>> 13;
  const rem = frac & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (m & 1))) m++;
  if (m >= 0x400) return e === 0x1e ? (sign | 0x7c00) : (sign | ((e + 1) << 10));
  return sign | (e << 10) | m;
}

/* ── GPU resources ────────────────────────────────────────────────────── */
const R = { bufs: null, pipes: null, bg: null };


let _wgpuLoaded = false;
async function loadWgpuModules(){
  if (_wgpuLoaded) return;
  _wgpuLoaded = true;
  try {
    const [dev, wg] = await Promise.all([import('./device.js'), import('./wgsl.js')]);
    gpu = dev.gpu; initWebGPU = dev.initWebGPU;
    WGSL_SPEC = wg.WGSL_SPEC; WGSL_BF = wg.WGSL_BF; WGSL_ASM = wg.WGSL_ASM;
  } catch (e){
    console.warn('[webgpu] modules failed to load:', e?.message || e);
    _wgpuLoaded = false;
  }
}

let _initing = null;
export function initWater(){
  if (R.bufs) return Promise.resolve(true);
  _initing = _initing || (async () => {
    const dev0 = await _boot();
    return dev0;
  })();
  return _initing;
}
async function _boot(){
  if (R.bufs) return true;
  await loadWgpuModules();
  if (!gpu()) await initWebGPU();
  const dev = gpu();
  if (!dev) return false;
  ensureWebTextures();   /* only once a real device exists */
  try {
    const U_UNIFORM = 1, U_STORAGE = 0x80, U_MAP_READ = 0x2, READ = 1;
    R._READ = READ;
    const n4 = N * N * 4, n8 = N * N * 8;
    const mkBuf = (size, usage) => dev.createBuffer({ size, usage });
    R.bufs = {
      h0:   [], ppA: [], ppB: [], out: [], stage: [],
      uSpec: [], uBF: [], uAsm: [],
      lut: null, lutData: null,
    };
    R.bufs.lutData = genBfLUT(N);
    R.bufs.lut = mkBuf(R.bufs.lutData.byteLength, U_STORAGE);
    dev.queue.writeBuffer(R.bufs.lut, 0, R.bufs.lutData);
    for (let c = 0; c < CASC; c++){
      R.bufs.h0.push(mkBuf(n4 * 4, U_STORAGE));
      R.bufs.ppA.push(mkBuf(n8 * 4, U_STORAGE));
      R.bufs.ppB.push(mkBuf(n8 * 4, U_STORAGE));
      R.bufs.out.push(mkBuf(n8 * 4, U_STORAGE));
      R.bufs.stage.push(mkBuf(n8 * 4, U_STORAGE | U_MAP_READ));
      R.bufs.uSpec.push(mkBuf(32, U_UNIFORM));   // n, l, time, depth, h2 (padded)
      R.bufs.uBF.push(mkBuf(16, U_UNIFORM));
      R.bufs.uAsm.push(mkBuf(8, U_UNIFORM));
    }
    /* pipelines (auto layout) */
    const specMod = dev.createShaderModule({ code: WGSL_SPEC });
    const bfMod   = dev.createShaderModule({ code: WGSL_BF });
    const asmMod  = dev.createShaderModule({ code: WGSL_ASM });
    R.pipes = {
      spec: dev.createComputePipeline({ layout: 'auto', compute: { module: specMod, entryPoint: 'main' } }),
      bf:   dev.createComputePipeline({ layout: 'auto', compute: { module: bfMod,   entryPoint: 'main' } }),
      asm:  dev.createComputePipeline({ layout: 'auto', compute: { module: asmMod,  entryPoint: 'main' } }),
    };
    R.bg = { spec: [], bfAB: [], bfBA: [], asm: [] };
    for (let c = 0; c < CASC; c++){
      const lSpec = R.pipes.spec.getBindGroupLayout(0);
      const lBF   = R.pipes.bf.getBindGroupLayout(0);
      const lAsm  = R.pipes.asm.getBindGroupLayout(0);
      R.bg.spec.push(dev.createBindGroup({ layout: lSpec, entries: [
        { binding: 0, resource: { buffer: R.bufs.uSpec[c] } },
        { binding: 1, resource: { buffer: R.bufs.h0[c] } },
        { binding: 2, resource: { buffer: R.bufs.ppA[c] } },
      ]}));
      R.bg.bfAB.push(dev.createBindGroup({ layout: lBF, entries: [
        { binding: 0, resource: { buffer: R.bufs.uBF[c] } },
        { binding: 1, resource: { buffer: R.bufs.ppA[c] } },
        { binding: 2, resource: { buffer: R.bufs.lut } },
        { binding: 3, resource: { buffer: R.bufs.ppB[c] } },
      ]}));
      R.bg.bfBA.push(dev.createBindGroup({ layout: lBF, entries: [
        { binding: 0, resource: { buffer: R.bufs.uBF[c] } },
        { binding: 1, resource: { buffer: R.bufs.ppB[c] } },
        { binding: 2, resource: { buffer: R.bufs.lut } },
        { binding: 3, resource: { buffer: R.bufs.ppA[c] } },
      ]}));
      R.bg.asm.push(dev.createBindGroup({ layout: lAsm, entries: [
        { binding: 0, resource: { buffer: R.bufs.uAsm[c] } },
        { binding: 1, resource: { buffer: R.bufs.ppA[c] } },
        { binding: 2, resource: { buffer: R.bufs.out[c] } },
      ]}));
    }
    R._mapped = new Array(CASC).fill(false);
    R.ready = true;
    return true;
  } catch (e){
    console.warn('[webgpu] water init failed:', e?.message || e);
    R.bufs = null; R.ready = false;
    return false;
  }
}

export function wgpuActive(){
  return !!(R.bufs && R.ready && gpu());
}

/* upload the CPU h0 for every cascade (call on spectrum-dirty) */
export function rebuildSpectrumWgpu(){
  if (!R.ready) return;
  const dev = gpu();
  for (let c = 0; c < CASC; c++){
    dev.queue.writeBuffer(R.bufs.h0[c], 0, genH0(c));
  }
}

/* per-frame uniform upload + one compute chain per cascade + readback */
export function stepWaterWgpu(t){
  if (!R.ready) return 0;
  const dev = gpu();
  let dispatches = 0;
  const encoder = dev.createCommandEncoder();
  const wg = Math.max(1, N / 8);
  for (let c = 0; c < CASC; c++){
    const uSpec = new Float32Array([ N, CASC_L[c], t, P.depth, P.h2Strength ]);
    dev.queue.writeBuffer(R.bufs.uSpec[c], 0, uSpec);
    let p = encoder.beginComputePass();
    p.setPipeline(R.pipes.spec); p.setBindGroup(0, R.bg.spec[c]);
    p.dispatchWorkgroups(wg, wg); p.end();
    dispatches++;
    let src = 0;   // 0 → ppA, 1 → ppB
    for (let d = 0; d < 2; d++){
      for (let s = 0; s < LOG2N; s++){
        const uBF = new Float32Array([ N, s, d, 0 ]);
        dev.queue.writeBuffer(R.bufs.uBF[c], 0, uBF);
        p = encoder.beginComputePass();
        p.setPipeline(R.pipes.bf);
        p.setBindGroup(0, src === 0 ? R.bg.bfAB[c] : R.bg.bfBA[c]);
        p.dispatchWorkgroups(wg, wg); p.end();
        dispatches++;
        src = 1 - src;
      }
    }
    /* 2·LOG2N (even) swaps → the result lands back in ppA */
    const uAsm = new Float32Array([ N, P.choppiness ]);
    dev.queue.writeBuffer(R.bufs.uAsm[c], 0, uAsm);
    p = encoder.beginComputePass();
    p.setPipeline(R.pipes.asm); p.setBindGroup(0, R.bg.asm[c]);
    p.dispatchWorkgroups(wg, wg); p.end();
    dispatches++;
    encoder.copyBufferToBuffer(R.bufs.out[c], 0, R.bufs.stage[c], 0, N * N * 8 * 4);
  }
  dev.queue.submit([encoder.finish()]);
  for (let c = 0; c < CASC; c++) enqueueReadback(c);
  return dispatches;
}
function enqueueReadback(c){
  if (R._mapped[c]) return;   // previous still mapped → keep last frame
  const dev = gpu();
  R._mapped[c] = true;
  dev.queue.onSubmittedWorkDone()
    .then(() => R.bufs.stage[c].mapAsync(R._READ))
    .then(range => {
      const ab = (typeof range.getArrayBuffer === 'function') ? range.getArrayBuffer() : range;
      handoff(c, new Float32Array(ab));
      R.bufs.stage[c].unmap();
      R._mapped[c] = false;
    }).catch(() => { R._mapped[c] = false; });
}
let _nanWarnAt = 0;
function handoff(c, f){
  /* NaN/Inf guard: if the WGSL math produced non-finite values, uploading
     them would render as a black/invalid water surface. Skip the frame and
     keep the last good result instead (cheap: sample every 512th float). */
  for (let i = 0; i < f.length; i += 512){
    if (!Number.isFinite(f[i])){
      const now = Date.now();
      if (now - _nanWarnAt > 2000){
        _nanWarnAt = now;
        console.warn('[water] WebGPU readback non-finite — keeping last frame');
      }
      return;
    }
  }
  const d = webDisp[c].image.data, dv = webDeriv[c].image.data;
  // out layout: disp = [f0,f1,f2,f3], deriv = [f4,f5,f6,f7]
  for (let i = 0, o = 0, q = 0; i < N * N; i++, o += 8, q += 4){
    d[q] = h16(f[o]);   d[q + 1] = h16(f[o + 1]);
    d[q + 2] = h16(f[o + 2]); d[q + 3] = h16(f[o + 3]);
    dv[q] = h16(f[o + 4]);   dv[q + 1] = h16(f[o + 5]);
    dv[q + 2] = h16(f[o + 6]); dv[q + 3] = h16(f[o + 7]);
  }
  webDisp[c].needsUpdate = true;
  webDeriv[c].needsUpdate = true;
}
