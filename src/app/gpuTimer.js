/* ── GPU frame timer (EXT_disjoint_timer_query_webgl2) ─────────────────
   Measures real GPU time per frame — CPU-side fps alone can't tell
   whether the GPU or the CPU is the bottleneck. Results arrive a few
   frames late (async queries); -1 until supported/ready. */
import { renderer } from '../gfx.js';

const gl = renderer.getContext();
const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
let active = null;
const pending = [];
let lastMs = -1;

export const gpuTimerSupported = !!ext;

export function gpuFrameBegin(){
  if (!ext || active || pending.length > 8) return;
  active = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
}

export function gpuFrameEnd(){
  if (!ext || !active) return;
  gl.endQuery(ext.TIME_ELAPSED_EXT);
  pending.push(active);
  active = null;
}

/* returns latest completed GPU frame time in ms, or -1 */
export function gpuFrameMs(){
  if (!ext) return -1;
  while (pending.length){
    const q = pending[0];
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)){
      pending.shift(); gl.deleteQuery(q);
      continue;
    }
    if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
    lastMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
    pending.shift(); gl.deleteQuery(q);
  }
  return lastMs;
}
