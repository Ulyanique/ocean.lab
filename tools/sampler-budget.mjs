#!/usr/bin/env node
/* ── Fragment texture-unit budget guard ─────────────────────────────────
   WebGL2 only guarantees MAX_TEXTURE_IMAGE_UNITS = 16; many integrated
   GPUs and ANGLE stacks expose exactly 16. A fragment shader with more
   ACTIVE samplers fails to LINK on those devices (a black surface) while
   compiling cleanly on GPUs that expose 32 — so a software-rasterized
   (SwiftShader) browser in CI never sees the failure. This static check
   reconstructs every shader (same source as tools/glsl-dump.mjs) and
   hard-fails if any fragment shader exceeds the budget.

   "Active" here means the sampler name appears in a texture*() call, which
   is the same criterion the GLSL linker uses to keep the uniform alive
   (a declaration alone is dead-code-eliminated). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX_FRAG_TEXTURE_UNITS = 16;   // WebGL2 minimum (MAX_TEXTURE_IMAGE_UNITS)

/* Run the shared reconstruction (writes tools/shaders-dump.json). */
await import('./glsl-dump.mjs');

const dump = JSON.parse(readFileSync(new URL('./shaders-dump.json', import.meta.url), 'utf8'));

const SAMPLER_DECL = /uniform\s+(?:lowp|mediump|highp)?\s*sampler(2D|Cube|2DArray|3D)\s+([A-Za-z0-9_,\s]+);/g;
const useRe = (n) => new RegExp(
  `(texture|texelFetch|textureLod|textureGrad|textureSize|textureProj|textureOffset)\\s*\\(\\s*${n}\\b`);

let bad = 0;
for (const s of dump){
  if (s.kind !== 'fragmentShader') continue;
  const names = [];
  for (const m of s.source.matchAll(SAMPLER_DECL)) names.push(...m[2].split(',').map(x => x.trim()).filter(Boolean));
  const active = names.filter(n => useRe(n).test(s.source));
  if (active.length > MAX_FRAG_TEXTURE_UNITS){
    bad++;
    console.error(
      `✗ ${s.file}: ${active.length} active fragment samplers > MAX_TEXTURE_IMAGE_UNITS(${MAX_FRAG_TEXTURE_UNITS})` +
      `\n    ${active.join(', ')}`);
  }
}

if (bad){
  console.error(`\n${bad} fragment shader(s) exceed the ${MAX_FRAG_TEXTURE_UNITS}-unit budget.`);
  process.exit(1);
}
console.log(`sampler budget ok: all fragment shaders ≤ ${MAX_FRAG_TEXTURE_UNITS} active texture units`);
