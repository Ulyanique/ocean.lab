/* ── screenshot: grab the canvas right after present (F2 / UI button) ── */
import { renderer } from '../gfx.js';

let pending = false;

export function requestShot(){ pending = true; }

export function grabIfPending(){
  if (!pending) return;
  pending = false;
  renderer.domElement.toBlob(blob => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ocean-lab-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
}
