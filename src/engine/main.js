/* ══════════════════════════════════════════════════════════════════════
   OCEAN.LAB — spectral FFT ocean · entry point / frame orchestrator.
   All real work lives in small replaceable modules:
     app/targets.js      framebuffer allocation
     app/uniformSync.js  parameter → uniform sync
     app/rays.js         god-rays chain
     app/bloom.js        bloom pyramid
     app/hud.js          fps / GPU-time HUD
     app/autoQuality.js  render-scale governor
     app/gpuTimer.js     EXT_disjoint_timer_query wrapper
     app/persist.js      localStorage settings
     app/screenshot.js   F2 capture
   ══════════════════════════════════════════════════════════════════════ */
import './ocean.css';
import * as THREE from 'three';
import { P, F, Q, C, CASC, B, QS, REPRO_MODE } from './config.js';
import {
  renderer, camera, viewSize, updateCamera, setSplashHandler, hotkeys, ctl,
  step, bootDone
} from './gfx.js';
import { skyMesh, skyMat, SUN } from './sky.js';
import { updateAstro } from './astro.js';
import { terrainMat, terrainMesh, rebuildTerrain } from './terrain.js';
import { buoyMeshes } from './buoys.js';
import { boatMeshes, boatU, boatState, BOAT_DIMENSIONS, updateBoat } from './boat.js';
import { simulate, resRT, foamRT, clearFoam, probeHeight, waterDispTex } from './ocean/sim.js';
import * as SIM from './ocean/sim.js';
import { probePass } from './ocean/probe.js';
import { webDisp, webDeriv, wgpuActive, initWater } from './webgpu/fftWater.js';
import { stepRipples, rippleTexture, ripCenter, addDrop, clearRipples } from './ocean/ripples.js';
import { stepShore, shoreTexture, clearShore } from './ocean/shore.js';
import { oceanU, oceanMesh, rebuildOceanMesh } from './ocean/surface.js';
import { sprayMesh, sprayU } from './app/spray.js';
import { rainMesh, rainScene, driveRain } from './app/rain.js';
import { updateWeather, WX, takeThunder } from './app/weather.js';
import { birdsMesh, birdsU } from './app/birds.js';
import { startDemo, stopDemo, updateDemo, demoActive } from './app/demo.js';
import { initAudio, updateAudio } from './app/audio.js';
import { blitPass, finalPass } from './post.js';
import { buildUI, refreshUI, refreshAstroUI, refreshLive } from './ui.js';
import { T, allocTargets as allocTargetsBase, syncOptionalTargets } from './app/targets.js';
import { taaJitter, taaResolve, taaResize } from './app/taa.js';
import { syncUniforms, eyeAdaptation, WEATHER_OUT } from './app/uniformSync.js';
import { measureExposure } from './app/exposure.js';
import { renderZenith, zenithRT } from './app/zenith.js';
import { renderIBL } from './app/ibl.js';
import { renderRays } from './app/rays.js';
import { renderFog } from './app/fog.js';
import { renderBloom } from './app/bloom.js';
import { hudTick } from './app/hud.js';
import { shaderWatch } from './app/shaderWatch.js';
import { autoQualityTick } from './app/autoQuality.js';
import { gpuFrameBegin, gpuFrameEnd, gpuPassBegin, gpuPassEnd } from './app/gpuTimer.js';
import { loadSettings, scheduleSave, resetSettings } from './app/persist.js';
import { applyTier } from './app/gpuTier.js';
import { setOnSwitched, defineComponent } from './app/backends.js';
import { renderClouds, cloudsResize } from './clouds.js';
import { requestShot, grabIfPending } from './app/screenshot.js';
import { random } from './app/random.js';

/* preloader: the static module graph is in — the body now wires scenes,
   render targets and UI (boot stage "scene") */
step('preparing scene…', 0.62);

/* The reference harness (?repro=1) is ~30 KB of capture/probe code that the
   interactive app never runs. It must still apply its scene/camera/RNG
   state BEFORE settings load and the first frame, so it is loaded with a
   top-level await only in repro mode: interactive visits never fetch it
   (the conditional await is not evaluated, so module evaluation stays
   synchronous), while ?repro=1 waits for it once before booting. */
const _repro = REPRO_MODE ? await import('./app/repro.js') : null;
const _noop = () => {};
const initRepro           = _repro ? _repro.initRepro           : () => false;
const reproFixedDt        = _repro ? _repro.reproFixedDt        : (d => d);
const reproStartTime      = _repro ? _repro.reproStartTime      : () => 0;
const reproFrameBegin     = _repro ? _repro.reproFrameBegin     : _noop;
const reproFrameComplete  = _repro ? _repro.reproFrameComplete  : _noop;

/* target realloc + TAA history + cloud buffers always go together */
function allocTargets(){ allocTargetsBase(); taaResize(); cloudsResize(); }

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
for (let c = 0; c < CASC; c++){
  boatU['uD' + c].value = resRT[c].textures[0];
  boatU['uV' + c].value = resRT[c].textures[1];
}

/* ── water backend wiring: point every disp/deriv consumer at the active
   implementation (WebGL2 FFT result vs the WebGPU compute handoff) ────── */
function wireWater(){
  const use = B.water === 'webgpu' && wgpuActive();
  for (let c = 0; c < CASC; c++){
    const d = use ? webDisp[c] : resRT[c].textures[0];
    const v = use ? webDeriv[c] : resRT[c].textures[1];
    oceanU['uD' + c].value = d; oceanU['uV' + c].value = v;
    buoyMeshes.forEach(m => { m.material.uniforms['uD' + c].value = d; m.material.uniforms['uV' + c].value = v; });
    boatU['uD' + c].value = d; boatU['uV' + c].value = v;
    probePass.u['uD' + c].value = d;
  }
  terrainMat.uniforms.uDeriv1.value = use ? webDeriv[1] : resRT[1].textures[1];
  terrainMat.uniforms.uDeriv2.value = use ? webDeriv[2] : resRT[2].textures[1];
  sprayU.uD0.value = use ? webDisp[0] : resRT[0].textures[0];
}

/* register the water component in the backend registry. 'fft' is the
   default (unchanged path); 'webgpu' is the compute backend. The hook
   re-points the shared textures and forces a one-frame spectrum rebuild. */
defineComponent('water',
  { fft:   { label: 'WebGL2 FFT', hint: 'the reference 60-pass fragment pipeline' },
    webgpu:{ label: 'WebGPU compute', hint: 'WGSL compute IFFT + CPU handoff (no WebGPU → auto-fallback)' } },
  id => {
    SIM.markDirty();
    if (id === 'webgpu')
      /* init is async: re-point the shared textures only once the device +
         buffers are ready (wireWater with ok=false just keeps the fft RTs) */
      initWater().then(ok => wireWater());
    else
      wireWater();
  });
wireWater();

/* ── scenes ──────────────────────────────────────────────────────────── */
const sceneA = new THREE.Scene();          // sky + island + buoys
sceneA.add(skyMesh, terrainMesh, birdsMesh);
buoyMeshes.forEach(b => sceneA.add(b));
boatMeshes.forEach(b => sceneA.add(b));
const sceneO = new THREE.Scene();          // water surface
sceneO.add(oceanMesh, sprayMesh);   // rain has its own post-TAA scene (app/rain.js)

function syncSceneToggles(){
  terrainMesh.visible = F.island;
  buoyMeshes.forEach(b => { b.visible = F.buoys; });
  boatMeshes.forEach(b => { b.visible = F.boat; });
}
/* One extra water-only draw at the chosen reference frame. It reuses the
   exact displaced surface shader but routes encoded normal+foam to colour. */
function renderNormalFoam(target){
  oceanU.uReproOutput.value = 1.0;
  renderer.setRenderTarget(target);
  renderer.clear(true, false, false);
  renderer.render(oceanMesh, camera);
  oceanU.uReproOutput.value = 0.0;
}
syncSceneToggles();

/* ── splash: unproject a double-click onto the y=0 plane ─────────────── */
const _ray = new THREE.Raycaster(), _ndc = new THREE.Vector2();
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

/* ── hotkeys: O камера, P пауза, H скрыть UI, F2 скриншот ────────────── */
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
hotkeys.F2   = () => { requestShot(); };
const demoHooks = {
  markDirty: () => SIM.markDirty(),
  syncScene: () => syncSceneToggles(),
  refreshUI: () => refreshUI()
};
hotkeys.KeyG = () => { demoActive() ? stopDemo() : startDemo(demoHooks); };

/* audio needs a user gesture (autoplay policy): arm once, either input */
const armAudio = () => { initAudio(); removeEventListener('pointerdown', armAudio); removeEventListener('keydown', armAudio); };
addEventListener('pointerdown', armAudio);
addEventListener('keydown', armAudio);

/* ── UI + init ───────────────────────────────────────────────────────── */
let terrainTimer = 0;
function scheduleTerrainRebuild(){
  /* debounce: the 768² heightfield rebuild is ~100 ms */
  clearTimeout(terrainTimer);
  terrainTimer = setTimeout(() => {
    /* rebuildTerrain is chunked (async): swallow a failed rebuild here so it
       surfaces through the normal error channels instead of a bare rejection */
    Promise.resolve(rebuildTerrain()).catch(e => console.error('terrain rebuild failed:', e));
  }, 180);
}
/* Reference mode owns all state and deliberately ignores localStorage. */
const reproEnabled = initRepro();
const hadSaved = reproEnabled ? false : loadSettings();
const tiered = !hadSaved && !reproEnabled && !QS.get('raw');
if (tiered){ applyTier(renderer.getContext()); rebuildOceanMesh(); SIM.markDirty(); syncSceneToggles(); }
if (reproEnabled){
  boatState.angle = 1.90;
  updateBoat(0, 0);
  syncSceneToggles();
}
buildUI({
  onScaleChange: allocTargets,
  onMeshChange:  rebuildOceanMesh,
  onIslandChange: syncSceneToggles,
  onBloomChange: () => {},
  onTerrainRebuild: scheduleTerrainRebuild,
  onAnyChange: scheduleSave,
  onReset: resetSettings,
  onScreenshot: requestShot,
  onDemo: () => { demoActive() ? stopDemo() : startDemo(demoHooks); }
});
/* backend registry: any switch (UI or programmatic) persists + refreshes */
setOnSwitched(() => { scheduleSave(); refreshUI(); });
if (hadSaved){ SIM.markDirty(); syncSceneToggles(); scheduleTerrainRebuild(); }
allocTargets();
/* Debounced: allocTargets() disposes and reallocates sceneRT + mainRT +
   depth + 5 bloom mips + 2 ray buffers + fog. Dragging a window edge, or a
   mobile keyboard/address bar animating, fires resize continuously — one
   full realloc storm per event caused hitches and driver-side heap
   fragmentation. Same 180 ms treatment the terrain rebuild already gets. */
let resizeTimer = 0;
function scheduleAllocTargets(){
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(allocTargets, 180);
}
addEventListener('resize', scheduleAllocTargets);
if (window.visualViewport) visualViewport.addEventListener('resize', scheduleAllocTargets);
/* WebGPU water backend: bootstrap LAZILY — only if the user actually picked
   'webgpu' (persisted). On the default 'fft' path we must NOT create a real
   WebGPU device + compute pipelines at boot: on some GPU drivers a WebGPU
   device created alongside an active WebGL2 context disturbs the WebGL2
   context (loss → black canvas while the HTML UI stays alive). Switching to
   'webgpu' in the UI triggers initWater() via the component hook below. */
if (B.water === 'webgpu')
  initWater().then(ok => { if (ok){ wireWater(); SIM.markDirty(); } });
clearFoam();
clearRipples();
clearShore();

/* ── main loop ───────────────────────────────────────────────────────── */
let simTime = reproStartTime(), last = performance.now();
let waterY = 0, under = 0, ready = false, simAccum = 0, probeCounter = 0, wetLens = 0;
let lastAutoAlloc = 0;   // cooldown: an auto-quality change reallocates all targets

/* surface a per-frame exception in the HUD (throttled) instead of letting it
   silently skip the composite → black canvas with a live UI and no clue. */
let _lastLoopErr = '', _lastLoopErrAt = 0;
function loopErr(e){
  const msg = (e && e.message) ? e.message : String(e);
  const now = performance.now();
  if (msg !== _lastLoopErr || now - _lastLoopErrAt > 2000){
    _lastLoopErr = msg; _lastLoopErrAt = now;
    const at = e && e.stack ? (e.stack.split('\n')[1] || '').trim() : '';
    shaderWatch.reportJS(msg + (at ? '  @ ' + at : ''));
  }
}

function loop(now){
  requestAnimationFrame(loop);
  try {
  shaderWatch.tick();
  reproFrameBegin();
  const rawDt = Math.max(0, (now - last) / 1000);
  const realDt = Math.min(0.05, Math.max(0.0005, rawDt));
  const dt = reproFixedDt(realDt);
  last = now;
  const running = F.waves && !ctl.paused;
  if (running) simTime += dt * P.timeScale;

  updateCamera(dt, waterY);
  /* demo autopilot: any user input exits; otherwise it owns the camera */
  if (demoActive()){
    const k = ctl.keys;
    /* ctl.movedByHover: one pointermove on the canvas is a gesture too — the
       caption promises «ДВИЖЕНИЕ ИЛИ МЫШЬ — ВЫХОД»; the flag is consumed
       here so a single hover exits exactly once */
    if (ctl.drag || ctl.movedByHover || k.KeyW || k.KeyA || k.KeyS || k.KeyD || k.Space ||
        k.ControlLeft || k.KeyC || k.ArrowUp || k.ArrowDown) stopDemo();
    else updateDemo(dt);
  }
  ctl.movedByHover = false;
  if (updateAstro(dt)) refreshAstroUI();
  eyeAdaptation(dt);
  /* weather first: WX (precipitation, visibility, sun dimming, lightning)
     is read by syncUniforms, sky, clouds, ripples, audio in this frame */
  updateWeather(dt, simTime);
  syncUniforms(simTime);
  taaJitter();               // sub-pixel jitter for temporal supersampling

  gpuFrameBegin();
  gpuPassBegin('simulation');

  /* ---- ocean simulation (throttleable via Q.simRate) ---- */
  if (running){
    if (Q.simRate <= 0){
      simulate(simTime, dt);
    } else {
      simAccum += dt;
      if (simAccum >= 1 / Q.simRate){ simulate(simTime, Math.min(simAccum, 0.1)); simAccum = 0; }
    }
  } else if (SIM.h0Dirty){
    simulate(simTime, dt);      // spectrum changed while frozen → one refresh
  }
  /* boat feedback into the ripple field: churned water dropped astern
     whenever the boat crosses the camera-following ripple domain */
  if (F.ripples && F.boat && !ctl.paused && running){
    const bdx = boatState.x - camera.position.x, bdz = boatState.z - camera.position.z;
    if (bdx * bdx + bdz * bdz < 72 * 72 && random() < dt * 14){
      const stern = BOAT_DIMENSIONS.length*0.5 + 0.8;
      addDrop(boatState.x - boatState.fx * stern + (random() - 0.5) * 2,
              boatState.z - boatState.fz * stern + (random() - 0.5) * 2,
              0.9 + random() * 0.8, 0.016 * Math.min(P.boatSpeed / 7, 2));
    }
  }
  if (F.ripples && !ctl.paused) stepRipples(dt * P.timeScale, camera.position.x, camera.position.z);
  /* persistent shore swash (G13): the grid is fixed around the island, so it
     runs whenever the island exists (open-water scenes skip the empty pass) */
  if (F.island && !ctl.paused)
    stepShore(dt * P.timeScale, simTime, waterDispTex(0), waterDispTex(1));
  oceanU.uShore.value = shoreTexture();
  terrainMat.uniforms.uShore.value = shoreTexture();
  for (let c = 0; c < CASC; c++) oceanU['uF' + c].value = foamRT[c][SIM.foamIdx].texture;
  oceanU.uRip.value = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);

  /* ---- circling boat + Kelvin wake ---- */
  if (F.boat){
    if (running) updateBoat(dt * P.timeScale, P.boatSpeed);
    boatU.uPos.value.set(boatState.x, boatState.z);
    boatU.uFwd.value.set(boatState.fx, boatState.fz);
    boatU.uCamPos.value.copy(camera.position);
    /* forward speed drives the encounter frequency in the flotation model */
    boatU.uSpeed.value = P.boatSpeed;
    /* outward heel on the circle: tan φ = a_c/g = U²/(R·g), softened */
    boatU.uHeel.value = -Math.atan(P.boatSpeed * P.boatSpeed /
                                   (boatState.radius * 9.81)) * 2.2;
    oceanU.uWakeAmp.value = P.wakeAmp;
    oceanU.uBoatPhase.value = boatState.angle;
    oceanU.uBoatR.value = boatState.radius;
    oceanU.uBoatU.value = Math.max(P.boatSpeed, 2.0);
  } else oceanU.uWakeAmp.value = 0;
  gpuPassEnd();

  /* ---- spray particles (stateless GPU pool, one draw call) ----
     visible for wind-torn crests (wind > 4) OR the boat's bow spray */
  sprayMesh.visible = F.spray && F.foam && !under &&
                      (P.windSpeed > 4.0 || (F.boat && P.boatSpeed > 3.0));
  if (sprayMesh.visible){
    sprayU.uBoat.value.set(boatState.x, boatState.z, boatState.fx, boatState.fz);
    sprayU.uBoatSpeed.value = F.boat ? P.boatSpeed : 0;
    sprayU.uD0.value = waterDispTex(0);
    sprayU.uF0.value = foamRT[0][SIM.foamIdx].texture;
    sprayU.uF1.value = foamRT[1][SIM.foamIdx].texture;
    sprayU.uCamPos.value.copy(camera.position);
    sprayU.uTime.value = simTime;
    const wa = P.windDir * Math.PI / 180;
    sprayU.uWind.value.set(Math.cos(wa) * P.windSpeed, Math.sin(wa) * P.windSpeed);
    /* WEATHER_OUT, not P.*: with «Связная погода» on, spindrift follows the
       Beaufort onset ramp instead of the raw slider (see ocean/weather.js). */
    sprayU.uAmount.value = WEATHER_OUT.sprayAmount;
    sprayU.uSunColor.value.copy(SUN.color);
    /* ambient dims with night so spray never glows in the dark */
    const na = 1 - SUN.night * 0.93;
    sprayU.uAmbient.value.set(0.30 * na, 0.40 * na, 0.52 * na);
    sprayU.uPixRatio.value = T.RH / 1080;
    /* Perspective scale in pixels per metre at 1 m: a droplet of real
       diameter D at distance d covers uFocalPx*D/d pixels, exactly like
       every other object in the frame. */
    sprayU.uFocalPx.value = T.RH / (2*Math.tan(camera.fov*Math.PI/360));
  }

  /* ---- seabirds: procedural flock near the island shore, day only ---- */
  birdsMesh.visible = F.birds && SUN.night < 0.85 && !under;
  if (birdsMesh.visible){
    birdsU.uTime.value = simTime;
    birdsU.uCenter.value.set(F.island ? 120 : camera.position.x,
                             F.island ? -80 : camera.position.z);
    birdsU.uDay.value = (1 - SUN.night) * (WX.rain > 10 ? 0.3 : 1); // heavy rain grounds most birds
    const ba = 1 - SUN.night * 0.9;
    birdsU.uAmbient.value.set(0.38 * ba, 0.43 * ba, 0.50 * ba);
  }

  /* ---- falling precipitation (streak pool driven by the mm/h rate) ----
     WX (app/weather.js) already holds the DSD-derived flux, fall speed
     and snow phase for this frame; the pool only converts them.  Drawn
     later, after the TAA resolve (see renderRainLayer below). */
  rainMesh.visible = F.ripples && WX.rain > 0.05 && !under;
  if (rainMesh.visible){
    const ra = P.windDir * Math.PI / 180;
    const pixelM = 2 * Math.tan(camera.fov * Math.PI / 360) / T.RH;
    driveRain(WX.rain, WX.snow, ra, P.windSpeed, camera.position, simTime, pixelM);
    const rna = 1 - SUN.night * 0.9;
    rainMesh.material.uniforms.uAmbient.value.set(0.38 * rna, 0.43 * rna, 0.50 * rna);
    rainMesh.material.uniforms.uSunColor.value.copy(SUN.color);
    rainMesh.material.uniforms.uSunDir.value.copy(SUN.dir);
  }

  /* ---- water-height probe: read back every 3rd frame ---- */
  if (F.probe){
    if ((probeCounter++ % 3) === 0)
      waterY = probeHeight(camera.position.x, camera.position.z);
  } else waterY = 0;
  const wasUnder = under;
  under = camera.position.y < waterY - 0.06 ? 1 : 0;
  oceanU.uUnderwater.value = under;
  skyMat.uniforms.uUnderSky.value = under;
  skyMat.uniforms.uUnderBody.value.copy(finalPass.u.uUWColor.value).multiplyScalar(0.55);
  finalPass.u.uUnder.value = under;
  finalPass.u.uCamDepth.value = under ? Math.max(0, waterY - camera.position.y) : 0;
  /* wet lens: droplets cling to the camera for ~3 s after surfacing */
  if (wasUnder && !under) wetLens = 1;
  wetLens = under ? 0 : Math.max(0, wetLens - dt / 3.2);
  finalPass.u.uWet.value = P.wetLens * wetLens * wetLens; // ease-out fade

  /* ---- procedural audio driven by live sim state ---- */
  updateAudio(dt, {
    on: F.audio, volume: P.volume, wind: P.windSpeed, rain: WX.rain,
    rainFlux: WX.dropFluxVisible, snow: WX.snow, thunder: takeThunder(simTime),
    island: F.island, under: !!under, night: SUN.night,
    camH: camera.position.y,
    shoreDist: F.island ? Math.max(0, Math.hypot(camera.position.x, camera.position.z) - 260) : 1e5
  });

  gpuPassBegin('atmosphere');
  /* ---- volumetric cloud buffers (before zenith + scene: both read them) ----
     Runs every frame so the camera can orbit through the deck; uses the
     TAA-jittered camera for reprojection consistency. */
  renderClouds(simTime);

  /* ---- 1×1 zenith ambient cache (shared by the water shader) ---- */
  renderZenith();
  oceanU.uZenith.value = zenithRT.texture;

  /* ---- IBL probe cubes for the island / boat / buoys (after the cloud
     buffers, before the scene pass that consumes them) ---- */
  /* a lightning flash lasts ~120 ms: force the 1-in-3 IBL refresh while it
     is lit so the hull/island ambient does not lag the sky by 2 frames */
  if (F.island || F.boat || F.buoys) renderIBL(WX.flash > 0.05);
  gpuPassEnd();

  gpuPassBegin('opaque-scene');
  /* ---- scene pass (sky + optional island / buoys) ---- */
  skyMesh.position.copy(camera.position);
  skyMesh.updateMatrixWorld(true);
  renderer.setRenderTarget(T.sceneRT);
  renderer.clear(true, true, false);
  renderer.render(sceneA, camera);
  gpuPassEnd();

  gpuPassBegin('water');
  /* ---- water pass: blit colour+depth, then draw the surface ---- */
  renderer.setRenderTarget(T.mainRT);
  renderer.clear(true, true, false);
  blitPass.u.uColor.value = T.sceneRT.texture;
  blitPass.u.uDepth.value = T.sceneRT.depthTexture;
  blitPass.to(T.mainRT);
  oceanU.uSceneColor.value = T.sceneRT.texture;
  oceanU.uSceneDepth.value = T.sceneRT.depthTexture;
  oceanU.uNear.value = camera.near; oceanU.uFar.value = camera.far;
  renderer.setRenderTarget(T.mainRT);
  renderer.render(sceneO, camera);
  gpuPassEnd();

  gpuPassBegin('post');
  /* ---- post chain ---- */
  /* rainRT follows the weather, not the camera: going under water must not
     free it (and force a realloc on surfacing) */
  syncOptionalTargets(F.ripples && WX.rain > 0.05);
  const sceneTex = taaResolve();       // TAA history (or mainRT when off)
  /* precipitation layer AFTER temporal AA (app/rain.js header explains
     why): its own premultiplied target, main depth for occlusion */
  const rainOn = rainMesh.visible && !!T.rainRT;
  if (rainOn){
    renderer.setRenderTarget(T.rainRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.render(rainScene, camera);
    renderer.setClearColor(0x000000, 1);   // restore the global clear (gfx.js)
  }
  finalPass.u.uRain.value = rainOn ? T.rainRT.texture : null;
  finalPass.u.uRainOn.value = rainOn ? 1.0 : 0.0;
  renderRays(under, sceneTex);
  const fogOn = renderFog(under, simTime);
  /* log-average metering of what will be composited (scene ⊕ fog); async
     readback, the gain lands one frame later through syncUniforms */
  const adaptTex = measureExposure(sceneTex, T.RW, T.RH, dt, T.fogRT.texture, fogOn);
  finalPass.u.uAdapt.value = adaptTex;
  finalPass.u.uAEOn.value = adaptTex ? 1.0 : 0.0;
  const nBloom = renderBloom(sceneTex);

  finalPass.u.uScene.value = sceneTex;
  finalPass.u.uBloom.value = nBloom > 0 ? T.bloomRT[0].texture : null;
  finalPass.u.uBloomStr.value = nBloom > 0 ? P.bloom : 0.0;
  finalPass.u.uDepth.value = T.mainRT.depthTexture;
  finalPass.u.uRays.value  = T.raysRTA.texture;
  finalPass.u.uFog.value   = T.fogRT.texture;
  finalPass.u.uTexel.value.set(1 / T.RW, 1 / T.RH);
  finalPass.u.uNear.value = camera.near; finalPass.u.uFar.value = camera.far;
  finalPass.u.uProjInv.value.copy(camera.projectionMatrixInverse);
  finalPass.u.uViewInv.value.copy(camera.matrixWorld);
  finalPass.to(null);
  gpuPassEnd();

  reproFrameComplete({ sceneTexture:sceneTex, finalPass, renderNormalFoam });
  gpuFrameEnd();
  grabIfPending();

  hudTick(rawDt, {
    casc: oceanU.uCasc.value, rw: T.RW, rh: T.RH,
    paused: ctl.paused, under, waterY, wx: WX
  }, fps => {
    refreshLive();           // weather readout, only while the panel is open
    /* The governor nudges Q.scale every 0.4 s while it settles, and every
       nudge disposes and recreates every render target synchronously. Rate-
       limit the reallocation to one per second so the scale converges without
       a visible hitch on each step; persist the settled scale. */
    const t = performance.now();
    if (t - lastAutoAlloc > 1000 && autoQualityTick(fps)){
      lastAutoAlloc = t;
      allocTargets(); refreshUI(); scheduleSave();
    }
  });

  if (!ready){ ready = true; bootDone(); }
  } catch (e){ loopErr(e); }
}

step('compiling shaders…', 0.75);
/* Pre-link every scene-graph program while the overlay is still up so the
   first frame does not stall on compilation.  compileAsync() polls
   KHR_parallel_shader_compile where available and degrades to a plain
   compile() otherwise.  Fullscreen makePass programs (clouds/ibl/post) and
   the quad passes are not in either scene — they still compile on the
   first frame, which is why bootDone() fires only after a complete frame. */
try {
  await renderer.compileAsync(sceneA, camera);
  await renderer.compileAsync(sceneO, camera);
} catch (e) {
  /* never block boot on a precompile failure — the frame loop compiles
     whatever is left and reports it through loopErr/onShaderError */
  console.warn('compileAsync:', e);
}
step('first frame…', 0.96);
requestAnimationFrame(loop);

/* Surface EVERY uncaught error (not just pre-first-frame) in the #sherr HUD
   strip, so a black canvas with a live UI is never a silent mystery. */
addEventListener('error', e => {
  shaderWatch.reportJS(e.message || (e.error && e.error.message) || String(e));
  if (!ready){
    const errBox = document.getElementById('err');
    if (errBox){
      errBox.textContent = 'Startup failed: ' + (e.message || e);
      errBox.style.display = 'flex';
    }
  }
});
addEventListener('unhandledrejection', e => {
  shaderWatch.reportJS('unhandled promise: ' + ((e.reason && e.reason.message) || e.reason));
});
