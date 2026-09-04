/* Reconstructs EVERY GLSL shader source in the app (all materials and
   makePass passes, incl. tonemap variants), resolves ${chunk} and the few
   known JS-expression interpolations, and writes tools/shaders-dump.json. */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CHUNK_CACHE = {};
async function importChunks(href) {
  const mod = await import(href);
  for (const k of Object.keys(mod)) if (typeof mod[k] === 'string') CHUNK_CACHE[k] = mod[k];
}
const U = (p) => new URL(p, import.meta.url).href;
await importChunks(U('../src/shaders/chunks.js'));
for (const f of ['head.js','dispersion.js','depth.js','noise.js','ripple.js','wake.js','surf.js','hydro.js','tonemap.js','clouds.js','ibl.js'])
  await importChunks(U('../src/shaders/' + f));
for (const f of ['uniforms.js','clouds.js','night.js','core.js'])
  await importChunks(U('../src/shaders/sky/' + f));

/* JS expressions used inside shader templates that the static pass must
   pre-evaluate (values read from the source files themselves). */
const spraySrc = readFileSync(fileURLToPath(U('../src/app/spray.js')), 'utf8');
const sprayN = Number(/SPRAY_N = (\d+)/.exec(spraySrc)[1]);
const gerstnerSrc = readFileSync(fileURLToPath(U('../src/ocean/gerstner.js')), 'utf8');
const ripplesSrc = readFileSync(fileURLToPath(U('../src/ocean/ripples.js')), 'utf8');
const knownExpr = {
  'SPRAY_N - SPRAY_N / 8': String(sprayN - sprayN / 8),
  'K': (/const K = (\d+)/.exec(gerstnerSrc) || [])[1],
  'MAX_DROPS': (/const MAX_DROPS = (\d+)/.exec(ripplesSrc) || [])[1],
};

const tonemap = await import(U('../src/shaders/tonemap.js'));
const tonemapVariants = Object.keys(tonemap.TONEMAP_GLSL);

function walk(d, out) {
  for (const f of readdirSync(d)) {
    if (f === 'shaders') continue; // chunk modules: evaluated forms live in CHUNK_CACHE
    const p = d + '/' + f;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (f.endsWith('.js')) out.push(p);
  }
  return out;
}
const files = walk(new URL('../src', import.meta.url).pathname, []);

const dump = [];
function addShadersFrom(srcText, file, tag) {
  // every template literal that looks like a GLSL stage
  let pos = 0;
  while (true) {
    const open = srcText.indexOf('`', pos);
    if (open < 0) break;
    // find the matching close (no nested backticks in these sources)
    let close = open + 1, depth = 0, expr = false;
    while (close < srcText.length) {
      const ch = srcText[close];
      if (ch === '\\') { close += 2; continue; }
      if (ch === '$' && srcText[close + 1] === '{') { expr = true; close += 2; depth = 1; }
      else if (depth > 0) {
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) close++; }
        else close++;
      } else if (ch === '`') break;
      else close++;
    }
    if (close >= srcText.length) break;
    const body = srcText.slice(open + 1, close);
    pos = close + 1;
    let full = '#version 300 es\n' + body;
    const unresolved = new Set();
    // expression interpolations first
    full = full.replace(/\$\{([^}]+)\}/g, (_, e) => {
      const key = e.trim();
      if (knownExpr[key] !== undefined) return knownExpr[key];
      if (key === 'tonemapGLSL(tonemapId)') return '@@TONEMAP@@';
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return '${' + key + '}'; // chunk → resolved below
      unresolved.add(key);
      return '';
    });
    // chunk identifiers
    for (const [id, val] of Object.entries(CHUNK_CACHE))
      full = full.split('${' + id + '}').join(val);
    for (const m of full.matchAll(/\$\{([^}]+)\}/g)) unresolved.add(m[1].trim());
    if (!full.includes('void main')) continue; // filter AFTER chunk inlining
    let entries = [{ kind: guessKind(full), source: full }];
    if (full.includes('@@TONEMAP@@')) {
      entries = tonemapVariants.map(id => ({
        kind: guessKind(full),
        source: full.replace('@@TONEMAP@@', tonemap.TONEMAP_GLSL[id]),
        tag: tag + ' [tonemap:' + id + ']',
      }));
    }
    for (const e of entries) {
      dump.push({
        file: file.replace(/^.*ocean\.lab\//, ''),
        kind: e.kind,
        tag: e.tag || tag,
        lines: e.source.split('\n').length,
        unresolved: [...unresolved],
        source: e.source,
      });
    }
  }
}
function guessKind(s) {
  if (/gl_Position/.test(s)) return 'vertexShader';
  return 'fragmentShader';
}

const seen = new Set();
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const tag = file.replace(/^.*ocean\.lab\//, '');
  addShadersFrom(src, file, tag);
}
// de-duplicate identical sources (shared chunks captured twice)
const uniq = new Map();
for (const d of dump) {
  const k = d.kind + '|' + d.source.length + '|' + d.source.slice(0, 80) + '|' + d.tag;
  if (!uniq.has(k)) uniq.set(k, d);
}
const out = [...uniq.values()];
console.log('shaders reconstructed:', out.length);
const bad = out.filter(d => d.unresolved.length);
for (const d of bad) console.log('  UNRESOLVED ' + d.tag + ': ' + d.unresolved.join(', '));
writeFileSync(new URL('./shaders-dump.json', import.meta.url), JSON.stringify(out));
console.log('→ tools/shaders-dump.json');
