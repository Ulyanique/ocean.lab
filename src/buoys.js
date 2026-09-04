/* ══════════════════════════════════════════════════════════════════════
   BUOYS — GPU buoyancy: anchored, displaced and tilted by the wave field
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { CASC_L } from './config.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY } from './shaders/chunks.js';
import { irradRT, specRT, IBL_GAIN } from './app/ibl.js';

const BUOY_ANCHORS = [
  [ 335,   70], [-300,  215], [ 130, -430],
  [-470, -175], [ 545,  360], [ -70,  735]
];
const buoyGeo = new THREE.SphereGeometry(1.35, 28, 20);

export const buoyMeshes = BUOY_ANCHORS.map((a, i) => {
  const m = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: mix2(SKY_U, {
      uCamPos:{ value: new THREE.Vector3() }, uSunColor:{ value: SUN.color },
      uAnchor:{ value: new THREE.Vector2(a[0], a[1]) },
      uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
      uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
      uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
      uTint:{ value: new THREE.Color(i % 2 ? 0xd8492f : 0xe8b83a) },
      /* IBL (app/ibl.js): normal-dependent sky irradiance + env spec */
      uIrrad:{ value: irradRT.texture }, uIrradSpec:{ value: specRT.texture },
      uIrradK:{ value: IBL_GAIN }
    }),
    vertexShader: `${GL_HEAD}
in vec3 position; in vec3 normal;
uniform mat4 modelViewMatrix, projectionMatrix, viewMatrix;
uniform sampler2D uD0,uD1,uD2,uV0,uV1,uV2;
uniform vec2 uAnchor;
uniform float uL0,uL1,uL2;
out vec3 vW; out vec3 vN; out vec3 vL;
void main(){
  vec2 p = uAnchor;
  for (int i = 0; i < 3; i++){
    vec3 d = texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
    p = uAnchor - d.xz;
  }
  vec3 disp = texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
  vec4 dv = texture(uV0, p/uL0) + texture(uV1, p/uL1) + texture(uV2, p/uL2);
  vec3 up = normalize(vec3(-dv.x/(1.0 + dv.z), 1.0, -dv.y/(1.0 + dv.w)));
  vec3 rt = normalize(cross(up, vec3(0.0, 0.0, 1.0)));
  vec3 fw = cross(rt, up);
  vec3 anchorPos = vec3(uAnchor.x, 0.0, uAnchor.y) + disp;
  /* Mooring cable tension physics: anchored cable restrains buoy on high wave crests */
  float waveLift = max(0.0, disp.y);
  anchorPos += vec3(-disp.x * 0.15, -waveLift * 0.22, -disp.z * 0.15);
  vec3 local = mat3(rt, up, fw)*position;
  vW = anchorPos + local + vec3(0.0, 0.35, 0.0);
  vN = normalize(mat3(rt, up, fw)*normal);
  vL = position;
  gl_Position = projectionMatrix*viewMatrix*vec4(vW, 1.0);
}`,
    fragmentShader: `${GL_HEAD}${GL_SKY}
in vec3 vW; in vec3 vN; in vec3 vL;
uniform vec3 uCamPos, uSunColor, uTint, uIrradK;
uniform samplerCube uIrrad, uIrradSpec;
layout(location=0) out vec4 oC;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  float band = step(0.18, fract(vL.y*1.1 + 0.5));
  vec3 alb = mix(vec3(0.88), uTint, band);
  if (vL.y < -0.15) alb *= 0.45;                       // waterline scuff
  float ndl = sat(dot(N, uSunDir));
  vec3 sunL = uSunColor*cloudShadow(vW.xz, uCamPos.xz);
  /* ambient = true hemisphere integral of the live sky (IBL cube) */
  vec3 amb = texture(uIrrad, N).rgb * uIrradK;
  vec3 col = alb*(sunL*ndl*0.9 + amb*0.75);
  vec3 H = normalize(uSunDir + V);
  col += sunL*pow(sat(dot(N,H)), 60.0)*0.55;
  /* environment reflection: glossy plastic shell + gelcoat clearcoat */
  vec3 R = reflect(-V, N);
  float fr = 0.04 + 0.96*pow(1.0 - sat(dot(V, N)), 5.0);
  col += texture(uIrradSpec, R).rgb * fr * 0.35;
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
  });
  const mesh = new THREE.Mesh(buoyGeo, m);
  mesh.frustumCulled = false;
  return mesh;
});
