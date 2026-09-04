#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   GLSL LINT — repo tool, no three.js / browser needed (runs in CI).
   ─────────────────────────────────────────────────────────────────────
   Uses @shaderfrog/glsl-parser, which does full semantic analysis
   (not just syntax): undeclared uniforms/functions, duplicate
   declarations, type errors.

   Two levels:
   • STANDALONE chunks — syntax only (cross-chunk references to
     uniforms/functions from other chunks are expected there);
   • COMPOSED units — the exact concatenation the app builds
     (GL_HEAD + chunk family). Full semantics: every "Encountered …"
     warning the parser emits is a real error, except GLSL built-ins
     and #define macros (PI) which the parser does not resolve.

   Full GLSL↔JS uniform wiring (declared in GLSL vs. passed by the
   material) is checked by the fake-GL harness in tools/harness/.
   Usage:  node tools/glsl-check.mjs     (npm run lint:glsl)
   ══════════════════════════════════════════════════════════════════════ */
import { parse } from '@shaderfrog/glsl-parser';
import { GL_HEAD } from '../src/shaders/head.js';
import { GL_DISPERSION, GL_NOISE, GL_DEPTH, GL_RIPPLE, GL_WAKE, GL_SKY } from '../src/shaders/chunks.js';
import { GL_SURF } from '../src/shaders/surf.js';
import { GL_HYDRO } from '../src/shaders/hydro.js';
import { TONEMAP_GLSL } from '../src/shaders/tonemap.js';
import { GL_SKY_UNIFORMS } from '../src/shaders/sky/uniforms.js';
import { GL_SKY_CLOUDS } from '../src/shaders/sky/clouds.js';
import { GL_SKY_NIGHT } from '../src/shaders/sky/night.js';
import { GL_SKY_CORE } from '../src/shaders/sky/core.js';
import {
  GL_CLOUD_LAYER_UNIFORMS, GL_CLOUD_UNIFORMS, GL_CLOUD_NOISE,
  GL_CLOUD_MARCH, GL_CLOUD_VOL, GL_CLOUD_SHADOW, GL_CLOUD_RESOLVE,
} from '../src/shaders/clouds.js';
import { GL_IBL_SKY, GL_IBL_IRRAD, GL_IBL_SPEC, GL_IBL_FACE_DIRS } from '../src/shaders/ibl.js';

let errors = 0;
const VER = '#version 300 es\nprecision highp float;\n';

/* GLSL built-ins + #define macros the parser cannot resolve — the only
   tolerated "Encountered undefined" warnings in composed units. */
const BUILTIN_OK = /"(PI|SUN_COS|RAY_ZENITH|MIE_ZENITH)"|gl_FragCoord|gl_FragColor|gl_PointSize|gl_FrontFacing|gl_Position|gl_PointCoord/;

function run(src, { semantic }){
  const warns = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk, enc, cb) => { warns.push(String(chunk)); if (cb) cb(); return true; };
  let err = null;
  try { parse(src, { std: 'v300' }); } catch (e) { err = e; }
  process.stderr.write = orig;
  const real = warns.join('')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !BUILTIN_OK.test(l));
  return { err, real };
}

/* ── standalone chunks: syntax only ──────────────────────────────────── */
const chunks = [
  ['shaders/head (GL_HEAD)', GL_HEAD],
  ['shaders/dispersion (GL_DISPERSION)', GL_DISPERSION],
  ['shaders/noise (GL_NOISE)', GL_NOISE],
  ['shaders/depth (GL_DEPTH)', GL_DEPTH],
  ['shaders/ripple (GL_RIPPLE)', GL_RIPPLE],
  ['shaders/wake (GL_WAKE)', GL_WAKE],
  ['shaders/surf (GL_SURF)', GL_SURF],
  ['shaders/hydro (GL_HYDRO)', GL_HYDRO],
  ['shaders/sky/uniforms', GL_SKY_UNIFORMS],
  ['shaders/sky/clouds', GL_SKY_CLOUDS],
  ['shaders/sky/night', GL_SKY_NIGHT],
  ['shaders/sky/core', GL_SKY_CORE],
  ['shaders/clouds (uniforms)', GL_CLOUD_UNIFORMS],
  ['shaders/clouds (march)', GL_CLOUD_MARCH],
  ['shaders/clouds (noise)', GL_CLOUD_NOISE],
  ['shaders/ibl (face dirs)', GL_IBL_FACE_DIRS],
];
for (const [n, s] of chunks){
  const { err } = run(VER + s, { semantic: false });
  /* semantic warnings are EXPECTED here (cross-chunk references); only
     a thrown GlslSyntaxError fails the chunk */
  if (err){
    errors++;
    console.error(`  ✗ ${n}: ${String(err.message).split('\n')[0]}`);
  } else console.log(`  ok  ${n}`);
}

/* ── composed units: full semantics ──────────────────────────────────── */
const CLOUD_ENV_TEST = GL_HEAD + GL_SKY + `
in vec2 vUv;
uniform vec3 uCamPos;
uniform int uFace;
` + GL_CLOUD_LAYER_UNIFORMS + GL_CLOUD_NOISE + GL_CLOUD_MARCH + GL_IBL_FACE_DIRS + `
layout(location=0) out vec4 oC;
void main(){
  vec3 dir = iblFaceDir(uFace, vUv);
  vec4 cb = marchCloud(uCamPos, dir, 0.5);
  oC = vec4(cb.rgb + nightSky(skyAmbientC(dir, 0.0), dir)*cb.a, 1.0);
}`;
const units = [
  ['sky dome (GL_HEAD+GL_SKY)', GL_HEAD + GL_SKY],
  ['hydro flotation (GL_HEAD+GL_HYDRO)', GL_HEAD + GL_HYDRO],
  ['clouds: volume pass', GL_HEAD + GL_CLOUD_UNIFORMS + GL_CLOUD_NOISE + GL_CLOUD_MARCH + GL_CLOUD_VOL],
  ['clouds: environment pass', CLOUD_ENV_TEST],
  ['clouds: shadow pass', GL_HEAD + GL_CLOUD_UNIFORMS + GL_CLOUD_NOISE + GL_CLOUD_SHADOW],
  ['clouds: resolve pass', GL_HEAD + GL_CLOUD_RESOLVE],
  ...Object.entries(TONEMAP_GLSL).map(([id, s]) => [`tonemap:${id}`, GL_HEAD + s]),
  ['IBL: sky face', GL_HEAD + GL_SKY + GL_IBL_SKY],
  ['IBL: irradiance', GL_HEAD + GL_IBL_IRRAD],
  ['IBL: rough spec', GL_HEAD + GL_IBL_SPEC],
];
for (const [n, s] of units){
  const { err, real } = run(s, { semantic: true });
  if (err || real.length){
    errors += 1 + real.length;
    console.error(`  ✗ ${n}: ${err ? String(err.message).split('\n')[0] : ''} ${real.map(x => '· ' + x).join(' ')}`);
  } else console.log(`  ok  ${n}`);
}

console.log(errors ? `\nGLSL lint: ${errors} error(s)` : '\nGLSL lint: 0 errors');
process.exit(errors ? 1 : 0);
