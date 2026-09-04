#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   BACKTICK-IN-SHADER CHECK — pure text lint, runs BEFORE anything imports
   ══════════════════════════════════════════════════════════════════════
   GLSL bodies live inside JS template literals. A backtick written in a
   shader comment closes the literal and breaks the whole module with a
   SyntaxError. I have done this twice (a `up` in post.js, a range test in
   surface.js), and both times the only signal was scenario A reporting
   "app modules import cleanly — SyntaxError", which does not say why.

   This cannot live in the harness: a stray backtick makes the module
   unimportable, so the harness dies at startup before any check runs. It
   has to be a text lint over the source.
   ══════════════════════════════════════════════════════════════════════ */
import { readFileSync, existsSync } from 'node:fs';

const FILES = [
  'src/ocean/surface.js', 'src/post.js', 'src/shaders/wake.js',
  'src/app/spray.js', 'src/app/rain.js', 'src/terrain.js',
  'src/boat.js', 'src/buoys.js', 'src/shaders/hydro.js',
  'src/shaders/clouds.js', 'src/ocean/spectrum.js', 'src/ocean/fft.js'
];

let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}

const TICK = String.fromCharCode(96);
const offenders = [];
for (const f of FILES){
  const url = new URL('../' + f, import.meta.url);
  if (!existsSync(url)) continue;
  const lines = readFileSync(url, 'utf8').split('\n');
  /* Only comments INSIDE a template literal matter — a backtick in an
     ordinary JS comment is harmless (post.js legitimately writes
     `vec3 tonemap(vec3 x)` in prose above the registry). Track the literal
     by counting unescaped backticks on non-comment lines. */
  let inGlsl = false, inBlock = false;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('/*')) inBlock = true;
    const isComment = inBlock || t.startsWith('*') || t.startsWith('//');
    const commentPart = isComment
      ? line
      : (line.includes('//') ? line.slice(line.indexOf('//')) : '');
    const codePart = isComment ? '' : line.replace(/\/\/.*$/, '');
    if (inGlsl && commentPart.includes(TICK)) offenders.push(`${f}:${i + 1}`);
    /* toggle on backticks that appear in CODE, not in prose */
    const n = (codePart.match(new RegExp(TICK, 'g')) || []).length;
    if (n % 2 === 1) inGlsl = !inGlsl;
    if (t.includes('*/')) inBlock = false;
  });
}
check('no backtick in a comment inside a shader source file',
      offenders.length === 0,
      offenders.slice(0, 6).join(', ') + (offenders.length > 6 ? ' …' : ''));

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
