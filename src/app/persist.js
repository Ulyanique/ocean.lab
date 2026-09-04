/* ── settings persistence (localStorage, debounced) ──────────────────── */
import { P, F, Q, C, ISL, ASTRO, B } from '../config.js';

const LS_KEY = 'ocean.lab.settings.v1';

export function saveSettings(){
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ P, F, Q, B, C: {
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
