/* ══════════════════════════════════════════════════════════════════════
   SHARED GLSL CHUNKS — thin aggregator.
   Each chunk lives in its own module; this file only composes them so
   existing imports keep working:
     head.js          GL_HEAD        precision + helpers
     dispersion.js    GL_DISPERSION  gravity-capillary ω(k)
     sky/uniforms.js  sky uniform declarations
     sky/clouds.js    procedural cloud layer
     sky/night.js     stars / planets / Milky Way / moon
     sky/core.js      Preetham + simple sky + skyRough
     noise.js         GL_NOISE       value-noise fBm
     depth.js         GL_DEPTH       linear depth
     ripple.js        GL_RIPPLE      interactive ripple sampling
   ══════════════════════════════════════════════════════════════════════ */
import { GL_HEAD } from './head.js';
import { GL_DISPERSION } from './dispersion.js';
import { GL_SKY_UNIFORMS } from './sky/uniforms.js';
import { GL_SKY_CLOUDS } from './sky/clouds.js';
import { GL_SKY_NIGHT } from './sky/night.js';
import { GL_SKY_CORE } from './sky/core.js';
import { GL_NOISE } from './noise.js';
import { GL_DEPTH } from './depth.js';
import { GL_RIPPLE } from './ripple.js';
import { GL_WAKE } from './wake.js';

export { GL_HEAD, GL_DISPERSION, GL_NOISE, GL_DEPTH, GL_RIPPLE, GL_WAKE };

/* full sky: uniforms + clouds + night + core (order matters) */
export const GL_SKY = GL_SKY_UNIFORMS + GL_SKY_CLOUDS + GL_SKY_NIGHT + GL_SKY_CORE;
