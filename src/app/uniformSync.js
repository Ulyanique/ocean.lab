/* ── per-frame parameter → uniform sync ──────────────────────────────── */
import * as THREE from 'three';
import { P, F, Q, CASC } from '../config.js';
import { camera } from '../gfx.js';
import { refreshSkyUniforms, skyMat } from '../sky.js';
import { terrainMat } from '../terrain.js';
import { buoyMeshes } from '../buoys.js';
import { rippleTexture, ripCenter, ripplesActive } from '../ocean/ripples.js';
import { oceanU, oceanMat } from '../ocean/surface.js';
import { raysPrePass, finalPass } from '../post.js';

const _c = new THREE.Color();

export function syncUniforms(t){
  refreshSkyUniforms(!F.sky, P.cloudCover, t);
  const cp = camera.position;
  skyMat.uniforms.uCamPos.value.copy(cp);
  if (F.island){
    terrainMat.uniforms.uCamPos.value.copy(cp);
    terrainMat.uniforms.uTime.value = t;
    terrainMat.uniforms.uCaustics.value = F.caustics ? 1.0 : 0.0;
  }
  oceanU.uCamPos.value.copy(cp);
  oceanU.uTime.value = t;
  if (F.buoys) buoyMeshes.forEach(m => m.material.uniforms.uCamPos.value.copy(cp));

  const inv = 1.0 / Math.max(0.15, P.clarity);
  oceanU.uAbsorb.value.set(P.absorbR * inv, P.absorbG * inv, P.absorbB * inv);
  _c.set(P.scatter);   oceanU.uScatter.value.set(_c.r, _c.g, _c.b);
  _c.set(P.sss);       oceanU.uSSSColor.value.set(_c.r, _c.g, _c.b);
  oceanU.uSSSStrength.value = F.sss ? P.sssStrength : 0.0;
  oceanU.uFoamAmount.value  = F.foam ? P.foamAmount : 0.0;
  oceanU.uShoreWidth.value  = P.shoreWidth;
  oceanU.uSurf.value        = F.island ? P.surf : 0.0;
  oceanU.uRefract.value     = P.refract;
  oceanU.uUseRefract.value  = F.refraction ? 1.0 : 0.0;
  oceanU.uSSR.value         = F.ssr ? 1.0 : 0.0;
  oceanU.uSSRSteps.value    = Q.ssrSteps | 0;
  oceanU.uCasc.value        = Math.max(1, Math.min(CASC, Q.cascades | 0));
  oceanU.uGlitter.value     = F.glitter ? P.glitter : 0.0;
  oceanU.uIsland.value      = F.island ? 1.0 : 0.0;
  oceanU.uRippleAmp.value   = P.rippleAmp;
  /* ripple sampling also sleeps when the field has decayed to zero */
  oceanU.uUseRip.value      = F.ripples && ripplesActive() ? 1.0 : 0.0;
  oceanU.uRip.value         = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);
  oceanMat.wireframe        = P.wire;

  _c.set(P.scatter);
  finalPass.u.uUWColor.value.set(_c.r * 0.30, _c.g * 0.30, _c.b * 0.30);
  finalPass.u.uUWDensity.value = 0.030 * inv;
  finalPass.u.uExposure.value  = P.exposure;
  finalPass.u.uBloomStr.value  = F.bloom ? P.bloom : 0.0;
  finalPass.u.uVignette.value  = F.vignette ? 0.34 : 0.0;
  finalPass.u.uGrain.value     = F.vignette ? 1.0 : 0.0;
  finalPass.u.uTime.value      = t;
  /* keep the ray tint bright even for murky scatter colours */
  raysPrePass.u.uTint.value.set(0.35 + _c.r * 1.2, 0.45 + _c.g * 1.2, 0.50 + _c.b * 1.2);
  raysPrePass.u.uStrength.value = P.godRays;
}
