/* ── underwater god rays: bright-pass + two iterative radial blurs ───── */
import * as THREE from 'three';
import { F, P } from '../config.js';
import { camera } from '../gfx.js';
import { SUN } from '../sky.js';
import { raysPrePass, raysBlurPass, finalPass } from '../post.js';
import { T } from './targets.js';

const _sunView = new THREE.Vector3(), _sunPt = new THREE.Vector3();

/* renders the rays chain when underwater; returns whether rays are on.
   sceneTex = the resolved scene texture (TAA history or mainRT) */
export function renderRays(under, sceneTex){
  const want = under && F.godRays && P.godRays > 0.001;
  finalPass.u.uRaysOn.value = want ? 1.0 : 0.0;
  if (!want) return false;

  _sunView.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
  const front = _sunView.z < 0.15;                 // sun near/ahead of view
  _sunPt.copy(camera.position).addScaledVector(SUN.dir, 1000).project(camera);
  if (front) raysPrePass.u.uSunUV.value.set(_sunPt.x * 0.5 + 0.5, _sunPt.y * 0.5 + 0.5);
  const vis = front ? Math.min(1, 1.2 - _sunView.z) : Math.max(0, 1 + _sunView.z * 2) * 0.3;
  raysPrePass.u.uSunVis.value = vis * Math.max(0, Math.min(1, SUN.dir.y * 8 + 0.35));
  raysPrePass.u.uScene.value  = sceneTex;
  raysPrePass.u.uAspect.value = T.RW / T.RH;
  raysPrePass.u.uTexel.value.set(1 / T.raysRTA.width, 1 / T.raysRTA.height);
  raysPrePass.to(T.raysRTA);
  /* two radial passes: 16×16 = 256 effective taps, silky shafts */
  raysBlurPass.u.uSunUV.value.copy(raysPrePass.u.uSunUV.value);
  raysBlurPass.u.uTex.value = T.raysRTA.texture;
  raysBlurPass.u.uRange.value = 0.5;
  raysBlurPass.to(T.raysRTB);
  raysBlurPass.u.uTex.value = T.raysRTB.texture;
  raysBlurPass.u.uRange.value = 0.22;
  raysBlurPass.to(T.raysRTA);
  return true;
}
