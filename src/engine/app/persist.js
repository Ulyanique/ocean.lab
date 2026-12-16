/* ── settings persistence (localStorage, debounced) ──────────────────── */
import { P, F, Q, C, ISL, ASTRO, B } from '../config.js';

const LS_KEY = 'ocean.lab.settings.v1';
const SETTINGS_REV = 2;

export function saveSettings(){
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ rev: SETTINGS_REV, P, F, Q, B, C: {
      mode: C.mode, fov: C.fov, sensitivity: C.sensitivity, inertia: C.inertia,
      invertY: C.invertY, speed: C.speed, boost: C.boost, collide: C.collide
    }, ISL: { ...ISL }, ASTRO: { ...ASTRO } }));
  } catch (e) { /* private mode etc. */ }
}

/* Copy only values whose type matches the shipped default: a stale or
   hand-edited save must never put NaN / a string / an object into a numeric
   or colour field (a string in P.scatter or NaN in P.choppiness is a black
   screen with no hint). Unknown keys are ignored; numbers must be finite. */
function mergeValidated(target, src){
  if (!src || typeof src !== 'object') return;
  for (const k of Object.keys(target)){
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    const def = target[k], v = src[k];
    if (typeof def === 'number'){
      if (typeof v === 'number' && Number.isFinite(v)) target[k] = v;
    } else if (typeof def === 'string'){
      if (typeof v === 'string' && v.length <= 64) target[k] = v;
    } else if (typeof def === 'boolean'){
      if (typeof v === 'boolean') target[k] = v;
    }
  }
}

export function loadSettings(){
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (!s || typeof s !== 'object') return false;
    mergeValidated(P, s.P);
    mergeValidated(F, s.F);
    mergeValidated(Q, s.Q);
    mergeValidated(B, s.B);
    mergeValidated(C, s.C);
    mergeValidated(ISL, s.ISL);
    mergeValidated(ASTRO, s.ASTRO);
    /* C.mode is a string enum picked by a select, not a free-form value */
    if (C.mode !== 'fly' && C.mode !== 'orbit') C.mode = 'fly';
    if (!Number.isFinite(Q.scale)) Q.scale = 1;
    Q.scale = Math.max(0.4, Math.min(2.0, Q.scale));
    /* One-time migration from the overexposed ACES defaults.  Preserve all
       physical/user settings, but do not resurrect the white solar bloom
       and 1.5× pixel cost that this revision replaces. */
    if ((s.rev || 0) < SETTINGS_REV){
      if (!s.B || s.B.tonemap === 'aces') B.tonemap = 'neutral';
      B.clouds = 'raymarch';              // retire the non-volumetric fallback
      P.exposure = Math.min(P.exposure, 0.95);
      P.bloom = Math.min(P.bloom, 0.24);
      Q.scale = Math.min(Q.scale, 1.0);
      saveSettings();
    }
    return true;
  } catch (e) { return false; }
}

let timer = 0;
export function scheduleSave(){
  clearTimeout(timer);
  timer = setTimeout(saveSettings, 600);
}

export function resetSettings(){
  try { localStorage.removeItem(LS_KEY); } catch (e) {}
  location.reload();
}
