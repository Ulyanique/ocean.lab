/* ── shared simulation render targets ────────────────────────────────── */
import { N, CASC } from '../config.js';
import { rtRaw, rtSmooth } from '../gfx.js';

export const h0RT = [], resRT = [], foamRT = [];
for (let c = 0; c < CASC; c++){
  h0RT.push(rtRaw(N, N, 1));                              // h0(k) | conj(h0(-k))
  resRT.push(rtSmooth(N, N, 2));                          // [0]=disp+J [1]=derivatives
  foamRT.push([rtSmooth(N, N, 1), rtSmooth(N, N, 1)]);    // temporal foam ping-pong
}
