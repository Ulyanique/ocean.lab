/* ── framebuffer allocation (render-scale aware) ─────────────────────── */
import { Q } from '../config.js';
import { renderer, camera, viewSize, colorRT } from '../gfx.js';
import { oceanU } from '../ocean/surface.js';

export const MAX_BLOOM = 5;

/* target registry — reallocated on resize / render-scale change */
export const T = {
  RW: 1, RH: 1,
  sceneRT: null, mainRT: null,
  raysRTA: null, raysRTB: null,
  fogRT: null,
  bloomRT: []
};

export function allocTargets(){
  const { w, h } = viewSize();
  const rw = Math.max(2, Math.round(w * Q.scale));
  const rh = Math.max(2, Math.round(h * Q.scale));
  if (rw === T.RW && rh === T.RH && T.sceneRT) return;
  T.RW = rw;
  T.RH = rh;
  [T.sceneRT, T.mainRT].forEach(rt => {
    if (rt){ if (rt.depthTexture) rt.depthTexture.dispose(); rt.dispose(); }
  });
  if (T.raysRTA) T.raysRTA.dispose();
  if (T.raysRTB) T.raysRTB.dispose();
  if (T.fogRT) T.fogRT.dispose();
  T.bloomRT.forEach(rt => rt.dispose());
  T.sceneRT = colorRT(T.RW, T.RH, true);
  T.mainRT  = colorRT(T.RW, T.RH, true);
  T.raysRTA = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  T.raysRTB = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  T.fogRT   = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  T.bloomRT = [];
  for (let i = 0; i < MAX_BLOOM; i++)
    T.bloomRT.push(colorRT(Math.max(2, T.RW >> (i + 1)), Math.max(2, T.RH >> (i + 1)), false));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  oceanU.uResolution.value.set(T.RW, T.RH);
}
