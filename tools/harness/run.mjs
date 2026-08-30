#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   HARNESS RUN — boots the REAL app headlessly under node (fake DOM +
   fake WebGL2) and runs behavioural scenarios. No GPU, no browser.
   ─────────────────────────────────────────────────────────────────────
   Scenarios:
     A  boot: default config (clouds=raymarch), 60 frames, no errors,
        HUD alive, enough draw calls for the full pass chain
     B  cloud passes active: vol/shadow/resolve programs actually drew
     C  switch clouds→fbm2d: cloud passes stop, uCloudMode=0
     D  switch clouds→raymarch: passes resume, uCloudMode=1
     E  switch tonemap→agx: composite shader changes, no errors
     F  shader-error watchdog: onShaderError → event + HUD text
     G  resize: window resize event → target realloc, no errors
     H  no NaN: key JS-side uniforms still finite after everything

   Usage:  node tools/harness/run.mjs
   ══════════════════════════════════════════════════════════════════════ */
import { makeGL } from './gl2.js';
import { installGlobals, W, H } from './dom.js';

const gl = makeGL({ width: W, height: H });
const env = installGlobals(gl);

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

console.log('── C: clouds → fbm2d');
const { setBackend } = await import('../../src/app/backends.js');
const { SKY_U } = await import('../../src/sky.js');
const { cloudsActive } = await import('../../src/clouds.js');
setBackend('clouds', 'fbm2d');
check('cloudsActive()=false', cloudsActive() === false);
clearFrameErrors();
const cldBefore = gl.drawsOf('uMaxSpan').length + gl.drawsOf('tCurrent').length;
frames(20);
const cldAfter = gl.drawsOf('uMaxSpan').length + gl.drawsOf('tCurrent').length;
check('no cloud passes while fbm2d', cldAfter === cldBefore, `before=${cldBefore} after=${cldAfter}`);
check('uCloudMode=0 in sky uniforms', SKY_U.uCloudMode.value === 0, 'got ' + SKY_U.uCloudMode.value);
check('fbm2d frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── D: clouds → raymarch');
const resBefore = gl.drawsOf('tCurrent').length;
setBackend('clouds', 'raymarch');
check('cloudsActive()=true', cloudsActive() === true);
clearFrameErrors();
frames(30);
check('cloud passes resumed', gl.drawsOf('tCurrent').length > resBefore,
  `res ${resBefore} → ${gl.drawsOf('tCurrent').length}`);
check('uCloudMode=1 in sky uniforms', SKY_U.uCloudMode.value === 1, 'got ' + SKY_U.uCloudMode.value);
check('raymarch frames clean', frameErrors.length === 0, frameErrors[0] && String(frameErrors[0].message));

console.log('── E: tonemap → agx');
const { finalPass } = await import('../../src/post.js');
setBackend('tonemap', 'agx');
check('composite shader has agx1()', (finalPass.mat.fragmentShader || '').includes('agx1'));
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

console.log('── G: resize');
const { T } = await import('../../src/app/targets.js');
const rw0 = T.RW;
env.win.visualViewport.width = 1280; env.win.visualViewport.height = 720;
env.win.dispatch('resize');
check('resize handled without errors', frameErrors.length === 0 && true, frameErrors[0] && String(frameErrors[0].message));
check('targets realloced', T.RW !== rw0, `RW ${rw0} → ${T.RW}`);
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
check('E0 = 1.0 at shipped defaults (sunPower 2.6, el 17°)',
      Math.abs(SUN.E0 - 1.0) < 1e-6, 'E0=' + SUN.E0);
P.sunPower = 5.2; refreshSkyUniforms(false, P.cloudCover, 0);
check('E0 = 2.0 at sunPower ×2', Math.abs(SUN.E0 - 2.0) < 1e-6, 'E0=' + SUN.E0);
check('uE0 uniform follows', Math.abs(SKY_U.uE0.value - 2.0) < 1e-6, '' + SKY_U.uE0.value);
P.sunPower = 1.3; refreshSkyUniforms(false, P.cloudCover, 0);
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
check('irradiance pass integrates 32 taps', irradPass.mat.fragmentShader.split('IBL_H[i]').length === 2);
clearFrameErrors();
frames(5);
check('IBL frames clean (18 cube draws/frame)', frameErrors.length === 0,
  frameErrors[0] && String(frameErrors[0].message));

console.log('── L: foam production calibrated to Monahan spray law');
const {
  foamPass, monahanFactor, MONAHAN_REF_U10, MONAHAN_P,
} = await import('../../src/ocean/foam.js');
const uMon = () => foamPass.u.uMonahan.value;
/* normalization anchor: the reference wind maps to 1.0 (default look kept) */
check('monahanFactor(ref U10=11) = 1.0', Math.abs(monahanFactor(MONAHAN_REF_U10) - 1.0) < 1e-12,
  `f(11)=${monahanFactor(MONAHAN_REF_U10)}`);
check('exponent matches the law (3.41)', MONAHAN_P === 3.41);
check('production follows W(U10)/W(ref): f(20)≈7.68',
  Math.abs(monahanFactor(20) - Math.pow(20 / MONAHAN_REF_U10, 3.41)) < 1e-9 &&
  Math.abs(monahanFactor(20) - 7.681) < 0.02, `f(20)=${monahanFactor(20).toFixed(3)}`);
check('onset gate: f(5) < 0.1, f(6) > 0.1',
  monahanFactor(5) < 0.1 && monahanFactor(6) > 0.1,
  `f(5)=${monahanFactor(5).toFixed(3)} f(6)=${monahanFactor(6).toFixed(3)}`);
/* live uniform tracks the wind through the sim (stepFoam) */
check('live uMonahan ≈ 1.0 at default U10=11', Math.abs(uMon() - 1.0) < 1e-6, 'uMon=' + uMon());
P.windSpeed = 20.0; frames(12);
check('uMonahan rises with wind (U10=20 → ≈7.68)',
  Math.abs(uMon() - monahanFactor(20)) < 1e-6, `uMon=${uMon().toFixed(3)}`);
P.windSpeed = 5.0; frames(12);
check('uMonahan near-off in light wind (U10=5 → <0.1)', uMon() < 0.1, `uMon=${uMon().toFixed(3)}`);
P.windSpeed = 11.0;
clearFrameErrors();
frames(5);
check('restored to 1.0, frames clean', Math.abs(uMon() - 1.0) < 1e-6 && frameErrors.length === 0,
  `uMon=${uMon().toFixed(3)} ${frameErrors[0] && String(frameErrors[0].message)}`);

console.log(checks + ' checks, ' + (failures ? failures + ' FAILURE(S)' : 'all pass'));
process.exit(failures ? 1 : 0);
