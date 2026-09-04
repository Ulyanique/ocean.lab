/* ══════════════════════════════════════════════════════════════════════
   BACKEND REGISTRY — switchable implementations of components.
   Each component declares a set of backends {id → {label, hint?}} and an
   optional onSwitch hook (applies the implementation: shader rebuild,
   RT realloc, …). The active id lives in B (config.js) and is persisted
   with the rest of the settings (persist.js).

     // in the component module (e.g. post.js):
     defineComponent('tonemap',
       { aces:{label:'ACES'}, agx:{label:'AgX'} },
       id => { finalPass.mat.fragmentShader = finalPassFS(id); … });

     // in the UI (ui.js) — a «Реализация» select per component:
     backendRow(par, 'tonemap', 'Тонмаппинг');

   main.js wires setOnSwitched() → persist + UI refresh, so programmatic
   switches (auto-quality fallbacks) take the same path as the UI.
   ══════════════════════════════════════════════════════════════════════ */
import { B } from '../config.js';

const components = new Map();   // comp -> { backends, onSwitch }
let onSwitched = null;

export function defineComponent(comp, backends, onSwitch){
  components.set(comp, { backends, onSwitch });
  if (!B[comp] || !backends[B[comp]]) B[comp] = Object.keys(backends)[0];
  return components.get(comp);
}

export function getComponent(comp){ return components.get(comp) || null; }

/* [[id, label], …] for select rows */
export function listBackends(comp){
  const c = components.get(comp);
  return c ? Object.entries(c.backends).map(([id, b]) => [id, b.label]) : [];
}

/* switch the active backend of a component; false if unknown component/id
   or no change. Runs the component hook, then the global switch notice. */
export function setBackend(comp, id){
  const c = components.get(comp);
  if (!c || !c.backends[id] || B[comp] === id) return false;
  B[comp] = id;
  if (c.onSwitch) c.onSwitch(id);
  if (onSwitched) onSwitched(comp, id);
  return true;
}

export function setOnSwitched(fn){ onSwitched = fn; }
