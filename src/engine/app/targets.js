/* ── framebuffer allocation (render-scale aware) ─────────────────────── */
import { Q, F, P } from '../config.js';
import { renderer, camera, viewSize, colorRT } from '../gfx.js';
import { oceanU } from '../ocean/surface.js';

export const MAX_BLOOM = 5;

/* target registry — reallocated on resize / render-scale change */
export const T = {
  RW: 1, RH: 1,
  sceneRT: null, mainRT: null,
  raysRTA: null, raysRTB: null,
  fogRT: null,
  rainRT: null,   // post-TAA precipitation layer (premultiplied), shares mainRT's depth
  bloomRT: []
};

/* bloom chain and the precipitation layer are the two biggest optional
   allocations (a bloom pyramid is ~1/3 of a frame, rainRT a whole frame
   with a depth attachment). They are created on first use and released
   when no longer needed (see ensureBloomRT/ensureRainRT below), so a scene
   with bloom off and no rain allocates none of that GPU memory. */
function bloomWanted(){ return F.bloom && P.bloom > 0.001; }
function rainWanted(){ return F.ripples && P.rain > 0.05; }

export function freeBloomRT(){
  T.bloomRT.forEach(rt => rt.dispose());
  T.bloomRT = [];
}
export function freeRainRT(){
  if (!T.rainRT) return;
  T.rainRT.depthTexture = null;
  T.rainRT.dispose();
  T.rainRT = null;
}
export function ensureBloomRT(){
  if (T.bloomRT.length || !bloomWanted()) return T.bloomRT.length > 0;
  for (let i = 0; i < MAX_BLOOM; i++)
    T.bloomRT.push(colorRT(Math.max(2, T.RW >> (i + 1)), Math.max(2, T.RH >> (i + 1)), false));
  return true;
}
export function ensureRainRT(){
  if (T.rainRT || !rainWanted()) return !!T.rainRT;
  /* Precipitation is drawn AFTER the TAA resolve (see app/rain.js header:
     the neighbourhood clamp erases 1-px streaks moving 6 m/s) into a full-
     resolution RGBA target with mainRT's depth attached for occlusion, and
     composited in finalPass. */
  T.rainRT = colorRT(T.RW, T.RH, false);
  T.rainRT.depthBuffer = true;
  T.rainRT.depthTexture = T.mainRT.depthTexture;
  return true;
}

/* Called once per frame (cheap when state is unchanged): creates optional
   targets when they become active and releases them when they are turned off. */
export function syncOptionalTargets(rainOn){
  if (rainOn) ensureRainRT(); else freeRainRT();
  if (bloomWanted()) ensureBloomRT(); else freeBloomRT();
}

export function allocTargets(){
  const { w, h } = viewSize();
  T.RW = Math.max(2, Math.round(w * Q.scale));
  T.RH = Math.max(2, Math.round(h * Q.scale));
  [T.sceneRT, T.mainRT].forEach(rt => {
    if (rt){ if (rt.depthTexture) rt.depthTexture.dispose(); rt.dispose(); }
  });
  if (T.raysRTA) T.raysRTA.dispose();
  if (T.raysRTB) T.raysRTB.dispose();
  if (T.fogRT) T.fogRT.dispose();
  freeRainRT();
  freeBloomRT();
  T.sceneRT = colorRT(T.RW, T.RH, true);
  T.mainRT  = colorRT(T.RW, T.RH, true);
  T.raysRTA = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  T.raysRTB = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  T.fogRT   = colorRT(Math.max(2, T.RW >> 1), Math.max(2, T.RH >> 1), false);
  /* optional targets (rainRT, bloom pyramid) are (re)allocated by
     syncOptionalTargets() in the post pass when they are actually needed */
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  oceanU.uResolution.value.set(T.RW, T.RH);
}
