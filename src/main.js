/* ══════════════════════════════════════════════════════════════════════
   OCEAN.LAB — spectral FFT ocean · main loop
   Every component is toggleable at runtime: disabled features skip their
   GPU passes entirely.  Quality knobs are hot-swappable.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { P, F, Q, C, N, CASC, ISL as ISLREF, ASTRO } from './config.js';
import {
  renderer, camera, viewSize, updateCamera, setSplashHandler, hotkeys, ctl,
  step, bootDone, colorRT
} from './gfx.js';
import { refreshSkyUniforms, skyMat, skyMesh, SUN } from './sky.js';
import { updateAstro } from './astro.js';
import { terrainMat, terrainMesh, rebuildTerrain } from './terrain.js';
import { buoyMeshes } from './buoys.js';
import { simulate, resRT, foamRT, clearFoam, probeHeight } from './ocean/sim.js';
import * as SIM from './ocean/sim.js';
import { stepRipples, rippleTexture, ripCenter, addDrop, clearRipples } from './ocean/ripples.js';
import { oceanU, oceanMat, oceanMesh, rebuildOceanMesh } from './ocean/surface.js';
import { blitPass, brightPass, downPass, upPass, raysPrePass, raysBlurPass, finalPass } from './post.js';
import { buildUI, refreshUI, refreshAstroUI } from './ui.js';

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

function syncSceneToggles(){
  terrainMesh.visible = F.island;
  buoyMeshes.forEach(b => { b.visible = F.buoys; });
}
syncSceneToggles();

/* ── framebuffers ────────────────────────────────────────────────────── */
const MAX_BLOOM = 5;
let RW = 1, RH = 1, sceneRT = null, mainRT = null, raysRTA = null, raysRTB = null, bloomRT = [];

function allocTargets(){
  const { w, h } = viewSize();
  RW = Math.max(2, Math.round(w * Q.scale));
  RH = Math.max(2, Math.round(h * Q.scale));
  [sceneRT, mainRT].forEach(rt => { if (rt){ if (rt.depthTexture) rt.depthTexture.dispose(); rt.dispose(); } });
  if (raysRTA) raysRTA.dispose();
  if (raysRTB) raysRTB.dispose();
  bloomRT.forEach(rt => rt.dispose());
  sceneRT = colorRT(RW, RH, true);
  mainRT  = colorRT(RW, RH, true);
  raysRTA = colorRT(Math.max(2, RW >> 1), Math.max(2, RH >> 1), false);
  raysRTB = colorRT(Math.max(2, RW >> 1), Math.max(2, RH >> 1), false);
  bloomRT = [];
  for (let i = 0; i < MAX_BLOOM; i++)
    bloomRT.push(colorRT(Math.max(2, RW >> (i + 1)), Math.max(2, RH >> (i + 1)), false));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  oceanU.uResolution.value.set(RW, RH);
}

/* ── parameter → uniform sync ────────────────────────────────────────── */
const _c = new THREE.Color();
function syncUniforms(t){
  refreshSkyUniforms(!F.sky, P.cloudCover, t);
  const cp = camera.position;
  skyMat.uniforms.uCamPos.value.copy(cp);
  if (F.island){
    terrainMat.uniforms.uCamPos.value.copy(cp);
    terrainMat.uniforms.uTime.value = t;
    terrainMat.uniforms.uCaustics.value = F.caustics ? 1.0 : 0.0;
  }
  oceanU.uCamPos.value.copy(cp);
  oceanU.uTime.value = t;
  if (F.buoys) buoyMeshes.forEach(m => m.material.uniforms.uCamPos.value.copy(cp));

  const inv = 1.0 / Math.max(0.15, P.clarity);
  oceanU.uAbsorb.value.set(P.absorbR * inv, P.absorbG * inv, P.absorbB * inv);
  _c.set(P.scatter);   oceanU.uScatter.value.set(_c.r, _c.g, _c.b);
  _c.set(P.sss);       oceanU.uSSSColor.value.set(_c.r, _c.g, _c.b);
  oceanU.uSSSStrength.value = F.sss ? P.sssStrength : 0.0;
  oceanU.uFoamAmount.value  = F.foam ? P.foamAmount : 0.0;
  oceanU.uShoreWidth.value  = P.shoreWidth;
  oceanU.uRefract.value     = P.refract;
  oceanU.uUseRefract.value  = F.refraction ? 1.0 : 0.0;
  oceanU.uSSR.value         = F.ssr ? 1.0 : 0.0;
  oceanU.uSSRSteps.value    = Q.ssrSteps | 0;
  oceanU.uCasc.value        = Math.max(1, Math.min(CASC, Q.cascades | 0));
  oceanU.uGlitter.value     = F.glitter ? P.glitter : 0.0;
  oceanU.uIsland.value      = F.island ? 1.0 : 0.0;
  oceanU.uRippleAmp.value   = P.rippleAmp;
  oceanU.uUseRip.value      = F.ripples ? 1.0 : 0.0;
  oceanU.uRip.value         = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);
  oceanMat.wireframe        = P.wire;

  _c.set(P.scatter);
  finalPass.u.uUWColor.value.set(_c.r * 0.30, _c.g * 0.30, _c.b * 0.30);
  finalPass.u.uUWDensity.value = 0.030 * inv;
  finalPass.u.uExposure.value  = P.exposure;
  finalPass.u.uBloomStr.value  = F.bloom ? P.bloom : 0.0;
  finalPass.u.uVignette.value  = F.vignette ? 0.34 : 0.0;
  finalPass.u.uGrain.value     = F.vignette ? 1.0 : 0.0;
  finalPass.u.uTime.value      = t;
  /* keep the ray tint bright even for murky scatter colours */
  raysPrePass.u.uTint.value.set(0.35 + _c.r * 1.2, 0.45 + _c.g * 1.2, 0.50 + _c.b * 1.2);
  raysPrePass.u.uStrength.value = P.godRays;
}

/* ── splash: unproject a double-click onto the y=0 plane ─────────────── */
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hit = new THREE.Vector3();
setSplashHandler((sx, sy) => {
  if (!F.ripples) return;
  const { w, h } = viewSize();
  _ndc.set((sx / w) * 2 - 1, -(sy / h) * 2 + 1);
  _ray.setFromCamera(_ndc, camera);
  if (_ray.ray.intersectPlane(_plane, _hit)){
    const d = _hit.distanceTo(camera.position);
    if (d < 400) addDrop(_hit.x, _hit.z, 1.6, 0.10 * P.splashStrength);
  }
});

/* ── hotkeys: O — режим камеры, P — пауза физики, H — скрыть UI ──────── */
hotkeys.KeyO = () => { C.mode = C.mode === 'fly' ? 'orbit' : 'fly';
  if (C.mode === 'orbit'){
    ctl.orbitTarget.copy(camera.position).addScaledVector(
      new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), C.orbitDist);
    ctl.orbitTarget.y = 0;
  }
  refreshUI();
};
hotkeys.KeyP = () => { ctl.paused = !ctl.paused; };
hotkeys.KeyH = () => { document.body.classList.toggle('ui-hidden'); };
hotkeys.F2   = () => { screenshot(); };

/* ── screenshot: render is already on screen; grab after next frame ──── */
let shotPending = false;
function screenshot(){ shotPending = true; }
function grabShot(){
  shotPending = false;
  renderer.domElement.toBlob(blob => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ocean-lab-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
}

/* ── settings persistence (localStorage, debounced) ──────────────────── */
const LS_KEY = 'ocean.lab.settings.v1';
function saveSettings(){
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ P, F, Q, C: {
      mode: C.mode, fov: C.fov, sensitivity: C.sensitivity, inertia: C.inertia,
      invertY: C.invertY, speed: C.speed, boost: C.boost, collide: C.collide
    }, ISL: { ...ISLREF }, ASTRO: { ...ASTRO } }));
  } catch (e) { /* private mode etc. */ }
}
function loadSettings(){
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (!s) return false;
    if (s.P) Object.assign(P, s.P);
    if (s.F) Object.assign(F, s.F);
    if (s.Q) Object.assign(Q, s.Q);
    if (s.C) Object.assign(C, s.C);
    if (s.ISL) Object.assign(ISLREF, s.ISL);
    if (s.ASTRO) Object.assign(ASTRO, s.ASTRO);
    return true;
  } catch (e) { return false; }
}
let saveTimer = 0;
function scheduleSave(){ clearTimeout(saveTimer); saveTimer = setTimeout(saveSettings, 600); }

/* ── UI + init ───────────────────────────────────────────────────────── */
let terrainTimer = 0;
function scheduleTerrainRebuild(){
  /* debounce: the 768² heightfield rebuild is ~100 ms, don't run it per slider tick */
  clearTimeout(terrainTimer);
  terrainTimer = setTimeout(() => { rebuildTerrain(); }, 180);
}
const hadSaved = loadSettings();
buildUI({
  onScaleChange: allocTargets,
  onMeshChange:  rebuildOceanMesh,
  onIslandChange: syncSceneToggles,
  onBloomChange: () => {},
  onTerrainRebuild: scheduleTerrainRebuild,
  onAnyChange: scheduleSave,
  onReset: () => { try { localStorage.removeItem(LS_KEY); } catch(e){} location.reload(); },
  onScreenshot: screenshot
});
if (hadSaved){ SIM.markDirty(); syncSceneToggles(); scheduleTerrainRebuild(); }
allocTargets();
addEventListener('resize', allocTargets);
if (window.visualViewport) visualViewport.addEventListener('resize', allocTargets);
clearFoam();
clearRipples();

const fpsEl  = document.getElementById('fps');
const statEl = document.getElementById('stat');
let simTime = 0, last = performance.now(), acc = 0, frames = 0;
let waterY = 0, under = 0, ready = false, simAccum = 0, probeCounter = 0;

const _sunView = new THREE.Vector3(), _sunPt = new THREE.Vector3();

function loop(now){
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
  last = now;
  const running = F.waves && !ctl.paused;
  if (running) simTime += dt * P.timeScale;

  updateCamera(dt, waterY);
  if (updateAstro(dt)) refreshAstroUI();
  syncUniforms(simTime);

  /* ---- ocean simulation (throttleable via Q.simRate) ---- */
  if (running){
    if (Q.simRate <= 0){
      simulate(simTime, dt);
    } else {
      simAccum += dt;
      const stepT = 1 / Q.simRate;
      if (simAccum >= stepT){ simulate(simTime, Math.min(simAccum, 0.1)); simAccum = 0; }
    }
  } else if (SIM.h0Dirty){
    simulate(simTime, dt);      // spectrum changed while frozen → one refresh
  }
  if (F.ripples && !ctl.paused) stepRipples(dt * P.timeScale, camera.position.x, camera.position.z);
  for (let c = 0; c < CASC; c++) oceanU['uF' + c].value = foamRT[c][SIM.foamIdx].texture;
  oceanU.uRip.value = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);

  /* ---- water-height probe (underwater detection, camera collide) ----
     read back every 3rd frame — GPU→CPU sync is the expensive part      */
  if (F.probe){
    if ((probeCounter++ % 3) === 0)
      waterY = probeHeight(camera.position.x, camera.position.z);
  } else waterY = 0;
  under = camera.position.y < waterY - 0.06 ? 1 : 0;
  oceanU.uUnderwater.value = under;
  finalPass.u.uUnder.value = under;

  /* ---- scene pass (sky + optional island / buoys) ---- */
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

  /* ---- underwater god rays: bright-pass + 2 iterative radial blurs ---- */
  const wantRays = under && F.godRays && P.godRays > 0.001;
  if (wantRays){
    _sunView.copy(SUN.dir).transformDirection(camera.matrixWorldInverse);
    const front = _sunView.z < 0.15;                 // generous: sun near/ahead of view
    _sunPt.copy(camera.position).addScaledVector(SUN.dir, 1000).project(camera);
    if (front) raysPrePass.u.uSunUV.value.set(_sunPt.x * 0.5 + 0.5, _sunPt.y * 0.5 + 0.5);
    const vis = front ? Math.min(1, 1.2 - _sunView.z) : Math.max(0, 1 + _sunView.z * 2) * 0.3;
    raysPrePass.u.uSunVis.value = vis * Math.max(0, Math.min(1, SUN.dir.y * 8 + 0.35));
    raysPrePass.u.uScene.value  = mainRT.texture;
    raysPrePass.u.uAspect.value = RW / RH;
    raysPrePass.u.uTexel.value.set(1 / raysRTA.width, 1 / raysRTA.height);
    raysPrePass.to(raysRTA);
    /* two radial passes: 16×16 = 256 effective taps, silky shafts */
    raysBlurPass.u.uSunUV.value.copy(raysPrePass.u.uSunUV.value);
    raysBlurPass.u.uTex.value = raysRTA.texture;
    raysBlurPass.u.uRange.value = 0.5;
    raysBlurPass.to(raysRTB);
    raysBlurPass.u.uTex.value = raysRTB.texture;
    raysBlurPass.u.uRange.value = 0.22;
    raysBlurPass.to(raysRTA);
  }
  finalPass.u.uRaysOn.value = wantRays ? 1.0 : 0.0;

  /* ---- bloom (skippable, depth adjustable) ---- */
  const nBloom = F.bloom && P.bloom > 0.001 ? Math.max(1, Math.min(MAX_BLOOM, Q.bloomLevels | 0)) : 0;
  if (nBloom > 0){
    brightPass.u.uTex.value = mainRT.texture;
    brightPass.u.uTexel.value.set(1 / RW, 1 / RH);
    brightPass.to(bloomRT[0]);
    for (let i = 0; i < nBloom - 1; i++){
      downPass.u.uTex.value = bloomRT[i].texture;
      downPass.u.uTexel.value.set(1 / bloomRT[i].width, 1 / bloomRT[i].height);
      downPass.to(bloomRT[i + 1]);
    }
    for (let i = nBloom - 1; i > 0; i--){
      upPass.u.uTex.value = bloomRT[i].texture;
      upPass.u.uTexel.value.set(1 / bloomRT[i].width, 1 / bloomRT[i].height);
      upPass.to(bloomRT[i - 1]);
    }
  }

  /* ---- composite ---- */
  finalPass.u.uScene.value = mainRT.texture;
  finalPass.u.uBloom.value = nBloom > 0 ? bloomRT[0].texture : null;
  finalPass.u.uBloomStr.value = nBloom > 0 ? P.bloom : 0.0;
  finalPass.u.uDepth.value = mainRT.depthTexture;
  finalPass.u.uRays.value  = raysRTA.texture;
  finalPass.u.uTexel.value.set(1 / RW, 1 / RH);
  finalPass.u.uNear.value = camera.near; finalPass.u.uFar.value = camera.far;
  finalPass.to(null);

  /* ---- screenshot (canvas still holds the frame right after present) */
  if (shotPending) grabShot();

  /* ---- hud + auto-quality ---- */
  acc += dt; frames++;
  if (acc > 0.4){
    const fps = frames / acc;
    fpsEl.textContent = fps.toFixed(0);
    statEl.textContent = N + '² fft · ' + oceanU.uCasc.value + ' casc · ' + RW + '×' + RH
                       + (ctl.paused ? ' · пауза' : '')
                       + (under ? ' · под водой' : '')
                       + ' · η ' + waterY.toFixed(2) + ' м';
    /* auto-quality: nudge render scale toward the target frame rate */
    if (Q.auto){
      const t = Q.targetFps;
      if (fps < t - 4 && Q.scale > 0.45){
        Q.scale = Math.max(0.4, Q.scale - (fps < t * 0.7 ? 0.15 : 0.05));
        allocTargets(); refreshUI();
      } else if (fps > t + 9 && Q.scale < 2.0){
        Q.scale = Math.min(2.0, Q.scale + 0.05);
        allocTargets(); refreshUI();
      }
    }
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
