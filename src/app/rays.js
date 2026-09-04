/* ── underwater god rays: bright-pass + two iterative radial blurs ───── */
import * as THREE from 'three';
import { F, P } from '../config.js';
import { camera } from '../gfx.js';
import { SUN } from '../sky.js';
import { raysPrePass, raysBlurPass, finalPass } from '../post.js';
import { T } from './targets.js';

const _sunView = new THREE.Vector3(), _sunPt = new THREE.Vector3();

/* renders the rays chain; returns whether rays are on.
   Underwater: classic god rays through the Snell window.
   Above water: crepuscular rays — the sun low behind a broken cloud
   deck throws golden shafts through the gaps; the bright-pass sees the
   already-shadowed sky, so cloud edges carve the beams for free.
   sceneTex = the resolved scene texture (TAA history or mainRT) */
export function renderRays(under, sceneTex){
  /* crepuscular window: low sun + broken clouds (gaps needed both ways) */
  const cc = P.cloudCover;
  const lowSun = Math.max(0, Math.min(1, (0.35 - SUN.dir.y) * 4)) *
                 Math.max(0, Math.min(1, SUN.dir.y * 12 + 0.4));
  const crep = (!under && cc > 0.12 && cc < 0.9)
    ? lowSun * Math.min(1, (cc - 0.12) * 3.2) * Math.min(1, (0.9 - cc) * 4) : 0;
  const want = F.godRays && P.godRays > 0.001 && (under || crep > 0.02);
  finalPass.u.uRaysOn.value = want ? 1.0 : 0.0;
  if (!want) return false;

  _sunView.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
  const front = _sunView.z < 0.15;                 // sun near/ahead of view
  _sunPt.copy(camera.position).addScaledVector(SUN.dir, 1000).project(camera);
  if (front) raysPrePass.u.uSunUV.value.set(_sunPt.x * 0.5 + 0.5, _sunPt.y * 0.5 + 0.5);
  const vis = front ? Math.min(1, 1.2 - _sunView.z) : Math.max(0, 1 + _sunView.z * 2) * 0.3;
  raysPrePass.u.uSunVis.value = vis * Math.max(0, Math.min(1, SUN.dir.y * 8 + 0.35));
  if (under){
    /* shafts through the Snell window: the actual sun colour, spectrally
       filtered by the water column between the surface and the camera
       (red absorbed first) — teal by day, warmer toward sunset, instead of
       a fixed teal tint. */
    const inv = 1.0 / Math.max(0.15, P.clarity);
    const d = Math.max(0, finalPass.u.uCamDepth.value);   // camera depth, m
    raysPrePass.u.uTint.value.set(
      SUN.color.x * Math.exp(-P.absorbR * inv * d),
      SUN.color.y * Math.exp(-P.absorbG * inv * d),
      SUN.color.z * Math.exp(-P.absorbB * inv * d));
    raysPrePass.u.uStrength.value = 0.8 * P.godRays;
    /* the whole window is the source: lower the bright-pass gate and keep
       the radial blur centre inside the frame (a high sun projects outside
       the viewport and the shafts would fan out of a clamped corner). */
    raysPrePass.u.uGate.value = 0.10;
    raysPrePass.u.uSunUV.value.clampScalar(0.06, 0.94);
  } else {
    /* golden crepuscular beams, tinted by the actual sun colour.
       SUN.color is a Vector3 (.x/.y/.z) — .r/.g/.b are undefined and
       would poison the tint with NaN, blacking out the whole frame */
    raysPrePass.u.uTint.value.set(
      0.55 * SUN.color.x * 0.25 + 0.30,
      0.45 * SUN.color.y * 0.25 + 0.22,
      0.30 * SUN.color.z * 0.25 + 0.14);
    raysPrePass.u.uStrength.value = 0.34 * P.godRays * crep;
    raysPrePass.u.uGate.value = 0.30;
  }
  raysPrePass.u.uScene.value  = sceneTex;
  raysPrePass.u.uDepth.value  = T.mainRT.depthTexture;
  raysPrePass.u.uUnder.value  = under ? 1.0 : 0.0;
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
