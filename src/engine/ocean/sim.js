/* ══════════════════════════════════════════════════════════════════════
   SPECTRAL FFT OCEAN SIMULATION — thin orchestrator.
   The parts live in small replaceable modules:
     rt.js         shared render targets (h0 / result / foam)
     butterfly.js  Cooley-Tukey twiddle+index LUT
     spectrum.js   JONSWAP+TMA + Donelan-Banner + parametric swell → h0(k)
     fft.js        time evolution + butterfly chain + assemble (IFFT)
     foam.js       temporal Jacobian foam
     probe.js      1×1 async water-height probe
   ══════════════════════════════════════════════════════════════════════ */
import { CASC, CASC_L, P, F, Q, B } from '../config.js';
import { h0RT, resRT, foamRT } from './rt.js';
import { rebuildSpectrum } from './spectrum.js';
import { runIFFT } from './fft.js';
import { rebuildGerstnerWaves, runGerstner } from './gerstner.js';
import { stepFoam, swapFoam, clearFoam, foamIdx } from './foam.js';
import { probeHeight } from './probe.js';
import { setBackend } from '../app/backends.js';
import { webDisp, webDeriv, wgpuActive, stepWaterWgpu, rebuildSpectrumWgpu } from '../webgpu/fftWater.js';

export { h0RT, resRT, foamRT, clearFoam, foamIdx, probeHeight };

export let h0Dirty = true;
export function markDirty(){ h0Dirty = true; }

/* active water displacement / derivative texture per cascade — WebGL2 FFT
   result (resRT) or the WebGPU compute handoff (webDisp/webDeriv). */
export function waterDispTex(c){ return (B.water === 'webgpu' && wgpuActive()) ? webDisp[c] : resRT[c].textures[0]; }
export function waterDerivTex(c){ return (B.water === 'webgpu' && wgpuActive()) ? webDeriv[c] : resRT[c].textures[1]; }

let frameNo = 0, lastGerst = null;

/* simulate the active cascades; foam sim can be skipped entirely.
   Optimization: with interleaving on, cascade 0 (the largest tile —
   longest, slowest-moving waves) re-runs its IFFT every OTHER frame.
   Its butterfly chain is a third of all simulation passes, and the
   longest waves move well under a texel per frame, so the visual
   difference is nil (TAA absorbs the half-rate step too). Foam still
   advances every frame for every cascade — it is cheap and temporal. */
export function simulate(t, dt){
  const nCasc = Math.max(1, Math.min(CASC, Q.cascades | 0));
  frameNo++;
  if (lastGerst !== !!Q.gerstner){ lastGerst = !!Q.gerstner; h0Dirty = true; }
  /* Gerstner fallback: one analytic pass per cascade writes the same MRT
     layout, so foam / probe / buoys / surface stay untouched (~20× fewer
     sim passes for weak GPUs) */
  if (Q.gerstner){
    if (h0Dirty){ rebuildGerstnerWaves(); h0Dirty = false; }
    for (let c = 0; c < nCasc; c++){
      runGerstner(c, t, resRT[c]);
      if (F.foam) stepFoam(c, resRT[c].textures[0], dt);
    }
    if (F.foam) swapFoam();
    return;
  }
  /* WebGPU compute IFFT backend (hybrid: WGSL compute → CPU handoff into the
     unchanged WebGL2 render path). Falls back to the FFT path if the device
     is unavailable / not ready. The step is wrapped: a real WebGPU device can
     throw at dispatch/submit (validation, device loss) — and since simulate()
     runs BEFORE the final composite in the frame loop, an uncaught throw here
     would skip the composite every frame → a permanently black screen. On
     failure we switch back to 'fft' (re-points every consumer texture + UI)
     and fall through to the WebGL2 path below. */
  if (B.water === 'webgpu' && wgpuActive()){
    try {
      if (h0Dirty){ rebuildSpectrumWgpu(); h0Dirty = false; }
      stepWaterWgpu(t);
      for (let c = 0; c < nCasc; c++){
        if (F.foam) stepFoam(c, webDisp[c], dt);
      }
      if (F.foam) swapFoam();
      return;
    } catch (e){
      console.warn('[water] WebGPU compute failed, falling back to WebGL2 FFT:', e?.message || e);
      setBackend('water', 'fft');
    }
  }
  if (h0Dirty){ rebuildSpectrum(); h0Dirty = false; }
  for (let c = 0; c < nCasc; c++){
    const skipIFFT = Q.fftInterleave && nCasc === CASC && c === 0 && (frameNo & 1) === 1;
    if (!skipIFFT) runIFFT(h0RT[c].texture, CASC_L[c], t, resRT[c]);
    if (F.foam) stepFoam(c, resRT[c].textures[0], dt);
  }
  if (F.foam) swapFoam();
}
