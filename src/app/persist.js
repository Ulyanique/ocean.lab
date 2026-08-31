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

export function loadSettings(){
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (!s) return false;
    if (s.P) Object.assign(P, s.P);
    if (s.F) Object.assign(F, s.F);
    if (s.Q) Object.assign(Q, s.Q);
    if (s.B) Object.assign(B, s.B);
    if (s.C) Object.assign(C, s.C);
    if (s.ISL) Object.assign(ISL, s.ISL);
    if (s.ASTRO) Object.assign(ASTRO, s.ASTRO);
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
