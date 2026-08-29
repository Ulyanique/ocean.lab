/* ── 1×1 GPU water-height probe (async readback, RGBA8-encoded) ──────── */
import * as THREE from 'three';
import { CASC, CASC_L } from '../config.js';
import { makePass, renderer } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';
import { resRT } from './rt.js';

const probeRT = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
  minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  depthBuffer: false, stencilBuffer: false });

export const probePass = makePass(`${GL_HEAD}
uniform sampler2D uD0, uD1, uD2;
uniform vec2  uPos;
uniform float uL0, uL1, uL2;
layout(location=0) out vec4 oC;
vec3 D(vec2 p){
  return texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
}
void main(){
  vec2 p = uPos;
  for (int i = 0; i < 4; i++) p = uPos - D(p).xz;   // invert horizontal displacement
  float h = D(p).y;
  float v = sat((h + 40.0)/80.0)*65535.0;
  float hi = floor(v/256.0);
  oC = vec4(hi/255.0, (v - hi*256.0)/255.0, 0.0, 1.0);
}`, { uD0:{value:null}, uD1:{value:null}, uD2:{value:null},
      uPos:{value:new THREE.Vector2()}, uL0:{value:CASC_L[0]}, uL1:{value:CASC_L[1]}, uL2:{value:CASC_L[2]} });

for (let c = 0; c < CASC; c++) probePass.u['uD' + c].value = resRT[c].textures[0];

const probeBuf = new Uint8Array(4);
let probeValue = 0, probePending = false;
const hasAsync = typeof renderer.readRenderTargetPixelsAsync === 'function';

/* renders the 1×1 probe and reads it back without stalling the pipeline;
   returns the latest completed value (sync fallback when unavailable). */
export function probeHeight(x, z){
  probePass.u.uPos.value.set(x, z);
  probePass.to(probeRT);
  if (hasAsync){
    if (!probePending){
      probePending = true;
      renderer.readRenderTargetPixelsAsync(probeRT, 0, 0, 1, 1, probeBuf)
        .then(() => {
          probeValue = ((probeBuf[0] * 256 + probeBuf[1]) / 65535.0) * 80.0 - 40.0;
          probePending = false;
        })
        .catch(() => { probePending = false; });
    }
    return probeValue;
  }
  try {
    renderer.readRenderTargetPixels(probeRT, 0, 0, 1, 1, probeBuf);
    probeValue = ((probeBuf[0] * 256 + probeBuf[1]) / 65535.0) * 80.0 - 40.0;
  } catch (e){ /* keep previous */ }
  return probeValue;
}
