/* Reconstructs the exact GLSL source the ocean material compiles,
   so a compiler error's line number can be located. */
import { readFileSync } from 'node:fs';

const chunks = await import('../src/shaders/chunks.js');
const surfSrc = readFileSync(new URL('../src/ocean/surface.js', import.meta.url), 'utf8');
const marker = 'fragmentShader: ';
const start = surfSrc.indexOf(marker) + marker.length; // points at the opening backtick
const end = surfSrc.indexOf('`', start + 1);
if (end < start + 1) throw new Error('fragmentShader literal not found');
let body = surfSrc.slice(start + 1, end);
for (const [k, v] of Object.entries(chunks)) {
  body = body.split('${' + k + '}').join(v);
}
const full = '#version 300 es\n' + body;
const lines = full.split('\n');
console.log('total lines:', lines.length);
const want = Number(process.argv[2] || 379);
console.log('──── around line ' + want + ' ────');
for (let i = Math.max(0, want - 12); i < Math.min(lines.length, want + 6); i++) {
  console.log(String(i + 1).padStart(4) + (i + 1 === want ? ' >>> ' : '     ') + lines[i]);
}
