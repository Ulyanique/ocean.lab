/* ── auto-quality: nudge render scale toward the target frame rate ───── */
import { Q } from '../config.js';

/* Returns true if the render scale changed (caller reallocates targets).
   Auto quality is never allowed to swap the physical volume for the old
   analytic cloud card: weather and light transport must remain consistent
   in every quality mode. */
export function autoQualityTick(fps){
  if (!Q.auto) return false;
  const t = Q.targetFps;
  let changed = false;
  if (fps < t - 4 && Q.scale > 0.45){
    Q.scale = Math.max(0.4, Q.scale - (fps < t * 0.7 ? 0.15 : 0.05));
    changed = true;
  } else if (fps > t + 9 && Q.scale < 2.0){
    Q.scale = Math.min(2.0, Q.scale + 0.05);
    changed = true;
  }
  return changed;
}
