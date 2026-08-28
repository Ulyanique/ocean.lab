/* ══════════════════════════════════════════════════════════════════════
   OCEAN.LAB — spectral FFT ocean · main loop
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { P, N, CASC, IS_PHONE } from './config.js';
import {
  renderer, camera, viewSize, updateCamera, setSplashHandler,
  step, bootDone, colorRT
} from './gfx.js';
import { refreshSkyUniforms, skyMat, skyMesh, SUN } from './sky.js';
import { terrainMat, terrainMesh } from './terrain.js';
import { buoyMeshes } from './buoys.js';
import { simulate, resRT, foamRT, clearFoam, probeHeight } from './ocean/sim.js';
import * as SIM from './ocean/sim.js';
import { stepRipples, rippleTexture, ripCenter, addDrop, clearRipples } from './ocean/ripples.js';
import { oceanU, oceanMat, oceanMesh } from './ocean/surface.js';
import { BLOOM_LEVELS, blitPass, brightPass, downPass, upPass, raysPass, finalPass } from './post.js';
import { buildUI } from './ui.js';

/* ── static uniform wiring ───────────────────────────────────────────── */
for (let c = 0; c < CASC; c++){
  oceanU['uD' + c].value = resRT[c].textures[0];
  oceanU['uV' + c].value = resRT[c].textures[1];
}
terrainMat.uniforms.uDeriv1.value = resRT[1].textures[1];
terrainMat.uniforms.uDeriv2.value = resRT[2].textures[1];
buoyMeshes.forEach(m => {
  for (let c = 0; c < CASC; c++){
    m.material.uniforms['uD' + c].value = resRT[c].textures[0];
    m.material.uniforms['uV' + c].value = resRT[c].textures[1];
  }
});

/* scenes */
const sceneA = new THREE.Scene();          // sky + island + buoys
sceneA.add(skyMesh, terrainMesh);
buoyMeshes.forEach(b => sceneA.add(b));
const sceneO = new THREE.Scene();          // water surface
sceneO.add(oceanMesh);

/* ── framebuffers ────────────────────────────────────────────────────── */
let RW = 1, RH = 1, sceneRT = null, mainRT = null, raysRT = null, bloomRT = [];

function allocTargets(){
  const { w, h } = viewSize();
  RW = Math.max(2, Math.round(w * P.scale));
  RH = Math.max(2, Math.round(h * P.scale));
  [sceneRT, mainRT].forEach(rt => { if (rt){ if (rt.depthTexture) rt.depthTexture.dispose(); rt.dispose(); } });
  if (raysRT) raysRT.dispose();
  bloomRT.forEach(rt => rt.dispose());
  sceneRT = colorRT(RW, RH, true);
  mainRT  = colorRT(RW, RH, true);
  raysRT  = colorRT(Math.max(2, RW >> 1), Math.max(2, RH >> 1), false);
  bloomRT = [];
  for (let i = 0; i < BLOOM_LEVELS; i++)
    bloomRT.push(colorRT(Math.max(2, RW >> (i + 1)), Math.max(2, RH >> (i + 1)), false));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  oceanU.uResolution.value.set(RW, RH);
}

/* ── parameter → uniform sync ────────────────────────────────────────── */
const _c = new THREE.Color();
function syncUniforms(t){
  refreshSkyUniforms();
  const cp = camera.position;
  skyMat.uniforms.uCamPos.value.copy(cp);
  terrainMat.uniforms.uCamPos.value.copy(cp);
  terrainMat.uniforms.uTime.value = t;
  oceanU.uCamPos.value.copy(cp);
  oceanU.uTime.value = t;
  buoyMeshes.forEach(m => m.material.uniforms.uCamPos.value.copy(cp));

  const inv = 1.0 / Math.max(0.15, P.clarity);
  oceanU.uAbsorb.value.set(P.absorbR * inv, P.absorbG * inv, P.absorbB * inv);
  _c.set(P.scatter);   oceanU.uScatter.value.set(_c.r, _c.g, _c.b);
  _c.set(P.sss);       oceanU.uSSSColor.value.set(_c.r, _c.g, _c.b);
  oceanU.uSSSStrength.value = P.sssStrength;
  oceanU.uFoamAmount.value  = P.showFoam ? P.foamAmount : 0.0;
  oceanU.uShoreWidth.value  = P.shoreWidth;
  oceanU.uRefract.value     = P.refract;
  oceanU.uSSR.value         = P.ssr ? 1.0 : 0.0;
  oceanU.uGlitter.value     = P.glitter;
  oceanU.uRippleAmp.value   = P.rippleAmp;
  oceanU.uRip.value         = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);
  oceanMat.wireframe        = P.wire;

  _c.set(P.scatter);
  finalPass.u.uUWColor.value.set(_c.r * 0.30, _c.g * 0.30, _c.b * 0.30);
  finalPass.u.uUWDensity.value = 0.030 * inv;
  finalPass.u.uExposure.value  = P.exposure;
  finalPass.u.uBloomStr.value  = P.bloom;
  finalPass.u.uTime.value      = t;
  raysPass.u.uTint.value.set(_c.r * 1.4, _c.g * 1.4, _c.b * 1.4);
  raysPass.u.uStrength.value   = P.godRays;
  raysPass.u.uTime.value       = t;
}

/* ── splash: unproject a double-click onto the y=0 plane ─────────────── */
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hit = new THREE.Vector3();
setSplashHandler((sx, sy) => {
  const { w, h } = viewSize();
  _ndc.set((sx / w) * 2 - 1, -(sy / h) * 2 + 1);
  _ray.setFromCamera(_ndc, camera);
  if (_ray.ray.intersectPlane(_plane, _hit)){
    const d = _hit.distanceTo(camera.position);
    if (d < 400) addDrop(_hit.x, _hit.z, 1.6, 0.10 * P.splashStrength);
  }
});

/* ── main loop ───────────────────────────────────────────────────────── */
buildUI(allocTargets);
allocTargets();
addEventListener('resize', allocTargets);
if (window.visualViewport) visualViewport.addEventListener('resize', allocTargets);
clearFoam();
clearRipples();

const fpsEl  = document.getElementById('fps');
const statEl = document.getElementById('stat');
let simTime = 0, last = performance.now(), acc = 0, frames = 0, waterY = 0, under = 0, ready = false;

const _sunView = new THREE.Vector3(), _sunPt = new THREE.Vector3();
function loop(now){
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
  last = now;
  simTime += dt * P.timeScale;

  updateCamera(dt);
  syncUniforms(simTime);

  /* ---- ocean simulation + interactive ripples ---- */
  simulate(simTime, dt);
  stepRipples(dt * P.timeScale, camera.position.x, camera.position.z);
  for (let c = 0; c < CASC; c++) oceanU['uF' + c].value = foamRT[c][SIM.foamIdx].texture;
  oceanU.uRip.value = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);

  /* ---- water-height probe under the camera (for the underwater state) ---- */
  waterY = probeHeight(camera.position.x, camera.position.z);
  under = camera.position.y < waterY - 0.06 ? 1 : 0;
  oceanU.uUnderwater.value = under;
  finalPass.u.uUnder.value = under;

  /* ---- scene pass (sky, island, buoys) ---- */
  skyMesh.position.copy(camera.position);
  skyMesh.updateMatrixWorld(true);
  renderer.setRenderTarget(sceneRT);
  renderer.clear(true, true, false);
  renderer.render(sceneA, camera);

  /* ---- water pass: blit colour+depth, then draw the surface ---- */
  renderer.setRenderTarget(mainRT);
  renderer.clear(true, true, false);
  blitPass.u.uColor.value = sceneRT.texture;
  blitPass.u.uDepth.value = sceneRT.depthTexture;
  blitPass.to(mainRT);
  oceanU.uSceneColor.value = sceneRT.texture;
  oceanU.uSceneDepth.value = sceneRT.depthTexture;
  oceanU.uNear.value = camera.near; oceanU.uFar.value = camera.far;
  renderer.setRenderTarget(mainRT);
  renderer.render(sceneO, camera);

  /* ---- underwater god rays (half-res, sun projected to screen) ---- */
  if (under && P.godRays > 0.001){
    _sunView.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
    const front = _sunView.z < -0.05;                     // sun ahead of the camera
    _sunPt.copy(camera.position).addScaledVector(SUN.dir, 1000).project(camera);
    if (front) raysPass.u.uSunUV.value.set(_sunPt.x * 0.5 + 0.5, _sunPt.y * 0.5 + 0.5);
    const vis = front ? 1 : Math.max(0, 1 + _sunView.z * 4) * 0.4;
    raysPass.u.uSunVis.value = vis * Math.max(0, Math.min(1, SUN.dir.y * 6 + 0.2));
    raysPass.u.uDepthTex.value = mainRT.depthTexture;
    raysPass.to(raysRT);
  } else {
    renderer.setRenderTarget(raysRT);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, false, false);
  }

  /* ---- bloom ---- */
  brightPass.u.uTex.value = mainRT.texture;
  brightPass.u.uTexel.value.set(1 / RW, 1 / RH);
  brightPass.to(bloomRT[0]);
  for (let i = 0; i < BLOOM_LEVELS - 1; i++){
    downPass.u.uTex.value = bloomRT[i].texture;
    downPass.u.uTexel.value.set(1 / bloomRT[i].width, 1 / bloomRT[i].height);
    downPass.to(bloomRT[i + 1]);
  }
  for (let i = BLOOM_LEVELS - 1; i > 0; i--){
    upPass.u.uTex.value = bloomRT[i].texture;
    upPass.u.uTexel.value.set(1 / bloomRT[i].width, 1 / bloomRT[i].height);
    upPass.to(bloomRT[i - 1]);
  }

  /* ---- composite ---- */
  finalPass.u.uScene.value = mainRT.texture;
  finalPass.u.uBloom.value = bloomRT[0].texture;
  finalPass.u.uDepth.value = mainRT.depthTexture;
  finalPass.u.uRays.value  = raysRT.texture;
  finalPass.u.uTexel.value.set(1 / RW, 1 / RH);
  finalPass.u.uNear.value = camera.near; finalPass.u.uFar.value = camera.far;
  finalPass.to(null);

  /* ---- hud ---- */
  acc += dt; frames++;
  if (acc > 0.4){
    fpsEl.textContent = (frames / acc).toFixed(0);
    statEl.textContent = N + '² fft · ' + CASC + ' cascades · ' + RW + '×' + RH
                       + ' · ' + (under ? 'submerged' : 'surface')
                       + ' · η ' + waterY.toFixed(2) + ' m';
    acc = 0; frames = 0;
  }
  if (!ready){ ready = true; bootDone(); }
}

step('compiling shaders…');
requestAnimationFrame(loop);

addEventListener('error', e => {
  if (!ready){
    const errBox = document.getElementById('err');
    if (errBox){
      errBox.style.display = 'flex';
      errBox.innerHTML = 'Startup failed:<br><code style="color:#ffb">' + (e.message || e) + '</code>';
    }
  }
});
