/* ── GPU timers (EXT_disjoint_timer_query_webgl2) ──────────────────────
   Normal mode records one whole-frame query for the HUD. Reference mode
   records non-overlapping coarse pass groups; results arrive asynchronously
   and are exposed through the reproducibility API. */
import { renderer } from '../gfx.js';

const gl = renderer.getContext();
const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
let active = null;
const pending = [];
let lastMs = -1;

let passProfiling = false;
let passActive = null;
const passPending = [];
const passSamples = new Map();
const MAX_SAMPLES = 96;

export const gpuTimerSupported = !!ext;

function queryReady(q){
  return gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
}
function queryMs(q){ return gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; }
function disjoint(){ return gl.getParameter(ext.GPU_DISJOINT_EXT); }

function pollPassQueries(){
  if (!ext) return;
  if (disjoint()){
    while (passPending.length) gl.deleteQuery(passPending.shift().query);
    passSamples.clear();
    return;
  }
  while (passPending.length && queryReady(passPending[0].query)){
    const { name, query } = passPending.shift();
    const ms = queryMs(query);
    gl.deleteQuery(query);
    if (!Number.isFinite(ms) || ms < 0) continue;
    const a = passSamples.get(name) || [];
    a.push(ms);
    if (a.length > MAX_SAMPLES) a.shift();
    passSamples.set(name, a);
  }
}

export function gpuFrameBegin(){
  if (!ext || passProfiling || active || pending.length > 8) return;
  active = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
}

export function gpuFrameEnd(){
  if (!ext || passProfiling || !active) return;
  gl.endQuery(ext.TIME_ELAPSED_EXT);
  pending.push(active);
  active = null;
}

/* returns latest completed GPU frame time in ms, or -1 */
export function gpuFrameMs(){
  if (!ext) return -1;
  while (pending.length){
    const q = pending[0];
    if (disjoint()){
      pending.shift(); gl.deleteQuery(q);
      continue;
    }
    if (!queryReady(q)) break;
    lastMs = queryMs(q);
    pending.shift(); gl.deleteQuery(q);
  }
  return lastMs;
}

export function setGpuPassProfiling(enabled){
  if (!ext) return false;
  /* Never flip modes while a query is open. The caller enables reference
     profiling before the first frame and disables it after a pass boundary. */
  if (active || passActive) return false;
  passProfiling = !!enabled;
  pollPassQueries();
  return true;
}

export function gpuPassBegin(name){
  if (!ext || !passProfiling || passActive || passPending.length > 64) return;
  pollPassQueries();
  const query = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
  passActive = { name, query };
}

export function gpuPassEnd(){
  if (!ext || !passProfiling || !passActive) return;
  gl.endQuery(ext.TIME_ELAPSED_EXT);
  passPending.push(passActive);
  passActive = null;
}

const percentile = (a, p) => {
  if (!a.length) return -1;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1)*p))];
};

export function gpuPassProfile(){
  pollPassQueries();
  const groups = {};
  for (const [name, values] of passSamples){
    const sum = values.reduce((a, b) => a + b, 0);
    groups[name] = {
      samples: values.length,
      meanMs: sum/values.length,
      medianMs: percentile(values, 0.5),
      p95Ms: percentile(values, 0.95)
    };
  }
  return { supported: !!ext, pending: passPending.length, groups };
}
