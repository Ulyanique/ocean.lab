/* ── per-frame zenith ambient cache ─────────────────────────────────────
   skyAmbient(0,1,0) is identical for every pixel of the frame, yet the
   water shader was evaluating the full Preetham + cloud fbm for it
   twice per pixel (in-scatter tint and foam lighting). Render it ONCE
   per frame into a 1×1 texture; the surface shader reads a single
   cached texel instead. Zero visual difference — same math, same
   uniforms, evaluated once instead of millions of times. */
import { makePass, rtSmooth } from '../gfx.js';
import { SKY_U, mix2 } from '../sky.js';
import { GL_HEAD } from '../shaders/head.js';
import { GL_SKY } from '../shaders/chunks.js';

export const zenithRT = rtSmooth(1, 1, 1);
export { pass as zenithPass };                  // exposed for tests / GLSL lint

const pass = makePass(`${GL_HEAD}${GL_SKY}
layout(location=0) out vec4 oC;
void main(){
  vec3 a;
  if (uCloudMode > 0.5 && uSkyEnvReady > 0.5){
    /* Actual overhead radiance, already containing volume scatter and
       transmittance. A broad mip is the old cache's intended diffuse scale. */
    a = textureLod(uSkyEnv, vec3(0.0, 1.0, 0.0), 3.0).rgb;
  } else {
    a = skyAmbient(vec3(0.0, 1.0, 0.0));
    /* Startup/backend fallback while the six environment faces warm. */
    if (uCloudMode > 0.5){
      float directT = texture(uClShadow, vec2(0.5, 0.5)).r;
      float diffuseFloor = mix(0.42, 0.18, smoothstep(0.55, 1.0, uCloudCover));
      a *= max(directT, diffuseFloor);
    }
  }
  oC = vec4(a, 1.0);
}`, mix2(SKY_U, {}));

export function renderZenith(){
  pass.to(zenithRT);
}
