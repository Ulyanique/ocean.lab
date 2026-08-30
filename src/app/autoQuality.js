/* ── auto-quality: nudge render scale toward the target frame rate ───── */
import { Q, B } from '../config.js';
import { setBackend } from './backends.js';

let cloudDropAt = -1e9;

/* returns true if the render scale changed (caller reallocates targets).
   The volumetric cloud backend is the LAST automatic lever — after the
   scale floor is reached it downgrades to the cheap analytic deck
   (re-arming is manual, in the UI, so it never flaps back and forth). */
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
  if (B.clouds === 'raymarch' && fps < t - 10 &&
      performance.now() - cloudDropAt > 30000){
    cloudDropAt = performance.now();
    setBackend('clouds', 'fbm2d');
  }
  return changed;
}
