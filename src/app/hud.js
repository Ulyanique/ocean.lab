/* ── HUD: fps, GPU time, status line, auto-quality hook ──────────────── */
import { N } from '../config.js';
import { gpuFrameMs, gpuTimerSupported } from './gpuTimer.js';

const fpsEl  = document.getElementById('fps');
const statEl = document.getElementById('stat');

let acc = 0, frames = 0;

/* call once per frame; fires cb(fps) every 0.4 s with fresh numbers */
export function hudTick(dt, info, cb){
  acc += dt; frames++;
  if (acc <= 0.4) return;
  const fps = frames / acc;
  fpsEl.textContent = fps.toFixed(0);
  const gpu = gpuTimerSupported ? gpuFrameMs() : -1;
  statEl.textContent = N + '² fft · ' + info.casc + ' casc · '
    + info.rw + '×' + info.rh
    + (gpu > 0 ? ' · gpu ' + gpu.toFixed(1) + ' мс' : '')
    + (info.paused ? ' · пауза' : '')
    + (info.under ? ' · под водой' : '')
    + ' · η ' + info.waterY.toFixed(2) + ' м';
  cb(fps);
  acc = 0; frames = 0;
}
