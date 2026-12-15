/* ── auto-quality: nudge render scale toward the target frame rate ───── */
import { Q } from '../config.js';

/* Render-scale ceiling for the governor: Q.scale is in CSS pixels, so 2× is
   pointless on a DPR-3 phone (6× the physical pixels → guaranteed throttle).
   Cap the physical product at ~2 device pixels per CSS pixel per axis. */
export function maxAutoScale(){
  const dpr = (typeof devicePixelRatio === 'number' && devicePixelRatio > 0) ? devicePixelRatio : 1;
  return Math.max(1.0, Math.min(2.0, dpr));
}

/* Returns true if the render scale changed (caller reallocates targets).
   Auto quality is never allowed to swap the physical volume for the old
   analytic cloud card: weather and light transport must remain consistent
   in every quality mode. */
export function autoQualityTick(fps){
  if (!Q.auto) return false;
  const t = Q.targetFps;
  let changed = false;
  const hi = maxAutoScale();
  if (fps < t - 4 && Q.scale > 0.45){
    Q.scale = Math.max(0.4, Q.scale - (fps < t * 0.7 ? 0.15 : 0.05));
    changed = true;
  } else if (fps > t + 9 && Q.scale < hi){
    Q.scale = Math.min(hi, Q.scale + 0.05);
    changed = true;
  }
  return changed;
}
