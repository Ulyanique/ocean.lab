/* ── IBL probes: per-frame irradiance + rough-specular cubes from the
   live sky (shaders/ibl.js) ────────────────────────────────────────────
   The boat, buoys and island used a single heuristic skyAmbient sample
   for their ambient — the same value for up/horizontal/downward normals,
   with no ground bounce and no environment reflection. Here the sky is
   integrated properly into three 16×16×6 cubes every frame:

     rawRT    — sky radiance per direction (clouds included, sea bounce
                below the horizon)
     irradRT  — E(N) = ∫ max(N·L,0) L dω  (32 cosine-weighted taps)
     specRT   — prefiltered radiance for the hull/buoy environment spec

   Total cost: 18 quad draws of 16×16 — negligible against the main
   passes. The objects read one bilinear cube sample instead of two
   full Preetham evaluations, so this is also CHEAPER in the FS. */
import * as THREE from 'three';
import { P } from '../config.js';
import { renderer, camera } from '../gfx.js';
import { SKY_U, SUN, mix2 } from '../sky.js';
import { GL_HEAD } from '../shaders/head.js';
import { GL_SKY } from '../shaders/chunks.js';
import { GL_IBL_SKY, GL_IBL_IRRAD, GL_IBL_SPEC } from '../shaders/ibl.js';

export const IBL_SIZE = 16;

/* gain that maps the physically correct hemisphere integral back onto
   the brightness the scene's tone mapping was tuned for (calibrated
   against the old single-sample amb for an up-facing normal; side and
   down normals were underestimated by the old sample and read brighter
   now, which is the correct direction). */
export const IBL_GAIN = new THREE.Vector3(0.22, 0.42, 0.65);

function cubeRT(){
  return new THREE.WebGLCubeRenderTarget(IBL_SIZE, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
}
export const rawRT   = cubeRT();
export const irradRT = cubeRT();
export const specRT  = cubeRT();

const QUAD_VS = `${GL_HEAD}
in vec3 position;
out vec2 vUv;
void main(){ vUv = position.xy*0.5 + 0.5;
             gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const quadCam = new THREE.Camera();

function facePass(fs, extra){
  const u = mix2(SKY_U, extra || {});
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: QUAD_VS, fragmentShader: fs,
    uniforms: u, depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.frustumCulled = false;
  const scn = new THREE.Scene();
  scn.add(mesh);
  return {
    mat, u,
    to(rt, face){
      u.uFace.value = face;
      renderer.setRenderTarget(rt, face);
      renderer.render(scn, quadCam);
    },
  };
}
export const skyPass  = facePass(`${GL_HEAD}${GL_SKY}${GL_IBL_SKY}`, {
  uFace:{ value: 0 },
  uCamPos:{ value: new THREE.Vector3() },
  uIblView:{ value: new THREE.Matrix4() },
  uIblProj:{ value: new THREE.Matrix4() },
  uIblWater:{ value: new THREE.Vector3() },
});
export const irradPass = facePass(`${GL_HEAD}${GL_IBL_IRRAD}`, {
  uFace:{ value: 0 }, uIblRaw:{ value: null },
});
export const specPass  = facePass(`${GL_HEAD}${GL_IBL_SPEC}`, {
  uFace:{ value: 0 }, uIblRaw:{ value: null },
});

const _c = new THREE.Color();
let iblFrame = 0;

export function renderIBL(force = false){
  /* The probe is only 16², but its 32-tap convolution used 18 draw calls on
     every frame.  Sky/cloud irradiance evolves slowly; 20 Hz is temporally
     indistinguishable while removing two thirds of that driver overhead. */
  if (!force && (iblFrame++ % 3) !== 0) return;
  const cp = camera.position;
  skyPass.u.uCamPos.value.copy(cp);
  skyPass.u.uIblView.value.copy(camera.matrixWorldInverse);
  skyPass.u.uIblProj.value.copy(camera.projectionMatrix);
  /* below-horizon bounce: the sea surface scatters its tint upward,
     scaled by how much sun the water has (moonlit floor at night) */
  const day = Math.max(0, Math.min(1, SUN.dir.y * 2.5 + 0.25));
  _c.set(P.scatter).multiplyScalar(0.18 + 0.55 * day);
  skyPass.u.uIblWater.value.set(_c.r, _c.g, _c.b);
  skyPass.u.uIblWater.value.y += 0.004 * SUN.night;
  skyPass.u.uIblWater.value.b += 0.006 * SUN.night;
  irradPass.u.uIblRaw.value = rawRT.texture;
  specPass.u.uIblRaw.value = rawRT.texture;
  for (let f = 0; f < 6; f++){
    skyPass.to(rawRT, f);
    irradPass.to(irradRT, f);
    specPass.to(specRT, f);
  }
}
