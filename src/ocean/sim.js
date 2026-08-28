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
import { CASC, CASC_L, P, F, Q } from '../config.js';
import { h0RT, resRT, foamRT } from './rt.js';
import { rebuildSpectrum } from './spectrum.js';
import { runIFFT } from './fft.js';
import { stepFoam, swapFoam, clearFoam, foamIdx } from './foam.js';
import { probeHeight } from './probe.js';

export { h0RT, resRT, foamRT, clearFoam, foamIdx, probeHeight };

export let h0Dirty = true;
export function markDirty(){ h0Dirty = true; }

let frameNo = 0;

/* simulate the active cascades; foam sim can be skipped entirely.
   Optimization: with interleaving on, cascade 0 (the largest tile —
   longest, slowest-moving waves) re-runs its IFFT every OTHER frame.
   Its butterfly chain is a third of all simulation passes, and the
   longest waves move well under a texel per frame, so the visual
   difference is nil (TAA absorbs the half-rate step too). Foam still
   advances every frame for every cascade — it is cheap and temporal. */
export function simulate(t, dt){
  if (h0Dirty){ rebuildSpectrum(); h0Dirty = false; }
  const nCasc = Math.max(1, Math.min(CASC, Q.cascades | 0));
  frameNo++;
  for (let c = 0; c < nCasc; c++){
    const skipIFFT = Q.fftInterleave && nCasc === CASC && c === 0 && (frameNo & 1) === 1;
    if (!skipIFFT) runIFFT(h0RT[c].texture, CASC_L[c], t, resRT[c]);
    if (F.foam) stepFoam(c, resRT[c].textures[0], dt);
  }
  if (F.foam) swapFoam();
}
