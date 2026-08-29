/* ── Cooley-Tukey butterfly (twiddle + index) lookup texture ─────────── */
import * as THREE from 'three';
import { N } from '../config.js';

function makeButterflyTexture(n){
  const stages = Math.round(Math.log2(n));
  const rev = new Int32Array(n);
  for (let i = 0; i < n; i++){
    let x = i, r = 0;
    for (let b = 0; b < stages; b++){ r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const data = new Float32Array(stages * n * 4);
  for (let s = 0; s < stages; s++){
    for (let y = 0; y < n; y++){
      const k    = (y * (n >> (s + 1))) % n;
      const ang  = 2.0 * Math.PI * k / n;            // +i : inverse transform
      const span = 1 << s;
      const top  = (y % (1 << (s + 1))) < span;
      let z, w;
      if (s === 0){
        if (top){ z = rev[y];   w = rev[y + 1]; }
        else    { z = rev[y - 1]; w = rev[y];   }
      } else {
        if (top){ z = y;        w = y + span; }
        else    { z = y - span; w = y;        }
      }
      const o = (y * stages + s) * 4;
      data[o] = Math.cos(ang); data[o + 1] = Math.sin(ang); data[o + 2] = z; data[o + 3] = w;
    }
  }
  const t = new THREE.DataTexture(data, stages, n, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export const butterflyTex = makeButterflyTexture(N);
