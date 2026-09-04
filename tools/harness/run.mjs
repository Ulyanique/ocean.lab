#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   HARNESS RUN — boots the REAL app headlessly under node (fake DOM +
   fake WebGL2) and runs behavioural scenarios. No GPU, no browser.
   ─────────────────────────────────────────────────────────────────────
   Scenarios:
     A  boot: default config (clouds=raymarch), 60 frames, no errors,
        HUD alive, enough draw calls for the full pass chain
     B  cloud passes active: vol/shadow/resolve programs actually drew
     C  reject the retired 2-D cloud backend; volume stays active
     D  verify raymarch remains the only photorealistic cloud backend
     E  switch tonemap→agx: composite shader changes, no errors
     F  shader-error watchdog: onShaderError → event + HUD text
     G  resize: window resize event → target realloc, no errors
     H  no NaN: key JS-side uniforms still finite after everything

   Usage:  node tools/harness/run.mjs
   ══════════════════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { makeGL } from './gl2.js';
import { installGlobals, W, H } from './dom.js';

const gl = makeGL({ width: W, height: H });
const env = installGlobals(gl);

/* ── mock WebGPU device ─────────────────────────────────────────────────
   A CPU-side stand-in for GPUDevice that records compute dispatches and
   lets the app's WebGPU water backend bootstrap + hand off for real. The
   mock "compute" writes a deterministic non-zero pattern into every buffer
   bound by a pass, so the CPU handoff (mapAsync → f16 → DataTexture) can be
   verified without a GPU. installGlobals left navigator.gpu undefined, so
   we attach it here BEFORE main.js boots — the app then has WebGPU
   available but still defaults to the FFT backend. */
function makeFakeGPU(){
  const dev = {
    _dispatches: 0,
    /* a LIVE device: 'lost' must never resolve (real WebGPU resolves it
       only on actual loss; resolving it here would null the device). */
    lost: new Promise(() => {}),
    createBuffer({ size, usage }){
      const b = {
        size, usage,
        _data: new Float32Array(Math.max(1, Math.round(size / 4))),
        mapAsync: async () => ({ getArrayBuffer: () => b._data.buffer.slice(0) }),
        unmap: () => {},
      };
      return b;
    },
    createShaderModule(){ return { fake: true }; },
    createComputePipeline(o){ return { entry: o.compute.entryPoint, getBindGroupLayout: () => ({}) }; },
    createBindGroup(o){ return o; },
    createCommandEncoder(){
      return {
        beginComputePass(){
          const p = { pipe: null, bg: null,
            setPipeline(x){ p.pipe = x; },
            setBindGroup(g, x){ p.bg = x; },
            dispatchWorkgroups(){ dev._dispatches++; dev._runPass(p); },
            end(){} };
          return p;
        },
        copyBufferToBuffer(src, so, dst, doff, size){
          const n = size / 4;
          dst._data.set(src._data.subarray(so / 4, so / 4 + n), doff / 4);
        },
        finish(){ return {}; },
      };
    },
    _runPass(p){
      if (!p || !p.bg || !p.bg.entries) return;
      for (const e of p.bg.entries){
        const b = e.resource && e.resource.buffer;
        if (b && b._data) for (let i = 0; i < b._data.length; i++) b._data[i] = 0.25 + (i % 512) * 0.001;
      }
    },
    queue: {
      writeBuffer(buf, off, src){ buf._data.set(src, off / 4); },
      submit(){},
      onSubmittedWorkDone(){ return Promise.resolve(); },
    },
  };
  const adapter = { requestDevice: async () => dev, features: { has: () => false } };
  return { gpu: { requestAdapter: async () => adapter }, dev };
}
const fakeGPU = makeFakeGPU();
globalThis.navigator.gpu = fakeGPU.gpu;

let failures = 0, checks = 0;
function check(name, ok, detail = ''){
  checks++;
  if (ok) console.log(`  ok  ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

/* wrap frame pump in an error trap — any JS exception during a frame
   is a harness failure (the browser would show a broken app) */
const rawPump = env.win.__pumpFrame;
let frameErrors = [];
env.win.__pumpFrame = dtMs => {
  try { rawPump(dtMs); }
  catch (e) { frameErrors.push(e); }
};
const frames = (n, dtMs = 16.67) => { for (let i = 0; i < n; i++) env.win.__pumpFrame(dtMs); };
const clearFrameErrors = () => { frameErrors = []; };

console.log('── A: boot (defaults: clouds=raymarch)');
let importErr = null;
try { await import('../../src/main.js'); } catch (e) { importErr = e; }
check('app modules import cleanly', !importErr, importErr && String(importErr.stack).split('\n').slice(0, 3).join(' | '));
frames(60);
check('60 frames, no JS errors', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].stack).split('\n').slice(0, 4).join(' | '));
check('draw calls happen', gl.draws.length > 200, 'draws=' + gl.draws.length);
const fpsTxt = env.byId['fps'].textContent;
check('HUD fps populated', /\d/.test(fpsTxt), 'fps="' + fpsTxt + '"');
check('boot overlay gone', env.byId['boot'].classList.contains('gone'));

console.log('── B: cloud pass programs drew');
const progs = [...gl.__programs.values()];
const volP = progs.find(p => (p.fs || '').includes('uMaxSpan'));
const shdP = progs.find(p => (p.fs || '').includes('uSunDir.y < 0.015'));
const resP = progs.find(p => (p.fs || '').includes('tCurrent'));
check('volume pass program compiled', !!volP);
check('shadow pass program compiled', !!shdP);
check('resolve pass program compiled', !!resP);
clearFrameErrors();
frames(5);
check('volume pass drew', gl.drawsOf('uMaxSpan').length > 0);
check('shadow pass drew', gl.drawsOf('uSunDir.y < 0.015').length > 0);
check('resolve pass drew', gl.drawsOf('tCurrent').length > 0);

console.log('── C: non-volumetric cloud backend is retired');
const { setBackend, listBackends } = await import('../../src/app/backends.js');
const { SKY_U } = await import('../../src/sky.js');
const { cloudsActive } = await import('../../src/clouds.js');
const { B: BACKENDS, Q, QUALITY_PRESETS } = await import('../../src/config.js');
check('raymarch is the only exposed cloud implementation',
      JSON.stringify(listBackends('clouds').map(x => x[0])) === JSON.stringify(['raymarch']));
check('switch to legacy fbm2d is rejected', setBackend('clouds', 'fbm2d') === false);
check('volume remains active after rejected downgrade',
      cloudsActive() === true && BACKENDS.clouds === 'raymarch');
check('all quality presets retain a positive volumetric sample budget',
      Object.values(QUALITY_PRESETS).every(p => p.Q.cloudSteps >= 24));
const { autoQualityTick } = await import('../../src/app/autoQuality.js');
const savedAuto = Q.auto, savedScale = Q.scale;
Q.auto = true; Q.scale = 0.4; autoQualityTick(1);
check('auto quality cannot replace volumetric clouds at its scale floor',
      BACKENDS.clouds === 'raymarch' && cloudsActive());
Q.auto = savedAuto; Q.scale = savedScale;

check('fog backend registry provides raymarch, analytical, off',
      JSON.stringify(listBackends('fog').map(x => x[0])) === JSON.stringify(['raymarch', 'analytical', 'off']));
check('sky backend registry provides twoscatter, preetham',
      JSON.stringify(listBackends('sky').map(x => x[0])) === JSON.stringify(['twoscatter', 'preetham']));
setBackend('fog', 'analytical'); clearFrameErrors(); frames(3);
check('analytical fog backend frames clean', frameErrors.length === 0,
      frameErrors[0] && String(frameErrors[0].message));
setBackend('fog', 'off'); clearFrameErrors(); frames(3);
check('disabled fog backend frames clean', frameErrors.length === 0,
      frameErrors[0] && String(frameErrors[0].message));
setBackend('fog', 'raymarch'); clearFrameErrors(); frames(3);
check('restored raymarch fog backend frames clean', frameErrors.length === 0,
      frameErrors[0] && String(frameErrors[0].message));

setBackend('sky', 'preetham'); clearFrameErrors(); frames(3);
check('preetham sky backend frames clean', frameErrors.length === 0,
      frameErrors[0] && String(frameErrors[0].message));
setBackend('sky', 'twoscatter'); clearFrameErrors(); frames(3);
check('restored twoscatter sky backend frames clean', frameErrors.length === 0,
      frameErrors[0] && String(frameErrors[0].message));

console.log('── D: every quality mode keeps volumetric clouds');
clearFrameErrors();
const resBefore = gl.drawsOf('tCurrent').length;
frames(30);
check('cloud passes remain live', gl.drawsOf('tCurrent').length > resBefore,
  `res ${resBefore} → ${gl.drawsOf('tCurrent').length}`);
check('uCloudMode=1 in sky uniforms', SKY_U.uCloudMode.value === 1, 'got ' + SKY_U.uCloudMode.value);
check('raymarch frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── E: tonemap → agx');
const { finalPass } = await import('../../src/post.js');
setBackend('tonemap', 'agx');
check('composite shader uses the reference AgX (agxContrast)', (finalPass.mat.fragmentShader || '').includes('agxContrast'));
clearFrameErrors();
frames(10);
check('agx frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── F: shader-error watchdog');
const { shaderWatch } = await import('../../src/app/shaderWatch.js');
const fakeInfo = {
  getProgramInfoLog: () => '',
  getShaderInfoLog: () => 'ERROR: 0:12: \'uNope\' : undeclared identifier',
};
shaderWatch.onShaderError(fakeInfo, {}, {}, {});
check('event collected', shaderWatch.events.length === 1 && shaderWatch.count === 1);
check('HUD text shows the error', /ERROR: 0:12/.test(shaderWatch.hudText()), shaderWatch.hudText());
shaderWatch.dismiss();
check('dismiss clears HUD text', shaderWatch.hudText() === '');
/* JS errors (e.g. a per-frame exception) surface in the same strip, labelled JS */
shaderWatch.reportJS('ReferenceError: foo is not defined');
check('JS error collected + HUD labelled JS',
  shaderWatch.events.length === 2 && /JS #2/.test(shaderWatch.hudText()), shaderWatch.hudText());
shaderWatch.dismiss();
check('dismiss clears JS error too', shaderWatch.hudText() === '');

console.log('── G: resize');
const { T } = await import('../../src/app/targets.js');
const rw0 = T.RW;
env.win.visualViewport.width = 1280; env.win.visualViewport.height = 720;
env.win.dispatch('resize');
check('resize handled without errors', frameErrors.length === 0 && true, frameErrors[0] && String(frameErrors[0].message));
/* The realloc is debounced (180 ms) so that dragging a window edge does not
   dispose+recreate the whole target set on every event — wait it out before
   asserting, and confirm it had NOT fired synchronously. */
check('targets not realloced synchronously (resize is debounced)', T.RW === rw0, `RW ${rw0} → ${T.RW}`);
await new Promise(r => setTimeout(r, 260));
check('targets realloced after the debounce', T.RW !== rw0, `RW ${rw0} → ${T.RW}`);
clearFrameErrors();
frames(10);
check('post-resize frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── H: no NaN in key uniforms');
const finite = v => v === null || v === undefined ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (v && typeof v === 'object' && 'x' in v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
const spot = [
  ['SKY_U.uSunDir', SKY_U.uSunDir && SKY_U.uSunDir.value],
  ['SKY_U.uCloudCover', SKY_U.uCloudCover && SKY_U.uCloudCover.value],
  ['volPass uCoverage', (await import('../../src/clouds.js')).volPass.u.uCoverage.value],
];
let nanOk = true;
for (const [n, v] of spot) if (!finite(v)) { nanOk = false; console.error('    NaN?', n, v); }
check('key uniforms finite', nanOk);

console.log('── I: unified solar E0 (sky, water, clouds in lockstep)');
const { SUN, refreshSkyUniforms } = await import('../../src/sky.js');   // SKY_U already imported above
const { P, SUN_POWER_REF } = await import('../../src/config.js');
check(`E0 = 1.0 at shipped defaults (sunPower ${SUN_POWER_REF}, el 17°)`,
      Math.abs(SUN.E0 - 1.0) < 1e-6, 'E0=' + SUN.E0);
P.sunPower = SUN_POWER_REF*2; refreshSkyUniforms(false, P.cloudCover, 0);
check('E0 = 2.0 at sunPower ×2', Math.abs(SUN.E0 - 2.0) < 1e-6, 'E0=' + SUN.E0);
check('uE0 uniform follows', Math.abs(SKY_U.uE0.value - 2.0) < 1e-6, '' + SKY_U.uE0.value);
P.sunPower = SUN_POWER_REF*0.5; refreshSkyUniforms(false, P.cloudCover, 0);
check('E0 = 0.5 at sunPower ÷2', Math.abs(SUN.E0 - 0.5) < 1e-6, 'E0=' + SUN.E0);
P.sunPower = SUN_POWER_REF;
refreshSkyUniforms(false, P.cloudCover, 0);
const noonY = SUN.color.y;
/* sunset: 1° above the horizon → vis ≈ 0.66; below → 0 */
P.sunElev = 1.0; refreshSkyUniforms(false, P.cloudCover, 0);
check('E0 follows twilight fade at el 1° (≈0.66)', Math.abs(SUN.E0 - 0.662) < 0.01, 'E0=' + SUN.E0);
check('water tint faded in step (≥3× dimmer)', SUN.color.y <= noonY / 3,
  `noon ${noonY.toFixed(2)} → low ${SUN.color.y.toFixed(2)}`);
P.sunElev = -2.0; refreshSkyUniforms(false, P.cloudCover, 0);
check('E0 = 0 below horizon', SUN.E0 === 0, 'E0=' + SUN.E0);
P.sunElev = 17.0; refreshSkyUniforms(false, P.cloudCover, 0);
clearFrameErrors();
frames(5);
check('post-E0 frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── J: micro-ripple normals (sub-grid capillary tail)');
const { oceanU, oceanMat } = await import('../../src/ocean/surface.js');
const { syncUniforms } = await import('../../src/app/uniformSync.js');
const oceanMat_fragmentHasMicro = () => oceanMat.fragmentShader.includes('uMicro[i]');
const M = oceanU.uMicro.value;
check('4 micro ripples defined', Array.isArray(M) && M.length === 4);
let ssum = 0, cross = false;
let jOk = true;
for (const v of M){
  if (!finite(v.x) || !finite(v.y) || !finite(v.z) || !finite(v.w)) jOk = false;
  if (v.z < 5 || v.z > 120 || v.w <= 0) jOk = false;   // k in 5–120 1/m, slope > 0
  ssum += v.w;
}
check('ripple k & slope in range, finite', jOk,
  M.map(v => `k=${v.z.toFixed(0)},s=${v.w.toFixed(3)}`).join(' '));
check('combined micro slope ~0.1', ssum > 0.08 && ssum < 0.2, 'Σ=' + ssum.toFixed(3));
const d0 = [M[0].x, M[0].y], d3 = [M[3].x, M[3].y];
cross = Math.abs(d0[0]*d3[0] + d0[1]*d3[1]) < 0.05;   // ripple 3 ⊥ wind
check('ripple 3 is cross-wind (⊥ wind)', cross,
  `dot=${(d0[0]*d3[0] + d0[1]*d3[1]).toFixed(3)}`);
check('FS has the micro loop', oceanMat_fragmentHasMicro());
P.windSpeed = 18.0;
syncUniforms(1234.0);
check('uWindSpeed follows P (18)', oceanU.uWindSpeed.value === 18, '' + oceanU.uWindSpeed.value);
P.windSpeed = 11.0;
syncUniforms(1234.0);
clearFrameErrors();
frames(5);
check('post-micro frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── K: IBL probes (irradiance + rough-spec cubes)');
const { rawRT, irradRT, specRT, renderIBL } = await import('../../src/app/ibl.js');
const { boatU, boatMat } = await import('../../src/boat.js');
const { terrainMat } = await import('../../src/terrain.js');
check('three 16×16 cube targets', rawRT.width === 16 && irradRT.width === 16 && specRT.width === 16,
  `${rawRT.width}×${irradRT.width}×${specRT.width}`);
check('cube render is live (6-face flag)', rawRT.isWebGLCubeRenderTarget === true);
check('boat wired to irradiance cube', boatU.uIrrad.value === irradRT.texture &&
      boatU.uIrradSpec.value === specRT.texture);
check('terrain wired to irradiance cube', terrainMat.uniforms.uIrrad.value === irradRT.texture);
check('boat FS uses the cube + gain', boatMat.fragmentShader.includes('texture(uIrrad, N)') &&
      boatMat.fragmentShader.includes('uIrradK'));
const { skyPass, irradPass } = await import('../../src/app/ibl.js');
const {
  CLOUD_ENV_SIZE, cloudEnvironmentTexture, cloudEnvironmentReady,
  environmentPass, volPass: sharedVolPass
} = await import('../../src/clouds.js');
const { GL_CLOUD_MARCH } = await import('../../src/shaders/clouds.js');
const environmentTexture = cloudEnvironmentTexture();
check('shared sky environment is a 128² mipmapped HDR cube',
      CLOUD_ENV_SIZE === 128 && environmentTexture?.isCubeTexture === true &&
      environmentTexture.generateMipmaps === true);
check('all six environment faces are initialized before consumers see it',
      cloudEnvironmentReady() && SKY_U.uSkyEnvReady.value === 1 &&
      SKY_U.uSkyEnv.value === environmentTexture);
check('screen and environment shaders contain the exact shared marcher',
      sharedVolPass.mat.fragmentShader.includes(GL_CLOUD_MARCH.trim()) &&
      environmentPass.mat.fragmentShader.includes(GL_CLOUD_MARCH.trim()));
check('environment cube pass rendered live',
      gl.drawsOf('dir*173.31').length >= 6,
      `draws=${gl.drawsOf('dir*173.31').length}`);
check('IBL samples the full-sphere environment, not a camera projection',
      skyPass.mat.fragmentShader.includes('textureLod(uSkyEnv, dir, 2.0)') &&
      !skyPass.mat.fragmentShader.includes('uIblProj'));
const { zenithPass } = await import('../../src/app/zenith.js');
check('water, terrain and zenith ambient sample the shared environment',
      oceanMat.fragmentShader.includes('textureLod(uSkyEnv') &&
      terrainMat.fragmentShader.includes('textureLod(uSkyEnv') &&
      zenithPass.mat.fragmentShader.includes('textureLod(uSkyEnv'));
/* taps are unrolled: GLSL ES 3.00 (WebGL2) has no array initializers in
   any scope, so the 32-direction lookup table is folded into the code */
const irradFS = irradPass.mat.fragmentShader;
const irradTaps = (irradFS.match(/acc \+= texture\(uIblRaw, t\*/g) || []).length;
check('irradiance pass integrates 32 taps (unrolled, no array init)',
      irradTaps === 32 && !irradFS.includes('IBL_H'));
const environmentDrawsBefore = gl.drawsOf('dir*173.31').length;
clearFrameErrors();
frames(5);
const environmentDrawDelta = gl.drawsOf('dir*173.31').length - environmentDrawsBefore;
check('environment refresh is amortized to one face every other frame',
      environmentDrawDelta >= 2 && environmentDrawDelta <= 3,
      `5-frame draws=${environmentDrawDelta}`);
check('IBL frames clean', frameErrors.length === 0,
  frameErrors[0] && String(frameErrors[0].message));

console.log('── L: foam — λmin breaking recharge + Monahan-calibrated λT');
const {
  foamPass, monahanFactor, MONAHAN_REF_U10, MONAHAN_P, FOAM_TAU_REF,
  FOAM_LAMBDA_T_REF, FOAM_LAMBDA_T_SLOPE, MONAHAN_W_REF,
} = await import('../../src/ocean/foam.js');
const { stepFoam } = await import('../../src/ocean/foam.js');
const { resRT } = await import('../../src/ocean/sim.js');
const dummyTex = resRT[0].textures[0];
/* Monahan law anchors the calibration (W = 3.84e-6·U10^3.41) */
check('monahanFactor(ref U10=11) = 1.0', Math.abs(monahanFactor(MONAHAN_REF_U10) - 1.0) < 1e-12,
  `f(11)=${monahanFactor(MONAHAN_REF_U10)}`);
check('exponent matches the law (3.41)', MONAHAN_P === 3.41);
check('W(ref U10=11) ≈ 1.37%', Math.abs(MONAHAN_W_REF - 0.01366) < 1e-4,
  `W(11)=${(MONAHAN_W_REF*100).toFixed(2)}%`);
/* binary recharge + decay (paper model), not unbounded amplitude injection */
check('foam FS recharges Θ(λT−λmin) then decays',
  foamPass.mat.fragmentShader.includes('max(p, recharge)') &&
  foamPass.mat.fragmentShader.includes('lambdaMin < uThresh'));
/* λT is wind-dependent: the λmin CDF shifts with U10 (calibrated slope) */
check('λT slope ≈ 0.0034 per m/s', FOAM_LAMBDA_T_SLOPE > 0.0025 && FOAM_LAMBDA_T_SLOPE < 0.0045,
  `slope=${FOAM_LAMBDA_T_SLOPE}`);
check('λT anchors at 0.71 at the reference wind', Math.abs(FOAM_LAMBDA_T_REF - 0.71) < 1e-9);
/* live uThresh tracks the wind through stepFoam */
const threshAt = (wind) => { P.windSpeed = wind; stepFoam(0, dummyTex, 1/60); return foamPass.u.uThresh.value; };
check('uThresh ≈ λT(ref) at U10=11', Math.abs(threshAt(11.0) - FOAM_LAMBDA_T_REF) < 1e-6,
  `t=${threshAt(11.0).toFixed(4)}`);
check('uThresh rises at U10=24 (λT + slope·13)',
  Math.abs(threshAt(24.0) - (FOAM_LAMBDA_T_REF + FOAM_LAMBDA_T_SLOPE*13)) < 1e-6,
  `t24=${threshAt(24.0).toFixed(4)}`);
check('uThresh falls at U10=8 (λT − slope·3)',
  Math.abs(threshAt(8.0) - (FOAM_LAMBDA_T_REF - FOAM_LAMBDA_T_SLOPE*3)) < 1e-6,
  `t8=${threshAt(8.0).toFixed(4)}`);
P.windSpeed = 11.0;

/* λmin breaking criterion + persistent cascade-dependent decay */
{
  const { CASC_L } = await import('../../src/config.js');
  const decay = (c) => { stepFoam(c, dummyTex, 1/60); return foamPass.u.uDecay.value; };
  const d0 = decay(0), d1 = decay(1), d2 = decay(2);
  /* τ ≈ 3.9·√(L/Lref): longer cascade (larger tile) ⇒ smaller decay rate */
  check('foam decay τ follows √(L/Lref): cascade 0 slowest', d0 < d1 && d1 < d2,
        `d0=${d0.toFixed(3)} d1=${d1.toFixed(3)} d2=${d2.toFixed(3)}`);
  const tau0 = 1/d0;
  check('foam τ at reference length ≈ 3.9 s',
        Math.abs(tau0 - FOAM_TAU_REF) < 1e-6, `τ0=${tau0.toFixed(3)}`);
  /* ratio follows the tile-size square root exactly */
  check('decay ratio matches √(Lc/L0)',
        Math.abs(d1/d0 - Math.sqrt(CASC_L[0]/CASC_L[1])) < 1e-6 &&
        Math.abs(d2/d0 - Math.sqrt(CASC_L[0]/CASC_L[2])) < 1e-6);
}
clearFrameErrors();
frames(5);
check('foam frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── M: WebGPU water backend (lazy init + compute + handoff)');
{
  const { wgpuActive, webDisp, webDeriv, initWater } = await import('../../src/webgpu/fftWater.js');
  const { B, LOG2N, CASC } = await import('../../src/config.js');
  const { waterDispTex, resRT } = await import('../../src/ocean/sim.js');
  const { oceanU } = await import('../../src/ocean/surface.js');
  const { sprayU } = await import('../../src/app/spray.js');
  const { setBackend } = await import('../../src/app/backends.js');

  /* LAZY: the default fft path must NOT have created a WebGPU device */
  check('no eager WebGPU device on the default fft path', wgpuActive() === false);
  check('default stays fft though WebGPU is present', B.water === 'fft' && waterDispTex(0) === resRT[0].textures[0]);

  check('setBackend(water, webgpu) accepted', setBackend('water', 'webgpu') === true);
  await initWater();   // mock device + buffers bootstrap; the hook re-points after
  check('WebGPU backend active after switch', wgpuActive() === true);
  check('hook re-pointed surface uD0 → webDisp', oceanU.uD0.value === webDisp[0]);
  check('hook re-pointed spray uD0 → webDisp', sprayU.uD0.value === webDisp[0]);
  const d0 = fakeGPU.dev._dispatches;
  clearFrameErrors();
  frames(6);
  check('webgpu frames clean (no JS errors)', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));
  const perFrame = CASC * (2 + 2 * LOG2N);   // (1 spec + 2·LOG2N bf + 1 asm) per cascade
  check('compute chain dispatched per frame', fakeGPU.dev._dispatches - d0 >= 6 * perFrame,
    `dispatches=${fakeGPU.dev._dispatches - d0} expect≥${6 * perFrame}`);

  await new Promise(r => setTimeout(r, 30));  // let the async handoff (mapAsync→f16) land
  let nz = 0; const dd = webDisp[0].image.data;
  for (let i = 0; i < dd.length; i++) if (dd[i] !== 0) nz++;
  check('CPU handoff populated webDisp (f16 non-zero)', nz > dd.length * 0.5, `nonzero=${nz}/${dd.length}`);
  let ndz = 0; const dv = webDeriv[0].image.data;
  for (let i = 0; i < dv.length; i++) if (dv[i] !== 0) ndz++;
  check('CPU handoff populated webDeriv (f16 non-zero)', ndz > dv.length * 0.5, `nonzero=${ndz}/${dv.length}`);

  check('switch back to fft accepted', setBackend('water', 'fft') === true);
  check('hook re-pointed uD0 → resRT texture', oceanU.uD0.value === resRT[0].textures[0]);
  clearFrameErrors();
  frames(10);
  check('fft frames clean after switch-back', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));
}

console.log('── N: sky/cloud continuity + physical overcast');
{
  const { volPass, shadowPass } = await import('../../src/clouds.js');
  const { skyMat, refreshSkyUniforms } = await import('../../src/sky.js');
  const vf = volPass.mat.fragmentShader, sf = shadowPass.mat.fragmentShader;
  check('volume has no finite XZ hit box', !vf.includes('hitBox') && vf.includes('hitLayer'));
  check('a ray missing the layer preserves clear sky and closes overcast seam',
        vf.includes('horizonOc') && vf.includes('mix(1.0, 0.14, horizonOc)'));
  check('shadow pass is a true top-down XZ map',
        sf.includes('(vUv.x*2.0 - 1.0)*uHalfXZ') && !sf.includes('tP = -ro.y/rd.y'));
  check('dome samples clouds with exact fragment coordinates',
        skyMat.fragmentShader.includes('gl_FragCoord.xy/max(uViewport'));
  check('closed overcast has no direct single-scattered solar event',
        vf.includes('single*(1.0 - uOvercast)'));
  check('cloud ambient grades warm horizon light into cool zenith light',
        vf.includes('ambTint = mix(uHazeColor, uFogColor'));
  P.cloudCover = 1.0;
  clearFrameErrors(); frames(3);
  check('100% cover closes the volumetric stratus layer',
        volPass.u.uOvercast.value > 0.999 && shadowPass.u.uOvercast.value > 0.999);
  check('overcast frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.cloudCover = 0.28;
  /* Night: the scattered-sky energy (haze/fog, which also tint the ambient
     fill and the multiply-scattered glow) must collapse with the sky,
     otherwise clouds keep a fixed blue floor brighter than the moonless
     sky (the reported "bright clouds at night"). */
  P.sunElev = -25; refreshSkyUniforms(false, P.cloudCover, 0);
  frames(1);
  check('cloud sky-light (haze) collapses at night',
        volPass.u.uHazeColor.value.x < 0.10,
        'got ' + volPass.u.uHazeColor.value.x.toFixed(3));
  P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
  frames(1);
  check('cloud sky-light (haze) restored in daylight',
        volPass.u.uHazeColor.value.x > 0.70,
        'got ' + volPass.u.uHazeColor.value.x.toFixed(3));
  check('moon beam keeps physical strength at night (no scotopic boost)',
        volPass.u.uSunStrength.value === 3.0,
        'got ' + volPass.u.uSunStrength.value.toFixed(2));
}

console.log('── O: calibrated celestial sources + gaze adaptation');
{
  const { skyMat, SUN, SKY_U, refreshSkyUniforms } = await import('../../src/sky.js');
  const { camera } = await import('../../src/gfx.js');
  const { eyeAdaptation, eyeAdaptationState } = await import('../../src/app/uniformSync.js');
  const fs = skyMat.fragmentShader;
  check('moon has real 0.2666° angular radius', fs.includes('MOON_COS = 0.99998918'));
  check('moon uses measured LROC albedo and LOLA relief',
        fs.includes('texture(uMoonColorMap, muv)') && fs.includes('texture(uMoonHeightMap'));
  check('moon phase uses a rough-regolith Lommel-Seeliger response',
        fs.includes('float lommel =') && fs.includes('phaseCos = clamp(2.0*uMoonPhase'));
  check('solar photosphere and atmospheric aureole have separate HDR budgets',
        fs.includes('uSolarColor*(64.0*sunLimb') && fs.includes('res += solarDisc(dir, dot(dir, uSunTrue))'));
  check('sky removed non-linear low-sun energy boosts',
        !fs.includes('pow(E*((bR+bM)/tot)*(1.0 - Fex), vec3(1.5))')
        && !fs.includes('pow(E*((bR+bM)/tot)*Fex, vec3(0.5))'));
  check('generic cloud cover no longer synthesizes a full-frame lunar halo',
        !fs.includes('float ang = degrees(acos(clamp(mc'));
  check('catalog stars no longer use the ×40 HDR impulse',
        fs.includes('s0.w*0.18') && !fs.includes('s0.w*40.0'));
  P.sunElev = 17; P.cloudCover = 0; P.eyeAdapt = true;
  refreshSkyUniforms(false, P.cloudCover, 0);
  camera.lookAt(camera.position.clone().add(SUN.trueDir));
  camera.updateMatrixWorld(true);
  eyeAdaptation(1/60);
  const toward = eyeAdaptationState();
  check('looking at the sun triggers fast protective exposure target',
        toward.glare > 0.95 && toward.target <= 0.18,
        `glare=${toward.glare.toFixed(3)} target=${toward.target.toFixed(3)}`);
  camera.lookAt(camera.position.clone().sub(SUN.trueDir));
  camera.updateMatrixWorld(true);
  eyeAdaptation(1/60);
  const away = eyeAdaptationState();
  check('looking away restores daylight target', away.glare < 0.01 && away.target > 0.65,
        `glare=${away.glare.toFixed(3)} target=${away.target.toFixed(3)}`);

  /* Marine-haze (aerial perspective) driver: a clear-day base that ramps
     up through twilight — feeds the shared aerialT() in water + terrain. */
  P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
  const hazeNoon = SKY_U.uHaze.value;
  P.sunElev = 3; refreshSkyUniforms(false, P.cloudCover, 0);
  const hazeTwilight = SKY_U.uHaze.value;
  P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
  check('marine haze is present in daylight', hazeNoon > 8e-5 && hazeNoon < 1e-4,
        'got ' + hazeNoon.toExponential(2));
  check('marine haze strengthens through twilight', hazeTwilight > hazeNoon*1.5,
        `noon=${hazeNoon.toExponential(2)} twilight=${hazeTwilight.toExponential(2)}`);

  /* Multiple scattering: present, and its tint follows the sun's spectral
     extinction (warm at low sun, near-white at noon). */
  P.sunElev = 3; refreshSkyUniforms(false, P.cloudCover, 0);
  const lowR = SKY_U.uMSColor.value.x, lowB = SKY_U.uMSColor.value.z;
  P.sunElev = 40; refreshSkyUniforms(false, P.cloudCover, 0);
  const noonR = SKY_U.uMSColor.value.x, noonB = SKY_U.uMSColor.value.z;
  P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
  check('multiple scattering is active', SKY_U.uMultiScatter.value > 0.10,
        'got ' + SKY_U.uMultiScatter.value.toFixed(3));
  check('multiple-scatter tint warms at low sun',
        (lowR - lowB) > (noonR - noonB) + 0.1,
        `low=${lowR.toFixed(2)},${lowB.toFixed(2)} noon=${noonR.toFixed(2)},${noonB.toFixed(2)}`);

  /* Volumetric low fog (Phase C): a screen-space raymarch bank that is
     subtle at noon and thickens through twilight; its light follows the
     solar spectrum (uniforms carry SUN.color, not a fixed tint). */
  {
    const { renderFog } = await import('../../src/app/fog.js');
    const { fogPass, finalPass } = await import('../../src/post.js');
    P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
    renderFog(false, 0); const fogNoon = fogPass.u.uDensity.value;
    P.sunElev = 2; refreshSkyUniforms(false, P.cloudCover, 0);
    renderFog(false, 0); const fogTwilight = fogPass.u.uDensity.value;
    P.sunElev = 17; refreshSkyUniforms(false, P.cloudCover, 0);
    renderFog(false, 0);
    check('low fog is present in daylight', fogNoon > 0.002 && fogNoon < 0.04,
          'got ' + fogNoon.toFixed(4));
    check('low fog thickens through twilight', fogTwilight > fogNoon*1.4,
          `noon=${fogNoon.toFixed(4)} twilight=${fogTwilight.toFixed(4)}`);
    check('fog composite gated above water only',
          finalPass.u.uFogOn.value === 1 && fogPass.u.uDepth.value != null);
    check('fog FS integrates transmittance × scene + in-scatter',
          finalPass.mat.fragmentShader.includes('col*fg.a + fg.rgb') ||
          finalPass.mat.fragmentShader.includes('col*fg.a+fg.rgb'));
  }

  /* Phase 1 water optics: exact dielectric Fresnel + spectral crest SSS. */
  {
    const fs = oceanMat.fragmentShader;
    check('water: exact dielectric fresnel replaces Schlick',
          fs.includes('WATER_IOR = 1.34') &&
          fs.includes('float fresnel(float cosTheta)') &&
          !fs.includes('0.02 + 0.98*pow(1.0'));
    check('water: fresnel drives blend, specular and SSR early-out',
          /Fr\s*=\s*fresnel\(ct\)/.test(fs) &&
          /Fs\s*=\s*fresnel\(sat\(dot\(H, V\)\)\)/.test(fs) &&
          /Fr0\s*=\s*fresnel\(ct0\)/.test(fs));
    check('water: SSS is spectral (sun spectrum × exp(−uAbsorb·d)), no flat tint',
          fs.includes('exp(-uAbsorb*path)') &&
          fs.includes('sssCol = sunC*T*hg') &&
          !fs.includes('uSSSColor*'));
    check('water: SSS uses a Henyey–Greenstein forward lobe (no pow4)',
          fs.includes('1.0 + g*g - 2.0*g*mu') &&
          !fs.includes('pow(sat(dot(V, -rd)), 4.0)'));
    check('water: flat uSSSColor uniform removed',
          !('uSSSColor' in oceanU));
    /* chromatic refraction (G2): three taps, blue shifts less than red */
    check('water: chromatic refraction (WATER_N + R/G/B taps)',
          fs.includes('WATER_N = vec3(1.336, 1.340, 1.344)') &&
          fs.includes('col.r = texture(uSceneColor, clamp(ruv + disp') &&
          fs.includes('col.g = texture(uSceneColor, ruv)') &&
          fs.includes('col.b = texture(uSceneColor, clamp(ruv - disp'));
    const dispSaved = P.dispersion;
    P.dispersion = 0.75; syncUniforms(1234.0);
    check('water: uDispersion follows P.dispersion', oceanU.uDispersion.value === 0.75,
          'uDispersion=' + oceanU.uDispersion.value);
    P.dispersion = dispSaved; syncUniforms(1234.0);
  }
}

console.log('── P: yacht scale, offshore route and preview terrain clearance');
{
  const { BOAT_DIMENSIONS, boatMeshes, boatState, updateBoat } = await import('../../src/boat.js');
  const { terrainHeightAt, terrainSafeBoatRadius } = await import('../../src/terrain.js');
  const { camera } = await import('../../src/gfx.js');
  const { enforceDemoTerrainClearance } = await import('../../src/app/demo.js');
  check('yacht is a real 50-foot size and one merged draw',
        BOAT_DIMENSIONS.length === 15.5 && BOAT_DIMENSIONS.beam === 4.6 && boatMeshes.length === 1);
  updateBoat(0, 0);
  const routeR = terrainSafeBoatRadius();
  let routeFloor = -1e9;
  for (let i = 0; i < 72; i++){
    const a = i/72*Math.PI*2;
    routeFloor = Math.max(routeFloor, terrainHeightAt(Math.cos(a)*routeR, Math.sin(a)*routeR));
  }
  check('route follows computed outer reef with open-water clearance',
        boatState.radius === routeR && routeFloor < -2.5,
        `r=${routeR.toFixed(1)}m shallowest=${routeFloor.toFixed(2)}m`);
  const pos = camera.position.clone().set(0, -100, 0);
  const look = camera.position.clone().set(4, -100, 3);
  enforceDemoTerrainClearance(pos, look, false);
  check('preview camera is clamped above generated terrain',
        pos.y >= terrainHeightAt(pos.x, pos.z) + 3.99 &&
        look.y >= terrainHeightAt(look.x, look.z) + 1.79);
}

console.log('── Q: second-order Stokes nonlinearity (H2, G12)');
{
  const { P } = await import('../../src/config.js');
  const { WGSL_SPEC } = await import('../../src/webgpu/wgsl.js');
  check('h2Strength shipped at 1.0 (physical 2nd harmonic)',
        Math.abs(P.h2Strength - 1.0) < 1e-9, 'h2=' + P.h2Strength);
  /* same physics in all three backends */
  const fftSrc = readFileSync(new URL('../../src/ocean/fft.js', import.meta.url), 'utf8');
  const gerSrc = readFileSync(new URL('../../src/ocean/gerstner.js', import.meta.url), 'utf8');
  check('fft specPass: h2(k) = (k/2)·h(k/2)² with the deep-water fade',
        fftSrc.includes('uH2*(kl*0.5)') && fftSrc.includes('int(uN)/4') &&
        fftSrc.includes('smoothstep(0.5, 2.0, kl*0.5*uDepth)'));
  check('gerstner: per-wave η2 = (k·a²/2)·cos 2θ',
        gerSrc.includes('uH2*(0.5*kl*a*a)') && gerSrc.includes('cos(2.0*ph)'));
  check('wgsl spec: same h2 harmonic',
        WGSL_SPEC.includes('h2: f32') && WGSL_SPEC.includes('2.0*hh.x*hh.y'));
  /* the harmonic is added to the height (and its derivatives) but NOT to
     the horizontal displacement that feeds the λmin foam criterion */
  check('fft keeps the Jacobian on the linear field (h, not ht)',
        fftSrc.includes('cmul(h,  vec2(kn.y, -kn.x))') &&
        fftSrc.includes('cmul(h,  vec2(k.x*k.x/kl, k.y*k.y/kl))'));
  /* Pack2 = Dy + i·dDx/dz carries TWO different fields through one complex
     IFFT: the real half is the height (ht, with the Stokes harmonic), the
     imaginary half is a Jacobian term and must stay linear (h). A cmul() on
     ht builds both halves from ht and leaks h2 into dDx/dz, biasing λmin. */
  check('fft: dDx/dz half of Pack2 stays linear (no h2 leak via cmul(ht))',
        fftSrc.includes('vec2(ht.x - kxz*h.y, ht.y + kxz*h.x)') &&
        !/cmul\(ht,\s*vec2\(1\.0/.test(fftSrc));
  check('wgsl: dDx/dz half of Pack2 stays linear too',
        WGSL_SPEC.includes('vec2<f32>(ht.x - kxz*h.y, ht.y + kxz*h.x)') &&
        !/cmul\(ht,\s*vec2<f32>\(1\.0/.test(WGSL_SPEC));
  /* toggling the strength is crash-free on the live pipeline */
  P.h2Strength = 0.0; clearFrameErrors(); frames(5);
  check('h2=0 frames clean (linear ocean)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.h2Strength = 2.0; clearFrameErrors(); frames(5);
  check('h2=2 frames clean (stress)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.h2Strength = 1.0; clearFrameErrors(); frames(5);
  check('h2=1 frames clean (restored)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

console.log('── R: spectral sky aureole (G6)');
{
  const { P } = await import('../../src/config.js');
  const coreSrc = readFileSync(new URL('../../src/shaders/sky/core.js', import.meta.url), 'utf8');
  const uniSrc  = readFileSync(new URL('../../src/shaders/sky/uniforms.js', import.meta.url), 'utf8');
  check('spectralSky shipped on (Ångström aureole, default 0.6)',
        Math.abs(P.spectralSky - 0.6) < 1e-9, 'spectral=' + P.spectralSky);
  check('sky core: per-channel HG lobe for the aureole',
        coreSrc.includes('hgPhase3') && coreSrc.includes('uSpectral'));
  check('aureole asymmetry λ-ordered (red g > blue g)',
        coreSrc.includes('uMieG + 0.05*uSpectral') && coreSrc.includes('uMieG - 0.05*uSpectral'));
  check('uSpectral declared in the shared sky uniforms',
        uniSrc.includes('uniform float uSpectral'));
  /* toggling is crash-free on the live pipeline */
  P.spectralSky = 0.0; clearFrameErrors(); frames(5);
  check('spectral=0 frames clean (achromatic lobe)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.spectralSky = 1.0; clearFrameErrors(); frames(5);
  check('spectral=1 frames clean (stress)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.spectralSky = 0.6; clearFrameErrors(); frames(5);
  check('spectral=0.6 frames clean (restored)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

console.log('── S: persistent shore swash (G13)');
{
  const { P, F, SHORE_N, SHORE_SIZE } = await import('../../src/config.js');
  const shoreSrc = readFileSync(new URL('../../src/ocean/shore.js', import.meta.url), 'utf8');
  const surfSrc  = readFileSync(new URL('../../src/ocean/surface.js', import.meta.url), 'utf8');
  const terrSrc  = readFileSync(new URL('../../src/terrain.js', import.meta.url), 'utf8');
  const { SHORE_TAU_FOAM, SHORE_TAU_WET } = await import('../../src/ocean/shore.js');
  check('swash memory is an island-fixed world grid (SHORE_N/SHORE_SIZE)',
        Number.isInteger(SHORE_N) && SHORE_N > 0 && SHORE_SIZE > 0,
        `N=${SHORE_N} size=${SHORE_SIZE}`);
  /* the receding-wave persistence is two exponentials with different τ */
  const foamDecay = t => Math.exp(-t / SHORE_TAU_FOAM);
  const wetDecay  = t => Math.exp(-t / SHORE_TAU_WET);
  check('fast foam trail reaches 1/e after ~6 s', Math.abs(foamDecay(6) - 1/Math.E) < 1e-6,
        'tauFoam=' + SHORE_TAU_FOAM);
  check('slow wet sand reaches 1/e after ~30 s', Math.abs(wetDecay(30) - 1/Math.E) < 1e-6,
        'tauWet=' + SHORE_TAU_WET);
  check('wet sand outlasts foam 5× (6 s vs 30 s)', Math.abs(wetDecay(6) - 0.8187) < 1e-3,
        'wet(6s)=' + wetDecay(6).toFixed(3));
  check('P.shoreDecay scales both channel rates (faster drying slider)',
        shoreSrc.includes('P.shoreDecay/SHORE_TAU_FOAM') && shoreSrc.includes('P.shoreDecay/SHORE_TAU_WET'));
  check('two persistence channels: fast foam (R) + slow wet sand (G)',
        shoreSrc.includes('uDecayR') && shoreSrc.includes('uDecayG') &&
        shoreSrc.includes('.rg'));
  check('recharge-when-covered, decay-when-exposed (max form)',
        shoreSrc.includes('max(prev') && shoreSrc.includes('covered'));
  check('edge fade so the clamped border never smears foam',
        shoreSrc.includes('smoothstep(0.46, 0.5'));
  check('surface reads the trail in the VERTEX shader (no fragment sampler cost)',
        surfSrc.includes('vShoreTrail') && surfSrc.includes('uShore'));
  check('terrain wet sand reads the slow channel in the VERTEX shader',
        terrSrc.includes('vShoreWet') && terrSrc.includes('uShore'));
  check('shore foam strength ships on (P.shoreFoam = 1)',
        Math.abs(P.shoreFoam - 1.0) < 1e-9, 'shoreFoam=' + P.shoreFoam);
  /* toggling the strength is crash-free on the live pipeline */
  P.shoreFoam = 0.0; clearFrameErrors(); frames(5);
  check('shoreFoam=0 frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.shoreFoam = 2.0; clearFrameErrors(); frames(5);
  check('shoreFoam=2 frames clean (stress)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  P.shoreFoam = 1.0; clearFrameErrors(); frames(5);
  check('shoreFoam=1 frames clean (restored)', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── T: water optics — the clarity slider drives measured Jerlov absorption
   Regression guard: syncUniforms() is the ONE function that runs every frame
   and touches every uniform, so a stale local there (an `inv` left behind by
   an edit, say) throws 60x a second, freezes the sim at frame 0 and blacks
   the canvas — while every static/string check still passes. The harness ran
   syncUniforms only at the default clarity, so that path went untested.
   Sweep the slider across its whole range and assert live frames stay clean. */
console.log('── T: water optics (measured Jerlov absorption)');
{
  const { jerlovAt, JERLOV_TYPES } = await import('../../src/ocean/jerlov.js');
  const clarity0 = P.clarity;

  /* the model itself is validated numerically in tools/jerlov-check.mjs;
     here we only guard the LIVE per-frame path */
  check('jerlov table exposes the measured types',
        JERLOV_TYPES.length >= 5 && JERLOV_TYPES.some(t => t.id === 'I')
                                 && JERLOV_TYPES.some(t => t.id === '1C'));
  check('clarity maps clear→coastal across the slider',
        jerlovAt(2.0).type === 'I' && jerlovAt(0.4).type === '1C',
        jerlovAt(2.0).type + ' … ' + jerlovAt(0.4).type);

  for (const c of [2.0, 1.4, 1.0, 0.7, 0.4, 0.15]){
    P.clarity = c; clearFrameErrors(); frames(4);
    check('clarity=' + c + ' frames clean', frameErrors.length === 0,
          frameErrors[0] && String(frameErrors[0].message));
  }

  /* the surface uniform must actually track the model, not sit frozen */
  P.clarity = 2.0; frames(2);
  const aClear = oceanU.uAbsorb.value.z;
  P.clarity = 0.4; frames(2);
  const aMurky = oceanU.uAbsorb.value.z;
  check('blue absorption rises as the water gets murkier', aMurky > aClear*2,
        aClear.toFixed(4) + ' → ' + aMurky.toFixed(4));
  /* red is water itself: it must stay put while blue moves a lot */
  P.clarity = 2.0; frames(2); const rClear = oceanU.uAbsorb.value.x;
  P.clarity = 0.4; frames(2); const rMurky = oceanU.uAbsorb.value.x;
  check('red absorption barely moves (it is the water molecule, not CDOM)',
        Math.abs(rMurky/rClear - 1) < 0.10,
        rClear.toFixed(3) + ' → ' + rMurky.toFixed(3));

  P.clarity = clarity0; clearFrameErrors(); frames(4);
  check('restored clarity frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── U: coupled weather drives the live pipeline
   weather-check.mjs validates the physics numerically; this asserts the
   wiring — that turning coupling on actually changes the uniforms the
   renderer reads, and that every sea state from calm to hurricane renders
   without throwing. A model that is correct but not plugged in is worth
   nothing, and that is exactly the failure mode a static check misses. */
console.log('── U: coupled weather (wind → sea state)');
{
  const { WEATHER_OUT, WEATHER_STATE } = await import('../../src/app/uniformSync.js');
  const w0 = P.windSpeed, f0 = P.fetch, r0 = P.rain, c0 = P.weatherCoupled;

  P.weatherCoupled = false; frames(2);
  check('coupling off leaves the raw sliders untouched',
        Math.abs(WEATHER_OUT.foamAmount - P.foamAmount) < 1e-9 &&
        Math.abs(WEATHER_OUT.sprayAmount - P.sprayAmount) < 1e-9);

  P.weatherCoupled = true;
  /* calm: almost no foam, no spindrift */
  P.windSpeed = 3; P.rain = 0; clearFrameErrors(); frames(3);
  const calmFoam = WEATHER_OUT.foamAmount, calmSpray = WEATHER_OUT.sprayAmount;
  check('calm frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));

  /* storm: heavy foam, full spindrift */
  P.windSpeed = 26; clearFrameErrors(); frames(3);
  const stormFoam = WEATHER_OUT.foamAmount, stormSpray = WEATHER_OUT.sprayAmount;
  check('storm frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
  check('wind drives foam coverage', stormFoam > calmFoam*20,
        calmFoam.toFixed(4) + ' → ' + stormFoam.toFixed(3));
  check('wind drives spindrift', stormSpray > calmSpray*3,
        calmSpray.toFixed(3) + ' → ' + stormSpray.toFixed(3));
  check('the ocean uniform actually receives the coupled foam',
        Math.abs(oceanU.uFoamAmount.value - stormFoam) < 1e-6);

  /* rain momentum reaches the ripple uniform */
  P.windSpeed = 11; P.rain = 30; clearFrameErrors(); frames(3);
  const wetRipple = oceanU.uRippleAmp.value;
  P.rain = 2; frames(3);
  const dryRipple = oceanU.uRippleAmp.value;
  check('heavier rain raises ripple energy via the momentum flux',
        wetRipple > dryRipple, dryRipple.toFixed(3) + ' → ' + wetRipple.toFixed(3));

  /* the whole Beaufort range must render */
  for (const u of [0, 5, 12, 20, 28, 40]){
    P.windSpeed = u; clearFrameErrors(); frames(2);
    check('Beaufort sweep U=' + u + ' m/s frames clean', frameErrors.length === 0,
          frameErrors[0] && String(frameErrors[0].message));
  }

  P.windSpeed = w0; P.fetch = f0; P.rain = r0; P.weatherCoupled = c0;
  clearFrameErrors(); frames(3);
  check('restored weather frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── V: precipitation — the rain knob is a physical rate (mm/h) that drives
   ten subsystems through ONE state object (app/weather.js WX).  The numbers
   are validated in tools/precip-check.mjs; here we guard the LIVE wiring:
   every consumer must read WX (not stale P.rain scalings), the streak pool,
   the ring injector, the specular roughness, the aerial extinction and the
   sun dimming must all move with the slider, snow must switch the phase,
   the presets must be self-consistent, the post-TAA rain layer must draw,
   and no frame may throw at any rate. */
console.log('── V: precipitation (rain rate → drops, rings, roughness, extinction, presets)');
{
  const { WX, WEATHER_PRESETS, applyWeatherPreset, takeThunder } = await import('../../src/app/weather.js');
  const { rainU, rainMesh, RAIN_POOL_FLUX } = await import('../../src/app/rain.js');
  const { F } = await import('../../src/config.js');
  const rain0 = P.rain, temp0 = P.airTemp, wind0 = P.windSpeed, elev0 = P.sunElev;
  P.sunElev = 40; P.airTemp = 18; F.ripples = true;

  for (const R of [0, 0.3, 1, 5, 10, 20, 50, 100]){
    P.rain = R; clearFrameErrors(); frames(4);
    check('rain=' + R + ' mm/h frames clean', frameErrors.length === 0,
          frameErrors[0] && String(frameErrors[0].message));
  }
  check('WMO class follows the slider', (P.rain = 0.3, frames(1), WX.rainClass) === 'drizzle'
        && (P.rain = 5, frames(1), WX.rainClass) === 'moderate' && (P.rain = 100, frames(1), WX.rainClass) === 'violent');

  P.rain = 0; frames(2);
  check('dry: no extinction, sun undimmed, streak pool off, rain layer not composited',
        SKY_U.uPrecipExt.value === 0 && WX.sunDim === 1 && rainMesh.visible === false
        && oceanU.uRainMSS.value === 0 && finalPass.u.uRainOn.value === 0);
  const specDry = oceanU.uMicro.value[2].w;

  P.rain = 10; frames(2);
  {
    const rp = [...gl.__programs.values()].find(p => (p.fs || '').includes('vBack'));
    check('rain streak program compiled', !!rp);
    const before = gl.drawsOf('vBack').length; frames(2);
    check('rain streak program draws while raining (post-TAA layer)', gl.drawsOf('vBack').length > before,
          (gl.drawsOf('vBack').length - before) + ' draws / 2 frames');
    check('rain layer is composited by finalPass (uRainOn = 1, uRain bound to T.rainRT)',
          finalPass.u.uRainOn.value === 1 && finalPass.u.uRain.value === T.rainRT.texture);
    check('T.rainRT shares the main depth buffer (occlusion by boat/island/water)',
          T.rainRT.depthTexture === T.mainRT.depthTexture);
  }
  const ext10 = SKY_U.uPrecipExt.value, dim10 = WX.sunDim, mss10 = oceanU.uRainMSS.value;
  check('10 mm/h: aerial extinction 1.5e-3 m⁻¹ (2.5 km visibility)', Math.abs(ext10 - 1.55e-3) < 2e-4, ext10.toExponential(2));
  check('10 mm/h: sun through the 620 m rain column at 40° is dimmed to 0.15–0.35', dim10 > 0.15 && dim10 < 0.35, dim10.toFixed(3));
  check('10 mm/h: streak pool density = visible flux / pool flux (1 764 / 7 000)',
        rainMesh.visible === true && Math.abs(rainU.uDensity.value - Math.min(1, WX.dropFluxVisible / RAIN_POOL_FLUX)) < 1e-6,
        rainU.uDensity.value.toFixed(3));
  check('10 mm/h: ring-wave mss adds to the specular roughness', mss10 > 0.002 && mss10 < 0.003, mss10.toFixed(4));
  check('10 mm/h: analytic capillary ripples are damped (rain calms the sea)',
        oceanU.uMicro.value[2].w < specDry, specDry.toFixed(4) + ' → ' + oceanU.uMicro.value[2].w.toFixed(4));
  check('rainbow lit through moderate rain (LWC-scaled, √sunDim)', SKY_U.uRainbow.value > 0.3 && SKY_U.uRainbow.value < 1.0, SKY_U.uRainbow.value.toFixed(3));

  P.rain = 50; frames(2);
  check('50 mm/h: everything monotone vs 10 mm/h',
        SKY_U.uPrecipExt.value > ext10 && WX.sunDim < dim10 && oceanU.uRainMSS.value > mss10 && rainU.uDensity.value > 0.5,
        `ext ${SKY_U.uPrecipExt.value.toExponential(2)} dim ${WX.sunDim.toFixed(3)} mss ${oceanU.uRainMSS.value.toFixed(4)} dens ${rainU.uDensity.value.toFixed(2)}`);
  check('DSD slope uniform follows Marshall–Palmer (Λ = 4.1·50^−0.21 = 1.80 mm⁻¹)',
        Math.abs(rainU.uLambda.value - 4.1 * Math.pow(50, -0.21)) < 1e-6, rainU.uLambda.value.toFixed(3));

  /* ground wetness memory: soaks in ~10 s, dries over minutes (terrain reads SKY_U.uRainWet) */
  const wet0 = WX.groundWet;
  P.rain = 20; frames(60 * 20);
  check('20 s of 20 mm/h wets the ground (uRainWet ≈ 0.85+)', WX.groundWet > 0.8 && SKY_U.uRainWet.value === WX.groundWet,
        wet0.toFixed(2) + ' → ' + WX.groundWet.toFixed(3));
  P.rain = 0; frames(60 * 60);
  check('after 60 s dry the ground has only partly dried (τ = 4 min)', WX.groundWet > 0.5 && WX.groundWet < 0.85, WX.groundWet.toFixed(3));
  WX.groundWet = 0;

  /* phase change: cool the air below the Dai (2008) 50 % point */
  P.rain = 2; P.airTemp = -3; frames(2);
  check('−3 °C: snow fraction > 0.95, no rings, no rainbow, no ring-mss',
        WX.snow > 0.95 && WX.ringFlux < 1 && SKY_U.uRainbow.value < 0.05 && oceanU.uRainMSS.value < 1e-4,
        'snow ' + WX.snow.toFixed(3));
  check('−3 °C: dry snow, visibility ≈ 0.63 km (Rasmussen 1999) vs 6.6 km for 2 mm/h rain',
        WX.visibilityM > 500 && WX.visibilityM < 800, WX.visibilityM.toFixed(0) + ' m');
  check('rain.js sees the phase (uSnow uniform)', rainU.uSnow.value > 0.95, rainU.uSnow.value.toFixed(3));
  const visDry = WX.visibilityM;
  P.airTemp = 0.5; frames(1);
  check('+0.5 °C: wet snow is more transparent than dry and partly rain',
        WX.visibilityM > visDry && WX.snow > 0.5 && WX.snow < 0.9, WX.visibilityM.toFixed(0) + ' m, snow ' + WX.snow.toFixed(2));
  F.snow = false; frames(1);
  check('F.snow=false forces liquid phase regardless of temperature', WX.snow === 0);
  F.snow = true; P.airTemp = 18;

  /* lightning: a Poisson process at ≥ 10 mm/h.  The harness is not in
     repro mode, so flashes MAY fire — the invariants are bounds and
     causality (thunder is queued for AFTER the flash, d/343 s later),
     plus the kill switch. */
  P.rain = 40; frames(600);
  const cues = takeThunder(1e9);
  check('lightning state bounded: flash ∈ [0,1], flashDir unit',
        WX.flash >= 0 && WX.flash <= 1 && Math.abs(Math.hypot(...WX.flashDir) - 1) < 1e-6);
  check('thunder cues (if any) have loudness in (0,1] — ' + cues.length + ' queued over 10 s at 40 mm/h',
        cues.every(c => c.loud > 0 && c.loud <= 1 && Number.isFinite(c.at)));
  F.lightning = false; WX.flash = 0; frames(600);
  check('F.lightning=false: no flash and no thunder over 10 s', WX.flash === 0 && takeThunder(1e9).length === 0);
  F.lightning = true;

  /* presets are complete and self-consistent */
  const names = Object.keys(WEATHER_PRESETS);
  check('≥5 named weather presets', names.length >= 5, names.join(' | '));
  let presetsOk = true, why = '';
  for (const n of names){
    applyWeatherPreset(n); clearFrameErrors(); frames(3);
    if (frameErrors.length){ presetsOk = false; why = n + ': ' + String(frameErrors[0].message); break; }
    if (!(P.rain >= 0 && Number.isFinite(P.airTemp) && Number.isFinite(P.windSpeed))){ presetsOk = false; why = n + ' non-finite'; break; }
  }
  check('every preset applies with clean frames and finite P', presetsOk, why);
  const snowy = names.find(n => /Лофотен|снег/i.test(n));
  if (snowy){ applyWeatherPreset(snowy); frames(2); check('snow preset actually snows', WX.snow > 0.9, snowy + ' → ' + WX.snow.toFixed(2)); }

  P.rain = rain0; P.airTemp = temp0; P.windSpeed = wind0; P.sunElev = elev0; clearFrameErrors(); frames(4);
  check('restored weather frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));
}

/* ── V2: sea fog from condensation physics
   seafog-check.mjs validates the thermodynamics numerically; this asserts
   the WIRING — that the dew-point criterion actually reaches the fog pass,
   and that the whole temperature/humidity envelope renders. */
console.log('── V2: sea fog (dew-point criterion)');
{
  const fogMod = await import('../../src/app/fog.js');
  const a0 = P.airTemp, h0 = P.humidity, s0 = P.seaTemp;
  const w0 = P.windSpeed, c0 = P.weatherCoupled;

  P.weatherCoupled = true;
  /* warm humid air over a cold sea inside the wind window → fog */
  P.airTemp = 18; P.humidity = 96; P.seaTemp = 12; P.windSpeed = 7;
  clearFrameErrors(); frames(4);
  const foggy = fogMod.SEAFOG_STATE;
  check('humid air over cold water is diagnosed as fog',
        foggy && foggy.extinction > 0 && foggy.type === 'advection',
        foggy && `${foggy.type} σ=${foggy.extinction.toFixed(4)}`);
  check('foggy frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));

  /* the SAME air in a gale must be clear — the property a slider gets wrong */
  P.windSpeed = 22; clearFrameErrors(); frames(4);
  check('the same air in a gale is clear (turbulence mixes it out)',
        fogMod.SEAFOG_STATE.extinction === 0,
        'σ=' + fogMod.SEAFOG_STATE.extinction);
  check('gale frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));

  /* warm tropical sea cannot fog however humid */
  P.airTemp = 29; P.humidity = 99; P.seaTemp = 28; P.windSpeed = 7; frames(3);
  check('tropical water makes no sea fog',
        fogMod.SEAFOG_STATE.extinction === 0);

  /* dry air cannot fog however cold the sea */
  P.airTemp = 18; P.humidity = 30; P.seaTemp = 4; frames(3);
  check('dry air over cold water stays clear',
        fogMod.SEAFOG_STATE.extinction === 0);

  /* envelope sweep: every combination must render */
  for (const [t, h, sst] of [[-10, 80, 2], [5, 95, 3], [20, 60, 18],
                             [30, 99, 29], [12, 99, 8]]){
    P.airTemp = t; P.humidity = h; P.seaTemp = sst;
    clearFrameErrors(); frames(2);
    check(`envelope T=${t} RH=${h} SST=${sst} frames clean`,
          frameErrors.length === 0,
          frameErrors[0] && String(frameErrors[0].message));
  }

  P.weatherCoupled = false; frames(2);
  check('coupling off restores the slider-driven fog',
        fogMod.SEAFOG_STATE === null);

  P.airTemp = a0; P.humidity = h0; P.seaTemp = s0;
  P.windSpeed = w0; P.weatherCoupled = c0;
  clearFrameErrors(); frames(3);
  check('restored fog frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── W: precipitation microphysics is actually WIRED
   Adopted from 01a068a8 b33fbac ("the module was validated and never
   imported").  Our wiring differs — the pool density is normalised by the
   pool's own representable flux (RAIN_POOL_FLUX, app/rain.js) rather than
   by flux(80 mm/h), and the specular frosting is the per-frame WX.ringMSS
   (snow-gated) instead of ringWaveMSS(P.rain) — so the assertions compare
   against OUR formulas, but the intent is identical: uniforms must move
   exactly as the maths says, not merely "somewhere". */
console.log('── W: precipitation wiring (drop flux → uniforms)');
{
  const precip = await import('../../src/app/precip.js');
  const { rainU, RAIN_POOL_FLUX } = await import('../../src/app/rain.js');
  const { F } = await import('../../src/config.js');
  const r0 = P.rain, c0 = P.weatherCoupled, t0 = P.airTemp, rp0 = F.ripples;
  P.airTemp = 20; F.ripples = true;

  /* Streak density must follow the DSD flux, not a linear ramp. */
  P.weatherCoupled = true;
  P.rain = 5; clearFrameErrors(); frames(3);
  const d5 = rainU.uDensity.value;
  P.rain = 50; frames(3);
  const d50 = rainU.uDensity.value;
  check('rain streak density follows the drop flux',
        d5 > 0 && d50 > d5, `R=5 → ${d5.toFixed(3)}, R=50 → ${d50.toFixed(3)}`);
  /* The distinguishing property: flux grows sublinearly in R (≈R^0.55),
     so light rain is denser than a linear ramp would make it. */
  check('density is sublinear in rain rate (not the old min(1, R/80))',
        d5/d50 > (5/50)*1.5, `d5/d50 = ${(d5/d50).toFixed(3)} vs linear 0.100`);
  check('density matches precip.dropFlux / RAIN_POOL_FLUX exactly',
        Math.abs(d50 - Math.min(1, precip.dropFlux(50, 0.8)/RAIN_POOL_FLUX)) < 1e-9,
        `${d50.toFixed(4)} vs ${Math.min(1, precip.dropFlux(50, 0.8)/RAIN_POOL_FLUX).toFixed(4)}`);

  /* Rain frosting must reach the ocean shader. */
  P.rain = 0; frames(2);
  const mss0 = oceanU.uRainMSS.value;
  P.rain = 50; frames(2);
  const mss50 = oceanU.uRainMSS.value;
  check('rain adds mean-square slope to the water', mss50 > mss0,
        `${mss0.toFixed(5)} → ${mss50.toFixed(5)}`);
  check('the frosting matches precip.ringWaveMSS (liquid phase)',
        Math.abs(mss50 - precip.ringWaveMSS(50)) < 1e-9,
        `${mss50.toFixed(5)} vs ${precip.ringWaveMSS(50).toFixed(5)}`);
  /* snow does not ring: the same rate at −10 °C must not frost the water */
  P.airTemp = -10; frames(3);
  check('snowfall leaves the specular lobe unfrosted', oceanU.uRainMSS.value < 0.1*mss50,
        `${oceanU.uRainMSS.value.toFixed(5)} at −10 °C`);
  P.airTemp = 20;

  /* F.ripples off must leave the shipped look untouched. */
  F.ripples = false; frames(2);
  check('F.ripples=false leaves the water unfrosted', oceanU.uRainMSS.value === 0);
  F.ripples = true;

  /* Whole rain range renders. */
  for (const r of [0, 1, 10, 50, 150]){
    P.rain = r; clearFrameErrors(); frames(2);
    check('rain sweep R=' + r + ' mm/h frames clean', frameErrors.length === 0,
          frameErrors[0] && String(frameErrors[0].message));
  }

  P.rain = r0; P.weatherCoupled = c0; P.airTemp = t0; F.ripples = rp0; clearFrameErrors(); frames(3);
  check('restored rain frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── X: night must not be metered up
   The Yale catalogue spans 384x in flux between Sirius and magnitude 5, but
   at night nearly the whole frame is black, so log2(Y) pins to EV_MIN and
   the meter asks for ~46x gain. If the ceiling allows a lift, the tone
   curve's toe rises and the 1117 mag-4/5 stars reach the same visual level
   as the bright ones — the flat "semolina" sky in the GPU captures. */
console.log('── X: night exposure ceiling (star dynamic range)');
{
  const { SUN } = await import('../../src/sky.js');
  const e0 = P.sunElev, n0 = P.nightAmount;

  P.sunElev = 45; frames(3);
  const dayCeil = finalPass.u.uAEBounds.value.y / finalPass.u.uExposure.value;
  P.sunElev = -30; P.nightAmount = 1.0; frames(3);
  const nightCeil = finalPass.u.uAEBounds.value.y / finalPass.u.uExposure.value;

  check('daylight may still be metered up', dayCeil > 1.8,
        'ceiling x' + dayCeil.toFixed(2));
  check('night is NOT metered up (no toe lift, stars keep their range)',
        nightCeil <= 1.05, 'ceiling x' + nightCeil.toFixed(2) +
        ' at SUN.night=' + SUN.night.toFixed(2));
  check('the ceiling falls monotonically as night deepens',
        nightCeil < dayCeil, `${dayCeil.toFixed(2)} → ${nightCeil.toFixed(2)}`);
  /* metering DOWN a night frame stays legitimate */
  check('the lower bound is untouched at night',
        finalPass.u.uAEBounds.value.x < finalPass.u.uExposure.value);

  P.sunElev = e0; P.nightAmount = n0; clearFrameErrors(); frames(3);
  check('restored exposure frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── X2: moon road calibration (docs/CROSS-REVIEW-2026-09-04.md §6.3)
   Five night captures established the numbers below; this scenario keeps
   them from drifting.  The three failure modes seen along the way:
   (a) moon too high (31°) → road squeezed under the camera; (b) moonI 0.42
   through SUN.color → water body 90× the sky (a hazy noon); (c) specular
   cap taken from the SET SUN's slant transmittance → a red road. */
console.log('── X2: moon road (arc, irradiance split, neutral cap)');
{
  const { SUN, updateSun } = await import('../../src/sky.js');
  const { ASTRO } = await import('../../src/config.js');
  const e0 = P.sunElev, n0 = P.nightAmount, ph0 = P.moonPhase, a0 = ASTRO.enabled;
  ASTRO.enabled = false; P.nightAmount = 1.0; P.moonPhase = 1.0;

  P.sunElev = -12; updateSun(); frames(2);
  const elFull = Math.asin(SUN.moonDir.y) * 180 / Math.PI;
  check('full-night stylised moon sits low enough for a road (8–16°)',
        elFull > 8 && elFull < 16, elFull.toFixed(1) + '°');
  P.sunElev = -2; updateSun();
  const elDusk = Math.asin(SUN.moonDir.y) * 180 / Math.PI;
  check('the moon is higher at dusk than at full night (sinks as night deepens)',
        elDusk > elFull, `${elDusk.toFixed(1)}° → ${elFull.toFixed(1)}°`);

  P.sunElev = -12; updateSun();
  const moonL = 0.2126 * SUN.moonColor.x + 0.7152 * SUN.moonColor.y + 0.0722 * SUN.moonColor.z;
  check('lunar shading irradiance stays scotopic (body must not read as noon)',
        moonL > 0.02 && moonL < 0.12, 'moon luminance ' + moonL.toFixed(3) + ' (0.42 washed the body out)');
  check('the shading light IS the moon at full night (direction crossfaded)',
        SUN.dir.dot(SUN.moonDir) > 0.999, 'dot ' + SUN.dir.dot(SUN.moonDir).toFixed(4));
  check('moonlight is cool, not the set sun\'s red slant transmittance',
        SUN.color.z > SUN.color.x, `rgb ${SUN.color.x.toFixed(3)} ${SUN.color.y.toFixed(3)} ${SUN.color.z.toFixed(3)}`);

  /* the specular energy bound in surface.js must be neutral at night */
  const { oceanMat } = await import('../../src/ocean/surface.js');
  check('surface shader blends the glitter cap to a neutral lunar radiance',
        /mix\(uSolarColor,\s*vec3\(0\.90, 0\.86, 0\.78\)/.test(oceanMat.fragmentShader) &&
        /moonGain\s*=\s*mix\(1\.0,\s*7\.0,\s*uNight\)/.test(oceanMat.fragmentShader));

  P.sunElev = e0; P.nightAmount = n0; P.moonPhase = ph0; ASTRO.enabled = a0; updateSun();
  clearFrameErrors(); frames(3);
  check('restored moon frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

/* ── Y: the manual sun slider cannot reach the incoherent region
   User report: dragging elevation to -29 deg produced a bright orange
   "dust storm" with a visible sun disc below the horizon. Cause: SUN.night
   saturates at -8.5, eye adaptation bottoms out at -15, but the Mie term is
   driven by turbidity alone and keeps lighting the sky. Sky says dusk, the
   meter says night, and the frame fills with orange haze. */
console.log('── Y: solar elevation coherence clamp');
{
  const { updateSun, SUN, SUN_ELEV_MIN } = await import('../../src/sky.js');
  const { ASTRO } = await import('../../src/config.js');
  const e0 = P.sunElev, a0 = ASTRO.enabled;

  ASTRO.enabled = false;
  P.sunElev = -29; updateSun();
  const clamped = P.sunElev;
  check('a manual -29 deg is clamped into the coherent range',
        clamped >= SUN_ELEV_MIN, 'sunElev = ' + clamped);
  check('the clamp lands exactly on the coherence floor',
        Math.abs(clamped - SUN_ELEV_MIN) < 1e-9, String(clamped));
  /* the clamped sun must still be BELOW the horizon: -15 deg is night, not
     a sunrise. Derive from the clamped value rather than SUN.dir, which a
     later updateSun() in frames() may have rewritten from the ephemeris. */
  check('the clamped elevation is genuinely below the horizon', clamped < 0,
        clamped + ' deg');
  check('night is fully engaged at the floor',
        (() => { const t = Math.min(1, Math.max(0, (-clamped - 0.5)/8.0));
                 return t*t*(3 - 2*t) > 0.99; })());

  /* normal values must pass through untouched */
  P.sunElev = 35; updateSun();
  check('ordinary daytime elevations are untouched', Math.abs(P.sunElev - 35) < 1e-9);
  P.sunElev = -5; updateSun();
  check('civil twilight is still reachable', Math.abs(P.sunElev + 5) < 1e-9);

  /* real ephemerides must NOT be clamped: -60 deg at midnight is correct */
  ASTRO.enabled = true;
  clearFrameErrors(); frames(3);
  check('ephemeris frames clean with the clamp in place', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));

  ASTRO.enabled = a0; P.sunElev = e0; updateSun();
  clearFrameErrors(); frames(3);
  check('restored sun frames clean', frameErrors.length === 0,
        frameErrors[0] && String(frameErrors[0].message));
}

console.log(checks + ' checks, ' + (failures ? failures + ' FAILURE(S)' : 'all pass'));
process.exit(failures ? 1 : 0);
