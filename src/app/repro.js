/* ══════════════════════════════════════════════════════════════════════
   DETERMINISTIC REFERENCE MODE — ?repro=1&scene=...&frame=48

   Applies a fixed scene/camera/clock/RNG before persisted settings load,
   records a stable frame into dedicated render targets, and exposes a tiny
   browser API for pxprobe/imgdiff. Nothing is allocated in interactive mode.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { P, F, Q, C, B, ASTRO, QS, REPRO_MODE } from '../config.js';
import { camera, ctl, renderer, makePass } from '../gfx.js';
import { T } from './targets.js';
import { GL_HEAD } from '../shaders/head.js';
import { GL_DEPTH } from '../shaders/depth.js';
import { cloudTexture } from '../clouds.js';
import { setRandomSeed } from './random.js';
import { setGpuPassProfiling, gpuPassProfile } from './gpuTimer.js';
import {
  REPRO_SCENES, DEFAULT_REPRO_SCENE, DEFAULT_REPRO_FRAME, REPRO_FIXED_DT
} from './reproScenes.js';
import { updateSun, SUN } from '../sky.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const requestedScene = QS.get('scene') || DEFAULT_REPRO_SCENE;
const sceneId = REPRO_SCENES[requestedScene] ? requestedScene : DEFAULT_REPRO_SCENE;
const scene = REPRO_SCENES[sceneId];
const captureFrame = clamp(parseInt(QS.get('frame') || DEFAULT_REPRO_FRAME, 10) || DEFAULT_REPRO_FRAME, 12, 240);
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

function floatRT(w, h){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.FloatType, format: THREE.RGBAFormat,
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
    normalFoam: floatRT(T.RW, T.RH),
    cloud: floatRT(T.RW, T.RH)
  };
}

function lookTarget(spec){
  if (Array.isArray(spec)) return new THREE.Vector3(...spec);
  updateSun();
  const d = spec === 'moon' ? SUN.moonDir : SUN.trueDir;
  if (spec === 'sun-horizon'){
    const h = new THREE.Vector3(d.x, Math.max(d.y, 0.025), d.z).normalize();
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
    cascades: 3, ssrSteps: 40, cloudSteps: 48, bloomLevels: 5,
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
  Object.assign(B, { water:'fft', clouds:'raymarch', tonemap:'neutral' });
  Object.assign(ASTRO, {
    enabled: false, dateISO: '2026-08-30', timeH: 12, speed: 0,
    lat: 35.23, lon: -80.84
  });
  Object.assign(C, { mode:'fly', fov:scene.camera.fov, inertia:0, collide:false });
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
    let foam05 = 0, foam25 = 0, lenErr = 0, n = 0;
    for (let i = 0; i < data.length; i += 4){
      const nx=data[i]*2-1, ny=data[i+1]*2-1, nz=data[i+2]*2-1, f=data[i+3];
      if (nx === -1 && ny === -1 && nz === -1) continue;
      foam05 += f > 0.05 ? 1 : 0; foam25 += f > 0.25 ? 1 : 0;
      lenErr += Math.abs(Math.hypot(nx, ny, nz) - 1); n++;
    }
    result.normalFoam = {
      validPixels:n,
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
    enabled:REPRO_MODE, ready:captured, error:captureError,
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
function installApi(){
  window.__OCEAN_REPRO__ = Object.freeze({
    status,
    listScenes:() => Object.entries(REPRO_SCENES).map(([id,s]) => ({id,label:s.label})),
    capture,
    metrics:summarize,
    pixel
  });
}

export function reproStatus(){ return status(); }
