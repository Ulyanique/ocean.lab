#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   WIRING CHECK — no orphaned physics modules
   ══════════════════════════════════════════════════════════════════════
   Every physics module under src/ must be imported by something that
   actually renders. This exists because of a real failure: app/precip.js
   was adopted, fully validated by a 52-check suite, and for one pass no
   renderer code imported it at all. Every test passed and the module drew
   nothing.

   A validated module that nothing imports is dead weight that *looks* like
   a feature — the most expensive kind of mistake in a competitive audit,
   because the test suite reports success.

   Rule: each listed module must be reachable from src/main.js through
   static imports. Pure-data modules with no renderer consumer are declared
   explicitly with a reason.
   ══════════════════════════════════════════════════════════════════════ */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}

/* Walk static imports from an entry point. */
function reachable(entry){
  const seen = new Set();
  const stack = [resolve(root, entry)];
  while (stack.length){
    const file = stack.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    const re = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))){
      const spec = m[1];
      if (!spec.startsWith('.')) continue;           // bare = npm package
      let p = resolve(dirname(file), spec);
      if (!existsSync(p) && existsSync(p + '.js')) p += '.js';
      stack.push(p);
    }
  }
  return seen;
}

const live = reachable('src/main.js');
const rel = [...live].map(f => relative(root, f).replace(/\\/g, '/'));

console.log('── physics modules must be reachable from the renderer');
/* Modules that must be wired, with the effect each one is responsible for. */
const MUST_BE_WIRED = [
  ['src/app/precip.js',   'rain streak density + surface frosting'],
  ['src/ocean/weather.js','coupled sea state (foam, spray, ripple energy)'],
  ['src/ocean/seafog.js', 'fog extinction from the dew-point criterion'],
  ['src/ocean/jerlov.js', 'measured water absorption'],
  ['src/shaders/hydro.js','waterplane flotation for the yacht and buoys'],
  ['src/app/exposure.js', 'measured auto-exposure']
];
for (const [mod, why] of MUST_BE_WIRED)
  check(`${mod} is imported by the renderer (${why})`, rel.includes(mod),
        'NOT REACHABLE from src/main.js — the module renders nothing');

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
