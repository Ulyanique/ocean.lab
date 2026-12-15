/* ── bloom chain: bright-pass → down/up pyramid (skippable) ──────────── */
import { F, P, Q } from '../config.js';
import { brightPass, downPass, upPass } from '../post.js';
import { T, MAX_BLOOM } from './targets.js';

/* runs the bloom pyramid; returns level count (0 = off).
   sceneTex = the resolved scene texture (TAA history or mainRT) */
export function renderBloom(sceneTex){
  const n = F.bloom && P.bloom > 0.001
    ? Math.max(1, Math.min(MAX_BLOOM, Q.bloomLevels | 0)) : 0;
  if (n <= 0 || T.bloomRT.length < n) return 0;
  brightPass.u.uTex.value = sceneTex;
  brightPass.u.uTexel.value.set(1 / T.RW, 1 / T.RH);
  brightPass.to(T.bloomRT[0]);
  for (let i = 0; i < n - 1; i++){
    downPass.u.uTex.value = T.bloomRT[i].texture;
    downPass.u.uTexel.value.set(1 / T.bloomRT[i].width, 1 / T.bloomRT[i].height);
    downPass.to(T.bloomRT[i + 1]);
  }
  for (let i = n - 1; i > 0; i--){
    upPass.u.uTex.value = T.bloomRT[i].texture;
    upPass.u.uTexel.value.set(1 / T.bloomRT[i].width, 1 / T.bloomRT[i].height);
    upPass.to(T.bloomRT[i - 1]);
  }
  return n;
}
