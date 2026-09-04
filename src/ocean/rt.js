/* ── shared simulation render targets ────────────────────────────────── */
import { N, CASC } from '../config.js';
import { rtRaw, rtSmooth } from '../gfx.js';

import * as THREE from 'three';

export const h0RT = [], resRT = [], foamRT = [];
for (let c = 0; c < CASC; c++){
  h0RT.push(rtRaw(N, N, 1));                              // h0(k) | conj(h0(-k))
  const res = rtSmooth(N, N, 2);                          // [0]=disp+J [1]=derivatives
  /* Mip chain on the simulation results.  The ocean grid's ring spacing
     grows 2 %/ring (≈20 m at 1 km, 130 m at 6.5 km) while the coarse cascade
     holds 3 m waves; point-sampling it in the vertex shader aliased those
     into random vertex heights — the storm probe's box-shaped crest
     silhouettes on the horizon.  With mips the vertex fetch picks the LOD
     matching its footprint and the fragment slope fetch is filtered
     automatically (less far-field normal shimmer, less specular aliasing).
     three.js regenerates the chain after each render into the target. */
  res.textures.forEach(t => {
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
  });
  resRT.push(res);
  foamRT.push([rtSmooth(N, N, 1), rtSmooth(N, N, 1)]);    // temporal foam ping-pong
}
