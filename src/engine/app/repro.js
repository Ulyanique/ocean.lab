/* ══════════════════════════════════════════════════════════════════════
   DETERMINISTIC REFERENCE MODE — ?repro=1&scene=...&frame=48

   Applies a fixed scene/camera/clock/RNG before persisted settings load,
   records a stable frame into dedicated render targets, and exposes a tiny
   browser API for pxprobe/imgdiff. Nothing is allocated in interactive mode.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { WX } from './weather.js';
import { rainU, rainMesh } from './rain.js';
import { P, F, Q, C, B, ASTRO, QS, REPRO_MODE } from '../config.js';
import { camera, ctl, renderer, makePass, SIM_RT_TYPE } from '../gfx.js';
import { T } from './targets.js';
import { GL_HEAD } from '../shaders/head.js';
import { GL_SKY } from '../shaders/chunks.js';
import { GL_DEPTH } from '../shaders/depth.js';
import { cloudTexture, cloudEnvironmentTexture } from '../clouds.js';
import { setRandomSeed } from './random.js';
import { setGpuPassProfiling, gpuPassProfile } from './gpuTimer.js';
import {
  REPRO_SCENES, DEFAULT_REPRO_SCENE, DEFAULT_REPRO_FRAME, REPRO_FIXED_DT
} from './reproScenes.js';
import { updateSun, SUN, SKY_U } from '../sky.js';
import { setBackend } from './backends.js';
import { shoreTarget } from '../ocean/shore.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const requestedScene = QS.get('scene') || DEFAULT_REPRO_SCENE;
const sceneId = REPRO_SCENES[requestedScene] ? requestedScene : DEFAULT_REPRO_SCENE;
const scene = REPRO_SCENES[sceneId];
const captureFrame = clamp(parseInt(QS.get('frame') || DEFAULT_REPRO_FRAME, 10) || DEFAULT_REPRO_FRAME, 12, 960);
const seed = (parseInt(QS.get('seed') || '1337', 10) >>> 0) || 1337;

let initialized = false;
let frame = 0;
let captured = false;
let captureError = '';
let cpuFrames = [];
let drawFrames = [];
let frameStart = 0;
let snapshotTargets = null;
const snapshotBuffers = new Map();

const copyPass = REPRO_MODE ? makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uTex;
layout(location=0) out vec4 oC;
void main(){ oC = texture(uTex, vUv); }
`, { uTex:{ value:null } }) : null;

/* Sky-only comparison pass. At capture time it renders the current view once
   from the screen cloud buffer and once from the direction-indexed cube.
   This gives fixed scenes a direct registration metric without scene/water
   geometry, tonemapping or exposure confounding it. */
const skyComparePass = REPRO_MODE ? makePass(`${GL_HEAD}${GL_SKY}
in vec2 vUv;
uniform mat4 uCompareInvProj, uCompareInvView;
uniform float uCompareEnvironment;
layout(location=0) out vec4 oC;
void main(){
  vec4 v = uCompareInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  v /= v.w;
  vec3 dir = normalize((uCompareInvView*vec4(v.xyz, 0.0)).xyz);
  if (uCompareEnvironment > 0.5 && uSkyEnvReady > 0.5){
    oC = vec4(textureLod(uSkyEnv, dir, 0.0).rgb, 1.0);
  } else {
    vec4 cb = texture(uClouds, vUv);
    vec3 base = nightSky(skyAmbientC(dir, 0.0), dir);
    oC = vec4(cb.rgb + base*cb.a, 1.0);
  }
}
`, {
  ...SKY_U,
  uCompareInvProj:{ value:new THREE.Matrix4() },
  uCompareInvView:{ value:new THREE.Matrix4() },
  uCompareEnvironment:{ value:0 }
}) : null;

const depthPass = REPRO_MODE ? makePass(`${GL_HEAD}${GL_DEPTH}
in vec2 vUv;
uniform sampler2D uDepth;
layout(location=0) out vec4 oC;
void main(){
  float raw = texture(uDepth, vUv).r;
  float metres = linearZ(raw);
  oC = vec4(metres, raw, log2(1.0 + metres)/log2(1.0 + uFar), 1.0);
}
`, {
  uDepth:{ value:null }, uNear:{ value:camera.near }, uFar:{ value:camera.far }
}) : null;

/* World-space water height: reconstruct the surface point from the depth
   buffer and output its Y (the mesh base sits at y=0, so Y is the spectral
   elevation including the H2 nonlinearity).  Channel 3 flags water pixels
   (0 = sky / far plane).  Feeds waveAsymmetry() — the Stokes crest/trough
   skewness measurement for the G12 validation. */
const heightPass = REPRO_MODE ? makePass(`${GL_HEAD}${GL_DEPTH}
in vec2 vUv;
uniform sampler2D uDepth;
uniform mat4 uInvProj, uInvView;
layout(location=0) out vec4 oC;
void main(){
  float raw = texture(uDepth, vUv).r;
  /* exact world position from the NDC depth (no far-plane/direction
     approximation — off-axis pixels stay on the water surface) */
  vec4 v = uInvProj*vec4(vUv*2.0 - 1.0, raw*2.0 - 1.0, 1.0);
  v /= v.w;
  vec3 wpos = (uInvView*vec4(v.xyz, 1.0)).xyz;
  oC = vec4(wpos.y, -v.z, 0.0, (raw > 0.0 && raw < 0.9995) ? 1.0 : 0.0);
}
`, {
  uDepth:{ value:null }, uInvProj:{ value:new THREE.Matrix4() },
  uInvView:{ value:new THREE.Matrix4() },
  uNear:{ value:camera.near }, uFar:{ value:camera.far }
}) : null;

function floatRT(w, h){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: SIM_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
function byteRT(w, h){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
function disposeTargets(){
  if (!snapshotTargets) return;
  Object.values(snapshotTargets).forEach(rt => rt.dispose());
  snapshotTargets = null;
  snapshotBuffers.clear();
}
function ensureTargets(){
  if (snapshotTargets && snapshotTargets.ldr.width === T.RW && snapshotTargets.ldr.height === T.RH) return;
  disposeTargets();
  snapshotTargets = {
    ldr: byteRT(T.RW, T.RH),
    hdr: floatRT(T.RW, T.RH),
    depth: floatRT(T.RW, T.RH),
    height: floatRT(T.RW, T.RH),
    normalFoam: floatRT(T.RW, T.RH),
    cloud: floatRT(T.RW, T.RH),
    fog: floatRT(T.RW, T.RH),
    skyScreen: floatRT(T.RW, T.RH),
    skyEnvironment: floatRT(T.RW, T.RH)
  };
}

function lookTarget(spec){
  if (Array.isArray(spec)) return new THREE.Vector3(...spec);
  updateSun();
  /* 'moon' and 'moon-horizon' aim at the MOON; everything else at the true
     sun.  (01a068a2 955e4d0 added 'moon-horizon' but left this test on
     === 'moon', so its night camera looked at the set sun's azimuth — the
     moon 180° behind it — and the road was never in frame.  Found here by
     the night captures: the sky peak at the frame centre was 0.007 while
     the disc rendered at 0.084 far off-axis.) */
  const d = spec.startsWith('moon') ? SUN.moonDir : SUN.trueDir;
  if (spec === 'sun-horizon' || spec === 'moon-horizon'){
    /* Keep the horizon (and the glitter path on the water) inside the
       frame: aiming straight at the disc points the camera above the
       water, leaving the ocean out of the frustum entirely — which made
       every earlier "night water" metric measure the sky (validPixels 0).
       Found by 01a068a6 (5ab6bca), adopted via 01a068a2 955e4d0. */
    const h = new THREE.Vector3(d.x, Math.max(d.y, 0.035), d.z).normalize();
    return camera.position.clone().addScaledVector(h, 2000);
  }
  return camera.position.clone().addScaledVector(d, 2000);
}

export function initRepro(){
  if (!REPRO_MODE || initialized) return REPRO_MODE;
  initialized = true;

  /* Stable high-quality baseline. Individual reference scenes only override
     weather/content, never the rendering implementation. */
  Object.assign(Q, {
    scale: clamp(parseFloat(QS.get('refScale') || '1') || 1, 0.5, 2),
    auto: false, simRate: 0, fftInterleave: false, gerstner: false,
    cascades: 3, ssrSteps: 40, cloudSteps: 48, fogSteps: 48, bloomLevels: 5,
    meshRings: 480, meshSegs: 720
  });
  Object.assign(F, {
    waves: true, ripples: true, foam: true, swell2: true,
    island: true, buoys: false, boat: false, birds: false, audio: false,
    ssr: true, sss: true, refraction: true, glitter: true, caustics: true,
    godRays: true, bloom: true, vignette: false, probe: true, sky: true,
    starsCat: true, starsProc: false, taa: true, spray: true
  }, scene.F || {});
  Object.assign(P, {
    timeScale: 1, rain: 0, eyeAdapt: true, wetLens: 0,
    starsProcGain: 0
  }, scene.P || {});
  /* A/B the low-fog bank independently of a scene's P: ?fog=0 isolates the
     atmospheric pass, ?fog=1.2 stress-tests it. Same shape as ?fov/tonemap. */
  const fogQ = QS.get('fog');
  if (fogQ !== null) P.fog = clamp(parseFloat(fogQ) || 0, 0, 4);
  /* A/B the foam production (Monahan calibration): ?foamThresh=?foamStrength=? */
  const ftQ = QS.get('foamThresh');
  if (ftQ !== null) P.foamThreshold = clamp(parseFloat(ftQ) || 0, -0.5, 1.5);
  const fsQ = QS.get('foamStrength');
  if (fsQ !== null) P.foamStrength = clamp(parseFloat(fsQ) || 0, 0, 8);
  /* ?wind= dials U10 on an open-ocean scene so the foam coverage can be
     swept against the Monahan law without a bespoke scene per wind. */
  /* ?rain=mm/h and ?airTemp=°C A/B the precipitation stack on any scene
     (streaks, rings, uPrecipExt, sun dimming, snow phase) */
  const rainQ = QS.get('rain');
  if (rainQ !== null) P.rain = clamp(parseFloat(rainQ) || 0, 0, 300);
  const tQ = QS.get('airTemp');
  if (tQ !== null) P.airTemp = clamp(parseFloat(tQ) || 0, -30, 45);
  const windQ = QS.get('wind');
  if (windQ !== null) P.windSpeed = clamp(parseFloat(windQ) || 0, 3, 30);
  /* A/B the second-order (Stokes H2) nonlinearity: ?h2=0 linear ocean,
     ?h2=1 shipped, ?h2=2 stress-test. */
  const h2Q = QS.get('h2');
  if (h2Q !== null) P.h2Strength = clamp(parseFloat(h2Q) || 0, 0, 3);
  /* ?chop= isolates the H2 metric from the choppiness remap (x+D(x)) */
  const chopQ = QS.get('chop');
  if (chopQ !== null) P.choppiness = clamp(parseFloat(chopQ) || 0, 0, 3);
  /* A/B the chromatic refraction (G2): ?disp=0 monochromatic, ?disp=0.3
     default rim, ?disp=1.0 stress-test. */
  const dispQ = QS.get('disp');
  if (dispQ !== null) P.dispersion = clamp(parseFloat(dispQ) || 0, 0, 2);
  /* A/B the spectral sky aureole (G6): ?spectral=0 achromatic aerosol lobe,
     ?spectral=1 full red-core/blue-rim separation. */
  const specQ = QS.get('spectral');
  if (specQ !== null) P.spectralSky = clamp(parseFloat(specQ) || 0, 0, 1);
  /* A/B the persistent shoreline (G13): ?shore=0 disables the swash trail,
     ?shore=1 shipped, ?shore=2 stress-test. */
  const shoreQ = QS.get('shore');
  if (shoreQ !== null) P.shoreFoam = clamp(parseFloat(shoreQ) || 0, 0, 3);
  Object.assign(B, { water:'fft', clouds:'raymarch', tonemap:'neutral', fog:'raymarch', sky:'twoscatter' });
  if (QS.get('fogBackend')) setBackend('fog', QS.get('fogBackend'));
  if (QS.get('skyBackend')) setBackend('sky', QS.get('skyBackend'));
  /* A/B the tone mapper deterministically: ?tonemap=agx rebuilds the final
     composite shader the same way the UI switch does. setBackend assigns
     B.tonemap itself (its no-op guard compares B[comp] === id), so do not
     pre-assign B.tonemap here. */
  if (QS.get('tonemap')) setBackend('tonemap', QS.get('tonemap'));
  Object.assign(ASTRO, {
    enabled: false, dateISO: '2026-08-30', timeH: 12, speed: 0,
    lat: 35.23, lon: -80.84
  });
  Object.assign(C, { mode:'fly', fov:clamp(parseFloat(QS.get('fov') || '') || scene.camera.fov, 4, 100), inertia:0, collide:false });
  setRandomSeed(seed);

  camera.fov = C.fov;
  camera.position.set(...scene.camera.pos);
  camera.lookAt(lookTarget(scene.camera.look));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  const eu = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
  ctl.yaw = ctl.sYaw = eu.y;
  ctl.pitch = ctl.sPitch = eu.x;
  ctl.vel.set(0, 0, 0);
  ctl.keys = Object.create(null);
  ctl.paused = false;

  renderer.info.autoReset = false;
  setGpuPassProfiling(true);
  document.body.classList.add('ui-hidden', 'repro-mode');
  installApi();
  return true;
}

export function reproFixedDt(realDt){ return REPRO_MODE ? REPRO_FIXED_DT : realDt; }
export function reproStartTime(){
  return REPRO_MODE ? Math.max(0, scene.time - captureFrame*REPRO_FIXED_DT) : 0;
}
export function reproFrameBegin(){
  if (!REPRO_MODE) return;
  renderer.info.reset();
  frameStart = performance.now();
}

function renderCopy(texture, target){
  copyPass.u.uTex.value = texture;
  copyPass.to(target);
}
function readTarget(name, target){
  const byte = name === 'ldr';
  const data = byte
    ? new Uint8Array(target.width*target.height*4)
    : new Float32Array(target.width*target.height*4);
  renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
  snapshotBuffers.set(name, { data, width:target.width, height:target.height, format:byte ? 'rgba8' : 'rgba32f' });
}

function takeSnapshot({ sceneTexture, finalPass, renderNormalFoam }){
  ensureTargets();
  const prev = renderer.getRenderTarget();
  renderCopy(sceneTexture, snapshotTargets.hdr);
  depthPass.u.uDepth.value = T.mainRT.depthTexture;
  depthPass.u.uNear.value = camera.near;
  depthPass.u.uFar.value = camera.far;
  depthPass.to(snapshotTargets.depth);
  heightPass.u.uDepth.value = T.mainRT.depthTexture;
  heightPass.u.uInvProj.value.copy(camera.projectionMatrix).invert();
  heightPass.u.uInvView.value.copy(camera.matrixWorld);
  heightPass.u.uNear.value = camera.near;
  heightPass.u.uFar.value = camera.far;
  heightPass.to(snapshotTargets.height);
  if (renderNormalFoam) renderNormalFoam(snapshotTargets.normalFoam);
  else {
    renderer.setRenderTarget(snapshotTargets.normalFoam);
    renderer.clear(true, false, false);
  }
  const clouds = cloudTexture();
  if (clouds) renderCopy(clouds, snapshotTargets.cloud);
  else {
    renderer.setRenderTarget(snapshotTargets.cloud);
    renderer.clear(true, false, false);
  }
  /* volumetric fog pass (in-scatter RGB + transmittance A), same reasoning
     as the cloud buffer: A/B the atmospheric bank independently */
  renderCopy(T.fogRT.texture, snapshotTargets.fog);
  const environment = cloudEnvironmentTexture();
  if (clouds && environment && SKY_U.uSkyEnvReady.value > 0.5){
    skyComparePass.u.uCompareInvProj.value.copy(camera.projectionMatrix).invert();
    skyComparePass.u.uCompareInvView.value.copy(camera.matrixWorld);
    skyComparePass.u.uCompareEnvironment.value = 0;
    skyComparePass.to(snapshotTargets.skyScreen);
    skyComparePass.u.uCompareEnvironment.value = 1;
    skyComparePass.to(snapshotTargets.skyEnvironment);
  } else {
    for (const target of [snapshotTargets.skyScreen, snapshotTargets.skyEnvironment]){
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
    }
  }
  finalPass.to(snapshotTargets.ldr);
  renderer.setRenderTarget(prev);

  /* A reference capture is explicitly allowed one synchronization point.
     Interactive frames never read back or call finish(). */
  const gl = renderer.getContext();
  gl.finish();
  /* The asynchronous 1×1 water-height probe uses a PIXEL_PACK_BUFFER. WebGL
     forbids a synchronous client-memory readPixels while that PBO is bound. */
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  for (const [name, target] of Object.entries(snapshotTargets)) readTarget(name, target);
  /* the shore swash-memory grid (G13) — read at its native resolution */
  const st = shoreTarget();
  const sw = st.width, shh = st.height;
  const sdata = new Float32Array(sw*shh*4);
  renderer.readRenderTargetPixels(st, 0, 0, sw, shh, sdata);
  snapshotBuffers.set('shore', { data:sdata, width:sw, height:shh, format:'rgba32f' });
}

export function reproFrameComplete(context){
  if (!REPRO_MODE) return;
  const cpuMs = performance.now() - frameStart;
  cpuFrames.push(cpuMs);
  if (cpuFrames.length > captureFrame) cpuFrames.shift();
  const r = renderer.info.render;
  drawFrames.push({ calls:r.calls, triangles:r.triangles, points:r.points, lines:r.lines });
  if (drawFrames.length > captureFrame) drawFrames.shift();
  frame++;
  if (!captured && frame >= captureFrame){
    try {
      takeSnapshot(context);
      captured = true;
    } catch (e){
      captureError = e?.stack || e?.message || String(e);
      console.error('[repro] capture failed:', e);
    }
    setGpuPassProfiling(false);
  }
}

const percentile = (values, p) => {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor((a.length - 1)*p))];
};
const finite = x => Number.isFinite(x) ? x : 0;
function summarize(name){
  const snap = snapshotBuffers.get(name);
  if (!snap) throw new Error('Reference frame is not ready');
  const { data, width, height, format } = snap;
  const scale = format === 'rgba8' ? 1/255 : 1;
  const channels = [[], [], [], []];
  const luminance = [];
  let clipped = 0;
  for (let i = 0; i < data.length; i += 4){
    const r = finite(data[i]*scale), g = finite(data[i + 1]*scale), b = finite(data[i + 2]*scale), a = finite(data[i + 3]*scale);
    channels[0].push(r); channels[1].push(g); channels[2].push(b); channels[3].push(a);
    const y = r*0.2126 + g*0.7152 + b*0.0722;
    luminance.push(y);
    if (format === 'rgba8' && (r >= 0.999 || g >= 0.999 || b >= 0.999)) clipped++;
  }
  const channelStats = channels.map(a => {
    let min = Infinity, max = -Infinity, sum = 0;
    for (const x of a){ min = Math.min(min, x); max = Math.max(max, x); sum += x; }
    return { min, max, mean:sum/a.length,
      p50:percentile(a, 0.50), p95:percentile(a, 0.95), p99:percentile(a, 0.99) };
  });
  const regions = [];
  for (let ry = 0; ry < 3; ry++) for (let rx = 0; rx < 3; rx++){
    let sum = 0, n = 0;
    const x0 = Math.floor(rx*width/3), x1 = Math.floor((rx + 1)*width/3);
    const y0 = Math.floor(ry*height/3), y1 = Math.floor((ry + 1)*height/3);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++){
      sum += luminance[y*width + x]; n++;
    }
    regions.push({ x:rx, y:2 - ry, meanLuminance:sum/Math.max(1, n) });
  }
  let lumSum = 0, lumMax = 0;
  const histMinEV = -12, histMaxEV = 8, hist = new Array(64).fill(0);
  for (const x of luminance){
    lumSum += x; lumMax = Math.max(lumMax, x);
    const ev = clamp(Math.log2(Math.max(x, Math.pow(2, histMinEV))), histMinEV, histMaxEV);
    const bin = Math.min(63, Math.floor((ev - histMinEV)/(histMaxEV - histMinEV)*64));
    hist[bin]++;
  }
  const result = {
    kind:name, width, height, format, channels:channelStats,
    luminance:{
      mean:lumSum/luminance.length,
      p50:percentile(luminance, 0.50), p95:percentile(luminance, 0.95),
      p99:percentile(luminance, 0.99), max:lumMax
    },
    clippedFraction:clipped/luminance.length,
    logLuminanceHistogram:{ minEV:histMinEV, maxEV:histMaxEV, bins:hist },
    regions
  };
  if (name === 'normalFoam'){
    let foam05 = 0, foam25 = 0, foamSum = 0, lenErr = 0, n = 0;
    for (let i = 0; i < data.length; i += 4){
      const nx=data[i]*2-1, ny=data[i+1]*2-1, nz=data[i+2]*2-1, f=data[i+3];
      if (nx === -1 && ny === -1 && nz === -1) continue;
      foam05 += f > 0.05 ? 1 : 0; foam25 += f > 0.25 ? 1 : 0;
      foamSum += f; lenErr += Math.abs(Math.hypot(nx, ny, nz) - 1); n++;
    }
    /* Monahan whitecap fraction W is the *mean* foam field value (the paper
       calibrates λT so mean(O) matches W = 3.84e-6·U10^3.41), not a binary
       threshold count — coverage05/25 stay as secondary diagnostics. */
    result.normalFoam = {
      validPixels:n,
      meanFoam:foamSum/Math.max(1,n),
      foamCoverage05:foam05/Math.max(1,n), foamCoverage25:foam25/Math.max(1,n),
      meanNormalLengthError:lenErr/Math.max(1,n)
    };
  }
  if (name === 'cloud'){
    const t = channels[3];
    result.cloud = {
      meanTransmittance:t.reduce((s,x)=>s+x,0)/t.length,
      opaqueCoverage:t.filter(x => x < 0.10).length/t.length,
      cloudyCoverage:t.filter(x => x < 0.95).length/t.length
    };
  }
  if (name === 'depth'){
    const d = channels[0].filter(x => x > camera.near && x < camera.far*0.99);
    result.depthMetres = {
      validPixels:d.length, p05:percentile(d,0.05), p50:percentile(d,0.50),
      p95:percentile(d,0.95), max:d.reduce((m,x)=>Math.max(m,x),0)
    };
  }
  return result;
}

function bytesToBase64(view){
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  return btoa(out);
}
function capture(name){
  const snap = snapshotBuffers.get(name);
  if (!snap) throw new Error('Reference frame is not ready');
  return {
    kind:name, width:snap.width, height:snap.height, format:snap.format,
    orientation:'bottom-left', data:bytesToBase64(snap.data)
  };
}
function cpuProfile(){
  const draws = drawFrames.length ? drawFrames[drawFrames.length - 1] : {};
  return {
    samples:cpuFrames.length,
    meanMs:cpuFrames.length ? cpuFrames.reduce((a,b)=>a+b,0)/cpuFrames.length : 0,
    medianMs:percentile(cpuFrames,0.5), p95Ms:percentile(cpuFrames,0.95),
    draws
  };
}
function status(){
  return {
    /* A lost GPU context can never produce the capture — report it as a
       normal error so the harness fails fast with the real reason instead
       of waiting out its timeout. */
    enabled:REPRO_MODE, ready:captured,
    error:captureError || (typeof window !== 'undefined' && window.__OCEAN_CONTEXT_LOST__) || '',
    scene:sceneId, label:scene.label, frame, captureFrame, seed,
    fixedDt:REPRO_FIXED_DT, simulationTime:scene.time,
    width:T.RW, height:T.RH,
    cpu:cpuProfile(), gpu:gpuPassProfile(),
    buffers:[...snapshotBuffers.keys()]
  };
}
function pixel(name, x, y){
  const snap = snapshotBuffers.get(name);
  if (!snap) throw new Error('Reference frame is not ready');
  x = clamp(Math.floor(x), 0, snap.width - 1);
  y = clamp(Math.floor(y), 0, snap.height - 1);
  const glY = snap.height - 1 - y;
  const i = (glY*snap.width + x)*4;
  const s = snap.format === 'rgba8' ? 1/255 : 1;
  return Array.from(snap.data.subarray(i, i + 4), v => finite(v*s));
}
function skyDirectionAgreement(){
  const screen = snapshotBuffers.get('skyScreen');
  const environment = snapshotBuffers.get('skyEnvironment');
  if (!screen || !environment) throw new Error('Sky comparison buffers are not ready');
  const { width:w, height:h } = screen;
  if (environment.width !== w || environment.height !== h)
    throw new Error('Sky comparison buffer sizes do not match');

  const n = w*h, la = new Float32Array(n), lb = new Float32Array(n);
  let rgbErr = 0, logErr = 0, meanY = 0;
  for (let i = 0; i < n; i++){
    const j = i*4;
    const ar=finite(screen.data[j]), ag=finite(screen.data[j+1]), ab=finite(screen.data[j+2]);
    const br=finite(environment.data[j]), bg=finite(environment.data[j+1]), bb=finite(environment.data[j+2]);
    const ya=ar*0.2126 + ag*0.7152 + ab*0.0722;
    const yb=br*0.2126 + bg*0.7152 + bb*0.0722;
    la[i]=Math.log2(1 + Math.max(0, ya)); lb[i]=Math.log2(1 + Math.max(0, yb));
    const dr=ar-br, dg=ag-bg, db=ab-bb;
    rgbErr += (dr*dr + dg*dg + db*db)/3;
    const dl=la[i]-lb[i]; logErr += dl*dl; meanY += ya;
  }
  /* A Laplacian rejects the smooth atmospheric gradient and compares cloud
     structure. Search a small offset window: correctly registered capture
     should select (0,0), while a projection/orientation bug is quantified in
     pixels and degrees rather than hidden in a whole-image RMSE. */
  const da = new Float32Array(n), db = new Float32Array(n);
  /* Compare at roughly one cube-texel scale, not single screen pixels: the
     128² environment intentionally filters sub-texel volume jitter. */
  const detailScale=Math.max(2,Math.round(w/180));
  for (let y=detailScale; y<h-detailScale; y++)
    for (let x=detailScale; x<w-detailScale; x++){
      const i=y*w+x, s=detailScale;
      da[i]=4*la[i]-la[i-s]-la[i+s]-la[i-s*w]-la[i+s*w];
      db[i]=4*lb[i]-lb[i-s]-lb[i+s]-lb[i-s*w]-lb[i+s*w];
    }
  const corr = (dx,dy) => {
    let sa=0,sb=0,saa=0,sbb=0,sab=0,count=0;
    const m=detailScale+7;
    for (let y=m; y<h-m; y+=2) for (let x=m; x<w-m; x+=2){
      const a=da[y*w+x], b=db[(y+dy)*w+x+dx];
      sa+=a; sb+=b; saa+=a*a; sbb+=b*b; sab+=a*b; count++;
    }
    const cov=sab-sa*sb/count;
    return cov/Math.sqrt(Math.max(1e-20,(saa-sa*sa/count)*(sbb-sb*sb/count)));
  };
  let best={ dx:0, dy:0, correlation:-Infinity };
  for (let dy=-6; dy<=6; dy++) for (let dx=-6; dx<=6; dx++){
    const correlation=corr(dx,dy);
    if (correlation > best.correlation) best={ dx,dy,correlation };
  }
  const vfov=camera.fov*Math.PI/180;
  const hfov=2*Math.atan(Math.tan(vfov/2)*(w/h));
  const angularOffsetDeg=Math.hypot(best.dx*hfov/w,best.dy*vfov/h)*180/Math.PI;
  return {
    source:'screen shared march vs camera-projected shared environment',
    width:w, height:h,
    rgbRmse:Math.sqrt(rgbErr/n),
    relativeRgbRmse:Math.sqrt(rgbErr/n)/Math.max(1e-6,meanY/n),
    logLuminanceRmse:Math.sqrt(logErr/n),
    detailScalePixels:detailScale,
    detailCorrelationAtZero:corr(0,0),
    bestOffsetPixels:{ x:best.dx, y:best.dy },
    bestDetailCorrelation:best.correlation,
    angularOffsetDeg,
    environmentTexelOffset:angularOffsetDeg/(90/128)
  };
}
/* ── wave nonlinearity metric (G12 validation) ─────────────────────────
   The Stokes 2nd-order (H2) correction η2 = (k/2)·|η1|² sharpens crests and
   flattens troughs.  Its signatures on the *height* field are:
     • elevation skewness > 0  (a linear Gaussian sea is symmetric, skew 0),
     • crest/trough amplitude ratio > 1 (p99.9 crest deeper than the p0.1
       trough, because η2 raises the crest by +(k/2)a² and fills the trough).
   NOTE: H2 does NOT change the upwind/downwind *slope* ratio — cos2θ's slope
   vanishes exactly at the linear slope's inflection points, so the steepest
   faces stay symmetric.  The upwind/downwind slope asymmetry is produced by
   the horizontal displacement (choppiness, x → x + D(x)), which leans the
   crests forward.  `crestTroughSlopeRatio` below therefore measures
   choppiness, not H2; it is kept as a diagnostic but is not the G12 gate.
   Both single-frame readings are noise-dominated (a 768 m tile holds only
   ~(L/λ)² independent patches), so G12 is validated against the ensemble
   CPU mirror tools/h2-numeric.mjs, with pxprobe as a monotonicity smoke
   check across h2 = 0 / 1 / 2. */
function waveAsymmetry(){
  const h = snapshotBuffers.get('height');
  const nf = snapshotBuffers.get('normalFoam');
  if (!h || !nf) throw new Error('wave buffers are not ready');
  const { data } = h;
  const nd0 = nf.data;
  const ys = [];
  for (let i = 0; i < data.length; i += 4){
    if (data[i + 3] < 0.5) continue;          // sky / far plane
    /* the depth buffer also holds terrain and the seabed; only pixels the
       water pass actually shaded (encoded-normal buffer ≠ clear sentinel)
       belong to the elevation statistics — the underwater scene's mean
       elevation of −10 m was the sand, not the surface */
    if (nd0[i]*2 - 1 === -1 && nd0[i+1]*2 - 1 === -1 && nd0[i+2]*2 - 1 === -1) continue;
    ys.push(finite(data[i]));
  }
  const n = ys.length;
  let sum = 0, sum2 = 0, sum3 = 0;
  for (const y of ys){ sum += y; sum2 += y*y; sum3 += y*y*y; }
  const mean = n ? sum/n : 0;
  const variance = n ? Math.max(1e-12, sum2/n - mean*mean) : 1;
  const sd = Math.sqrt(variance);
  const skewness = n ? (sum3/n - 3*mean*variance - mean*mean*mean)/(sd*sd*sd) : 0;
  /* crest/trough amplitude ratio: H2 raises crests, fills troughs */
  const sorted = ys.slice().sort((a, b) => a - b);
  const crest = sorted[Math.min(n - 1, Math.floor((n - 1)*0.999))];
  const trough = sorted[Math.floor((n - 1)*0.001)];
  const crestTroughAmpRatio = (n && trough < 0) ? crest/(-trough) : 1;
  /* slope asymmetry along the wind direction, from the encoded normal */
  const ang = P.windDir*Math.PI/180, wx = Math.cos(ang), wz = Math.sin(ang);
  const nd = nf.data;
  let posSum = 0, posN = 0, negSum = 0, negN = 0;
  for (let i = 0; i < nd.length; i += 4){
    const nx = nd[i]*2 - 1, ny = nd[i+1]*2 - 1, nz = nd[i+2]*2 - 1;
    if (nx === -1 && ny === -1 && nz === -1) continue;
    if (Math.abs(ny) < 1e-4) continue;
    const sx = -nx/ny, sz = -nz/ny;           // world slope (−N.x/N.y, −N.z/N.y)
    const sw = sx*wx + sz*wz;                  // slope along the wind
    if (sw > 0){ posSum += sw; posN++; }
    else { negSum -= sw; negN++; }
  }
  const posMean = posN ? posSum/posN : 0, negMean = negN ? negSum/negN : 0;
  const lo = Math.min(posMean, negMean), hi = Math.max(posMean, negMean);
  const crestTroughSlopeRatio = lo > 1e-6 ? hi/lo : 1;
  return {
    source:'water height (depth reconstruction) + encoded surface normal',
    validPixels:n,
    meanElevation:mean, rmsElevation:sd,
    skewness,
    crestTroughAmpRatio,
    windDirectionDeg:P.windDir,
    upwindFaceSlope:posMean, downwindFaceSlope:negMean,
    crestTroughSlopeRatio
  };
}

/* ── spectral sky metric (G6 validation) ────────────────────────────────
   Sky R/B ratio as a function of angular distance from the sun, sampled from
   the pre-tonemap HDR buffer (sky pixels only, water masked by the height
   buffer's alpha).  The Ångström-wavelength-dependent aerosol lobe (uSpectral)
   makes the circumsolar aureole red at the core and blue at the rim, so
   `aureoleToFarSkyRB` > 1 is the signature: redder near the sun, bluer away.
   At noon the same physics holds but the aureole is tiny and the R/B spread
   is small; at sunset the long aerosol path amplifies it. */
function skySpectral(){
  const hdr = snapshotBuffers.get('hdr');
  const hgt = snapshotBuffers.get('height');
  if (!hdr || !hgt) throw new Error('hdr/height buffers are not ready');
  const { width:w, height:h } = hdr;
  const hd = hdr.data, ht = hgt.data;
  const ip = camera.projectionMatrix.clone().invert().elements;
  const m = camera.matrixWorld.elements;
  const sx = SUN.trueDir.x, sy = SUN.trueDir.y, sz = SUN.trueDir.z;
  /* bins: angular distance from the sun in degrees */
  const bins = [[0,3],[3,8],[8,20],[20,45],[45,100],[100,180]];
  const sum = bins.map(() => 0), cnt = bins.map(() => 0);
  for (let y = 0; y < h; y++){
    const u = (y + 0.5)/h, ndcY = u*2 - 1;
    for (let x = 0; x < w; x++){
      const i = (y*w + x)*4;
      if (ht[i + 3] >= 0.5) continue;          // water (mask = 1)
      const ndcX = ((x + 0.5)/w)*2 - 1;
      /* view-space far-plane point → world direction */
      const vx = ip[0]*ndcX + ip[4]*ndcY + ip[8] + ip[12];
      const vy = ip[1]*ndcX + ip[5]*ndcY + ip[9] + ip[13];
      const vz = ip[2]*ndcX + ip[6]*ndcY + ip[10] + ip[14];
      const vw = ip[3]*ndcX + ip[7]*ndcY + ip[11] + ip[15];
      const dx = vx/vw, dy = vy/vw, dz = vz/vw;
      const wx = m[0]*dx + m[4]*dy + m[8]*dz;
      const wy = m[1]*dx + m[5]*dy + m[9]*dz;
      const wz = m[2]*dx + m[6]*dy + m[10]*dz;
      const il = 1/Math.max(1e-6, Math.hypot(wx, wy, wz));
      const ct = Math.min(1, Math.max(-1, (wx*sx + wy*sy + wz*sz)*il));
      const deg = Math.acos(ct)*180/Math.PI;
      const r = finite(hd[i]), b = finite(hd[i + 2]);
      const rb = r/Math.max(b, 1e-6);
      for (let k = 0; k < bins.length; k++){
        if (deg >= bins[k][0] && deg < bins[k][1]){ sum[k] += rb; cnt[k]++; break; }
      }
    }
  }
  /* A bin with too few sky pixels (sun out of frame, water/terrain covering
     it) yields `null`, not 0: a zero ratio used to pass through the checks
     as a valid measurement in 8 of the 10 reference scenes. */
  const MIN_PX = 40;
  const avg = (ks) => { let s = 0, c = 0; for (const k of ks){ s += sum[k]; c += cnt[k]; } return c >= MIN_PX ? s/c : null; };
  const out = bins.map(([lo, hi], k) => ({ degLo:lo, degHi:hi, pixels:cnt[k],
    rOverB: avg([k]) }));
  const inner = avg([0, 1]);
  const far = avg([4, 5]);
  const core = avg([0]);                       // 0–3°
  const rim = avg([2, 3]);                     // 8–45°
  const ratio = (a, b) => (a !== null && b !== null && b > 1e-6) ? a/b : null;
  return {
    source:'sky R/B vs angular distance from the sun (pre-tonemap HDR)',
    bins:out,
    aureoleRB:inner,
    farSkyRB:far,
    /* classic sunset chromaticity: reddening toward the sun */
    aureoleToFarSkyRB: ratio(inner, far),
    /* the spectral aureole structure (G6): red core vs blue rim */
    coreRB:core, rimRB:rim,
    aureoleCoreRimRB: ratio(core, rim),
    measurable: core !== null && rim !== null,
    spectralSky:P.spectralSky,
    sunElevDeg:P.sunElev
  };
}

/* ── persistent shoreline metric (G13 validation) ───────────────────────
   The swash-memory buffer (ocean/shore.js) records where the receding wave
   just covered the beach: channel R (fast, foam trail) and G (slow, wet
   sand).  This samples the encoded normal+foam buffer — the normalFoam.alpha
   channel carries the full foam field (whitecaps + shore + trail) — and
   separates pixels by distance from the island so the shoreline trail is
   measurable against the open-water whitecap baseline. */
function shorePersistence(){
  const nf = snapshotBuffers.get('normalFoam');
  if (!nf) throw new Error('normalFoam buffer is not ready');
  const { width:w, height:h, data } = nf;
  /* island centre is the world origin in every island scene */
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  const ip = camera.projectionMatrix.clone().invert().elements;
  const m = camera.matrixWorld.elements;
  const hgt = snapshotBuffers.get('height');
  const hd = hgt ? hgt.data : null;
  let inner = 0, innerN = 0, mid = 0, midN = 0, far = 0, farN = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    const i = (y*w + x)*4;
    const nx = data[i]*2 - 1, ny = data[i+1]*2 - 1, nz = data[i+2]*2 - 1;
    if (nx === -1 && ny === -1 && nz === -1) continue;   // non-water
    /* reconstruct world xz from NDC (same unprojection as skySpectral) */
    const u = (x + 0.5)/w, v = (y + 0.5)/h;
    const ndcX = u*2 - 1, ndcY = v*2 - 1;
    const vx = ip[0]*ndcX + ip[4]*ndcY + ip[8] + ip[12];
    const vy = ip[1]*ndcX + ip[5]*ndcY + ip[9] + ip[13];
    const vz = ip[2]*ndcX + ip[6]*ndcY + ip[10] + ip[14];
    const vw = ip[3]*ndcX + ip[7]*ndcY + ip[11] + ip[15];
    const dx = vx/vw, dy = vy/vw, dz = vz/vw;
    const wx = m[0]*dx + m[4]*dy + m[8]*dz;
    const wy = m[1]*dx + m[5]*dy + m[9]*dz;
    const wz = m[2]*dx + m[6]*dy + m[10]*dz;
    const il = 1/Math.max(1e-6, Math.hypot(wx, wy, wz));
    /* world hit point along the ray: the true view distance from the height
       buffer when available (channel G = view-space z of the shaded water),
       else the y=0 plane intersection.  Distance is measured from the
       island (world origin) — the old code measured it from the camera, so
       the "shoreline" bin was simply "near the camera". */
    const dx0 = wx*il, dy0 = wy*il, dz0 = wz*il;
    let t;
    if (hd && hd[i + 3] >= 0.5){
      /* view-space z → ray length: divide by the ray's forward component */
      const fwdx = -m[8], fwdy = -m[9], fwdz = -m[10];   // camera forward (world)
      const cosF = Math.max(1e-4, dx0*fwdx + dy0*fwdy + dz0*fwdz);
      t = hd[i + 1]/cosF;
    } else {
      t = dy0 >= -1e-4 ? 1e6 : -cy/dy0;
    }
    const hitDist = Math.hypot(cx + dx0*t, cz + dz0*t);
    const foam = data[i + 3];
    if (hitDist < 260){ inner += foam; innerN++; }
    else if (hitDist < 700){ mid += foam; midN++; }
    else { far += foam; farN++; }
  }
  return {
    source:'encoded normal+foam alpha, binned by distance from the island',
    shorelineMeanFoam: innerN ? inner/innerN : 0,
    midWaterMeanFoam: midN ? mid/midN : 0,
    openWaterMeanFoam: farN ? far/farN : 0,
    shorelineToOpenWater: (farN && far > 1e-6 && innerN) ? (inner/innerN)/(far/farN) : null,
    validPixels: innerN + midN + farN,
    shoreFoam:P.shoreFoam, shoreDecay:P.shoreDecay
  };
}

/* ── shore swash-memory metric (G13) ────────────────────────────────────
   Reads the raw swash-memory grid (island-fixed, SHORE_N²).  Channel R is
   the fast foam-trail memory, channel G the slow wet-sand memory.  A
   nonzero mean near the island proves the field records the receding wave;
   the two channels decay at different rates (6 s vs 30 s), which is the
   persistence/drying behaviour G13 requires. */
function shoreMemory(){
  const snap = snapshotBuffers.get('shore');
  if (!snap) throw new Error('shore buffer is not ready');
  const { data } = snap;
  const n = data.length/4;
  let sumR = 0, sumG = 0, covR = 0, covG = 0, maxR = 0, maxG = 0;
  for (let i = 0; i < data.length; i += 4){
    const r = finite(data[i]), g = finite(data[i + 1]);
    sumR += r; sumG += g;
    maxR = Math.max(maxR, r); maxG = Math.max(maxG, g);
    if (r > 0.05) covR++;
    if (g > 0.05) covG++;
  }
  return {
    source:'shore swash-memory grid (R = foam trail ~6 s, G = wet sand ~30 s)',
    cells:n,
    meanFoamMemory:sumR/n, meanWetMemory:sumG/n,
    foamCoverage:covR/n, wetCoverage:covG/n,
    maxFoam:maxR, maxWet:maxG,
    shoreFoam:P.shoreFoam, shoreDecay:P.shoreDecay
  };
}

/* Water-vs-sky luminance ratio (HDR, split by the height-buffer mask).
   Physically the sea reflects only ~2-6% at most view angles over a dark,
   absorbing body, so open water sits WELL BELOW the sky it reflects;
   references land around 0.2-0.5. A ratio near or above 1 means something
   is injecting energy into the surface (an unbounded SSS lobe, fog
   in-scatter that ignores the sky radiance it should be capped by).

   Mask convention — the one thing to get right here: heightPass writes
   alpha = 1 for RENDERED GEOMETRY (water/terrain) and 0 for sky/far plane.
   Reading it the other way round inverts the ratio and turns a healthy
   0.34 into an alarming 3.7. */
function waterSkyRatio(){
  const hdr = snapshotBuffers.get('hdr');
  const hgt = snapshotBuffers.get('height');
  if (!hdr || !hgt) throw new Error('hdr/height buffers are not ready');
  const hd = hdr.data, ht = hgt.data;
  const water = [], sky = [];
  for (let i = 0; i < hd.length; i += 4){
    const Y = 0.2126*finite(hd[i]) + 0.7152*finite(hd[i+1]) + 0.0722*finite(hd[i+2]);
    if (!Number.isFinite(Y)) continue;
    (ht[i + 3] >= 0.5 ? water : sky).push(Y);
  }
  const pct = (a, q) => {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.max(0, Math.round(q*(s.length - 1))))];
  };
  const w50 = pct(water, 0.5), s50 = pct(sky, 0.5);
  return {
    source:'HDR luminance, split by the height-buffer mask (alpha=1 → geometry)',
    waterMedian:w50, waterP99:pct(water, 0.99),
    skyMedian:s50, skyP99:pct(sky, 0.99),
    /* 0 when either side is absent (e.g. the night view holds no water) */
    waterToSky:(water.length && sky.length && s50 > 1e-9) ? w50/s50 : 0,
    waterPixels:water.length, skyPixels:sky.length
  };
}

function installApi(){
  window.__OCEAN_REPRO__ = Object.freeze({
    status,
    listScenes:() => Object.entries(REPRO_SCENES).map(([id,s]) => ({id,label:s.label})),
    capture,
    metrics:summarize,
    skyDirectionAgreement,
    skySpectral,
    shorePersistence,
    shoreMemory,
    waveAsymmetry,
    waterSkyRatio,
    pixel,
    /* live weather state for the probes (WX is plain data; rain pool
       density/visibility tell whether the streak pass is even drawing) */
    weather:() => ({ ...WX, thunderQueue: WX.thunderQueue.length,
                     rainDensity: rainU.uDensity.value, rainVisible: rainMesh.visible })
  });
}

export function reproStatus(){ return status(); }
