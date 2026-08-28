/* ══════════════════════════════════════════════════════════════════════
   TERRAIN — procedural island + seabed (CPU heightfield → mesh + lookup)
   with wave-derived caustics and aerial fog
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { TERRAIN_SIZE, TERRAIN_RES, CASC_L } from './config.js';
import { step } from './gfx.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY, GL_NOISE } from './shaders/chunks.js';

function h2i(x, y){
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vn(x, y){
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return h2i(xi, yi) * (1 - u) * (1 - v) + h2i(xi + 1, yi) * u * (1 - v)
       + h2i(xi, yi + 1) * (1 - u) * v   + h2i(xi + 1, yi + 1) * u * v;
}
function fbmJs(x, y, oct){
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++){ s += a * (vn(x * f, y * f) * 2 - 1); f *= 2.03; a *= 0.5; }
  return s;
}
function sstep(a, b, x){ const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

export function terrainH(x, z){
  const d = Math.hypot(x, z);
  let h = -4.0 - sstep(230, 560, d) * 8.5 - sstep(520, 1010, d) * 64.0;
  h += Math.exp(-Math.pow(d / 195.0, 2.4)) * 46.0;                                          // main cone
  h += fbmJs(x * 0.0035, z * 0.0035, 5) * 23.0 * Math.exp(-Math.pow(d / 250.0, 3.0));       // ridges
  h += Math.exp(-Math.pow((d - 425.0) / 92.0, 2.0)) * (4.2 + fbmJs(x * 0.006, z * 0.006, 3) * 3.6); // reef
  h += fbmJs(x * 0.02, z * 0.02, 4) * 1.5;                                                  // dunes
  h += fbmJs(x * 0.09, z * 0.09, 3) * 0.34;                                                 // grain
  return h;
}

step('generating island…');
const TR = TERRAIN_RES;
const heights = new Float32Array((TR + 1) * (TR + 1));
{
  const stepW = TERRAIN_SIZE / TR, half = TERRAIN_SIZE * 0.5;
  for (let j = 0; j <= TR; j++){
    const z = -half + j * stepW;
    for (let i = 0; i <= TR; i++) heights[j * (TR + 1) + i] = terrainH(-half + i * stepW, z);
  }
}
function sampleH(i, j){
  i = Math.min(TR, Math.max(0, i)); j = Math.min(TR, Math.max(0, j));
  return heights[j * (TR + 1) + i];
}

/* heightfield lookup texture (used by the water shader for shoreline + shoaling) */
const terrainTexData = new Uint16Array((TR + 1) * (TR + 1) * 4);
for (let j = 0; j <= TR; j++) for (let i = 0; i <= TR; i++){
  const o = (j * (TR + 1) + i) * 4, h = heights[j * (TR + 1) + i];
  const v = THREE.DataUtils.toHalfFloat(h);
  terrainTexData[o] = v; terrainTexData[o + 1] = v; terrainTexData[o + 2] = v;
  terrainTexData[o + 3] = THREE.DataUtils.toHalfFloat(1.0);
}
export const terrainTex = new THREE.DataTexture(terrainTexData, TR + 1, TR + 1, THREE.RGBAFormat, THREE.HalfFloatType);
terrainTex.minFilter = terrainTex.magFilter = THREE.LinearFilter;
terrainTex.wrapS = terrainTex.wrapT = THREE.ClampToEdgeWrapping;
terrainTex.needsUpdate = true;

/* terrain mesh */
step('building terrain mesh…');
const terrainGeo = new THREE.BufferGeometry();
{
  const stepW = TERRAIN_SIZE / TR, half = TERRAIN_SIZE * 0.5;
  const nv = (TR + 1) * (TR + 1);
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
  for (let j = 0; j <= TR; j++){
    for (let i = 0; i <= TR; i++){
      const o = (j * (TR + 1) + i) * 3;
      pos[o] = -half + i * stepW; pos[o + 1] = heights[j * (TR + 1) + i]; pos[o + 2] = -half + j * stepW;
      const hl = sampleH(i - 1, j), hr = sampleH(i + 1, j), hd = sampleH(i, j - 1), hu = sampleH(i, j + 1);
      const nx = (hl - hr), ny = 2.0 * stepW, nz = (hd - hu);
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      nor[o] = nx * inv; nor[o + 1] = ny * inv; nor[o + 2] = nz * inv;
    }
  }
  const idx = new Uint32Array(TR * TR * 6);
  let p = 0;
  for (let j = 0; j < TR; j++) for (let i = 0; i < TR; i++){
    const a = j * (TR + 1) + i, b = a + 1, c = a + (TR + 1), d = c + 1;
    idx[p++] = a; idx[p++] = c; idx[p++] = b;
    idx[p++] = b; idx[p++] = c; idx[p++] = d;
  }
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  terrainGeo.setAttribute('normal',   new THREE.BufferAttribute(nor, 3));
  terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  terrainGeo.computeBoundingSphere();
}

export const terrainMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.FrontSide,
  uniforms: mix2(SKY_U, {
    uCamPos:{ value: new THREE.Vector3() },
    uSunColor:{ value: SUN.color },
    uDeriv1:{ value: null }, uDeriv2:{ value: null },
    uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
    uCaustics:{ value: 1.0 }, uTime:{ value: 0 }, uFogDensity:{ value: 0.000085 }
  }),
  vertexShader: `${GL_HEAD}
in vec3 position; in vec3 normal;
uniform mat4 modelViewMatrix, projectionMatrix, modelMatrix;
out vec3 vW; out vec3 vN;
void main(){
  vW = (modelMatrix*vec4(position,1.0)).xyz;
  vN = normalize(mat3(modelMatrix)*normal);
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}${GL_NOISE}
in vec3 vW; in vec3 vN;
uniform vec3  uCamPos, uSunColor;
uniform sampler2D uDeriv1, uDeriv2;
uniform float uL1, uL2, uCaustics, uTime, uFogDensity;
layout(location=0) out vec4 oC;

vec2 slopeAt(vec2 p){
  return texture(uDeriv1, p/uL1).xy + texture(uDeriv2, p/uL2).xy;
}
// caustics = inverse Jacobian of the refracted-ray mapping through the FFT surface
float causticTerm(vec3 wp){
  float depth = max(-wp.y, 0.0);
  vec3  sd = uSunDir;
  vec2  p  = wp.xz + sd.xz/max(sd.y, 0.18)*depth;
  float e  = 0.4;
  vec2 s0 = slopeAt(p);
  vec2 sx = slopeAt(p + vec2(e, 0.0));
  vec2 sz = slopeAt(p + vec2(0.0, e));
  float axx = (sx.x - s0.x)/e, azz = (sz.y - s0.y)/e;
  float axz = (sz.x - s0.x)/e, azx = (sx.y - s0.y)/e;
  float d = min(depth, 26.0)*0.25;
  float J = (1.0 + d*axx)*(1.0 + d*azz) - d*d*axz*azx;
  return 1.0/max(abs(J), 0.05);
}

void main(){
  vec3 N = normalize(vN);
  float dn = fbm(vW.xz*0.55, 4) - fbm(vW.xz*0.55 + vec2(0.7), 4);
  N = normalize(N + vec3(dn, 0.0, -dn)*0.28);

  float slope = 1.0 - sat(N.y);
  float wet   = 1.0 - smoothstep(-0.4, 2.2, vW.y);

  vec3 sand    = vec3(0.78, 0.70, 0.55)*(0.85 + 0.30*fbm(vW.xz*0.11, 4));
  vec3 wetSand = vec3(0.40, 0.35, 0.28);
  vec3 rock    = vec3(0.30, 0.29, 0.28)*(0.7 + 0.6*fbm(vW.xz*0.06, 4));
  vec3 grass   = vec3(0.20, 0.27, 0.14)*(0.7 + 0.6*fbm(vW.xz*0.09, 3));

  vec3 alb = mix(sand, wetSand, wet*0.75);
  alb = mix(alb, rock,  smoothstep(0.22, 0.52, slope));
  alb = mix(alb, grass, smoothstep(9.0, 17.0, vW.y)*(1.0 - smoothstep(0.30, 0.62, slope)));

  vec3 sunL   = uSunColor;
  float ndl   = sat(dot(N, uSunDir));
  vec3  amb   = skyRadiance(vec3(0.0,1.0,0.0))*0.9 + skyRadiance(normalize(N + vec3(0.0,0.6,0.0)))*0.4;
  vec3  col   = alb*(sunL*ndl + amb*(0.45 + 0.55*sat(N.y)));

  if (vW.y < 0.0){
    float depth = -vW.y;
    float c = causticTerm(vW);
    float shape = pow(smoothstep(0.85, 2.5, c), 1.35);
    float atten = exp(-depth*0.055)*sat(uSunDir.y*3.0);
    col += alb*sunL*shape*uCaustics*atten*2.4;
    col *= mix(1.0, 0.55, sat(depth/45.0));   // ambient occlusion with depth
  }

  vec3 v = vW - uCamPos;
  float dist = length(v);
  float f = 1.0 - exp(-dist*dist*uFogDensity*uFogDensity);
  col = mix(col, skyRadiance(normalize(v)), sat(f)*step(0.0, vW.y + 0.5));
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
});
export const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
