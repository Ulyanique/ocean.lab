/* ══════════════════════════════════════════════════════════════════════
   OCEAN SURFACE — camera-centred exponential radial grid to the horizon.
   FFT cascades + interactive ripple field, SSR, GGX glitter, SSS,
   refraction/absorption, Snell's window from below.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { OCEAN_RINGS, OCEAN_SEGS, OCEAN_RMIN, OCEAN_RMAX, CASC_L, TERRAIN_SIZE, RIP_SIZE } from '../config.js';
import { camera, step } from '../gfx.js';
import { SKY_U, SUN, mix2 } from '../sky.js';
import { terrainTex } from '../terrain.js';
import { GL_HEAD, GL_SKY, GL_NOISE, GL_DEPTH, GL_RIPPLE } from '../shaders/chunks.js';

step('building ocean grid…');
const oceanGeo = new THREE.BufferGeometry();
{
  const rings = OCEAN_RINGS, segs = OCEAN_SEGS;
  const growth = Math.pow(OCEAN_RMAX / OCEAN_RMIN, 1 / rings);
  const nv = (rings + 1) * segs + 1;
  const pos = new Float32Array(nv * 3);
  let p = 3;                                   // vertex 0 = centre (0,0,0)
  for (let i = 0; i <= rings; i++){
    const r = OCEAN_RMIN * Math.pow(growth, i);
    for (let j = 0; j < segs; j++){
      const a = j / segs * Math.PI * 2;
      pos[p++] = Math.cos(a) * r; pos[p++] = 0; pos[p++] = Math.sin(a) * r;
    }
  }
  const idx = new Uint32Array(segs * 3 + rings * segs * 6);
  let q = 0;
  for (let j = 0; j < segs; j++){ idx[q++] = 0; idx[q++] = 1 + ((j + 1) % segs); idx[q++] = 1 + j; }
  for (let i = 0; i < rings; i++){
    const a0 = 1 + i * segs, a1 = 1 + (i + 1) * segs;
    for (let j = 0; j < segs; j++){
      const jn = (j + 1) % segs;
      idx[q++] = a0 + j; idx[q++] = a1 + jn; idx[q++] = a1 + j;
      idx[q++] = a0 + j; idx[q++] = a0 + jn; idx[q++] = a1 + jn;
    }
  }
  oceanGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  oceanGeo.setIndex(new THREE.BufferAttribute(idx, 1));
}

export const oceanU = mix2(SKY_U, {
  uCamPos:{ value: new THREE.Vector3() },
  uSunColor:{ value: SUN.color },
  uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
  uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
  uF0:{ value: null }, uF1:{ value: null }, uF2:{ value: null },
  uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
  uTerrain:{ value: terrainTex }, uTerrainSize:{ value: TERRAIN_SIZE },
  uSceneColor:{ value: null }, uSceneDepth:{ value: null },
  uResolution:{ value: new THREE.Vector2(1, 1) },
  uNear:{ value: camera.near }, uFar:{ value: camera.far },
  uTime:{ value: 0 },
  uAbsorb:{ value: new THREE.Vector3(0.34, 0.085, 0.048) },
  uScatter:{ value: new THREE.Vector3(0.06, 0.37, 0.42) },
  uSSSColor:{ value: new THREE.Vector3(0.18, 0.75, 0.63) },
  uFoamColor:{ value: new THREE.Vector3(0.92, 0.96, 0.98) },
  uSSSStrength:{ value: 1.5 }, uFoamAmount:{ value: 0.9 }, uShoreWidth:{ value: 2.6 },
  uRefract:{ value: 0.55 }, uSSR:{ value: 1.0 }, uUnderwater:{ value: 0.0 },
  uFogDensity:{ value: 0.000085 }, uGlitter:{ value: 1.0 },
  /* interactive ripple field */
  uRip:{ value: null }, uRipCenter:{ value: new THREE.Vector2() },
  uRipSize:{ value: RIP_SIZE }, uRippleAmp:{ value: 1.0 }
});

export const oceanMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: oceanU,
  vertexShader: `${GL_HEAD}${GL_RIPPLE}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
uniform sampler2D uD0, uD1, uD2, uTerrain;
uniform float uL0, uL1, uL2, uTerrainSize;
out vec3 vW; out vec3 vDisp; out float vDist; out float vShoal; out float vViewZ;
float bedAt(vec2 p){
  vec2 uv = p/uTerrainSize + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -400.0;
  return textureLod(uTerrain, uv, 0.0).r;
}
void main(){
  vec3 p = vec3(position.x + uCamPos.x, 0.0, position.z + uCamPos.z);
  float d = length(position.xz);
  float w0 = 1.0 - smoothstep(6000.0, 15000.0, d);
  float w1 = 1.0 - smoothstep(3000.0, 11000.0, d);
  float w2 = 1.0 - smoothstep( 300.0,  1600.0, d);
  vec3 disp = textureLod(uD0, p.xz/uL0, 0.0).xyz*w0
            + textureLod(uD1, p.xz/uL1, 0.0).xyz*w1
            + textureLod(uD2, p.xz/uL2, 0.0).xyz*w2;
  float bed   = bedAt(p.xz);
  float shoal = smoothstep(0.0, 9.0, -bed);
  disp.xz *= mix(0.12, 1.0, shoal);
  disp.y  *= mix(0.20, 1.0, shoal);
  /* interactive ripples ride on top of the spectral field */
  disp.y += rippleAt(p.xz).x;
  p += disp;
  vW = p; vDisp = disp; vShoal = shoal; vDist = d;
  vec4 mv = viewMatrix*vec4(p, 1.0);
  vViewZ = -mv.z;
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}${GL_NOISE}${GL_DEPTH}${GL_RIPPLE}
in vec3 vW; in vec3 vDisp; in float vDist; in float vShoal; in float vViewZ;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos, uSunColor, uAbsorb, uScatter, uSSSColor, uFoamColor;
uniform sampler2D uV0,uV1,uV2,uF0,uF1,uF2,uSceneColor,uSceneDepth,uTerrain;
uniform float uL0,uL1,uL2,uTerrainSize,uTime,uFoamAmount,uShoreWidth,
              uSSSStrength,uRefract,uSSR,uUnderwater,uFogDensity,uGlitter;
uniform vec2 uResolution;
layout(location=0) out vec4 oC;

float bedAt(vec2 p){
  vec2 uv = p/uTerrainSize + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -400.0;
  return texture(uTerrain, uv).r;
}

void main(){
  vec3  toEye = uCamPos - vW;
  float dist  = length(toEye);
  vec3  V     = toEye/max(dist, 1e-4);

  /* ---- surface normal from the cascade slope fields ------------------ */
  float n1 = 1.0 - smoothstep(2500.0, 9000.0, dist);
  float n2 = 1.0 - smoothstep( 260.0, 1500.0, dist);
  vec4 dv = texture(uV0, vW.xz/uL0)
          + texture(uV1, vW.xz/uL1)*n1
          + texture(uV2, vW.xz/uL2)*n2;
  float sn = mix(0.22, 1.0, vShoal);
  /* ripple gradient perturbs the slope near the camera */
  vec4 rip = rippleAt(vW.xz);
  float rw = (1.0 - smoothstep(30.0, 90.0, dist));
  vec3 N = normalize(vec3(-(dv.x*sn + rip.y*rw*1.6)/(1.0 + dv.z), 1.0,
                          -(dv.y*sn + rip.z*rw*1.6)/(1.0 + dv.w)));
  float facing = dot(V, N);

  /* microfacet roughness rises as we lose cascades to distance --------- */
  float rough = clamp(0.008 + 0.115*(1.0 - n2) + 0.075*(1.0 - n1), 0.006, 0.32);

  /* ---- foam: whitecaps (Jacobian) + ambient breakup + shoreline ------ */
  float foam = texture(uF0, vW.xz/uL0).r*0.7
             + texture(uF1, vW.xz/uL1).r*n1
             + texture(uF2, vW.xz/uL2).r*n2*0.85;
  float fn = fbm(vW.xz*0.85 + vec2(uTime*0.04, -uTime*0.03), 4);
  foam = sat(foam*uFoamAmount*(0.45 + 1.05*fn));
  float bed = bedAt(vW.xz);
  if (bed > -200.0){
    float wd = max(0.0, vW.y - bed);
    float shore = 1.0 - smoothstep(0.0, uShoreWidth, wd);
    shore *= 0.5 + 0.5*sin(wd*2.7 - uTime*1.7 + fbm(vW.xz*0.22, 3)*7.0);
    foam = sat(foam + shore*1.25);
  }
  /* splash rings whiten slightly */
  foam = sat(foam + abs(rip.x)*rw*4.5);

  /* ---- refraction, absorption, in-scattering ------------------------- */
  vec2 suv = gl_FragCoord.xy/uResolution;
  float z0 = linearZ(texture(uSceneDepth, suv).r);
  vec2 off = N.xz*uRefract*min(0.09, 3.2/max(vViewZ, 1.0));
  vec2 ruv = clamp(suv + off, vec2(0.0015), vec2(0.9985));
  float zr = linearZ(texture(uSceneDepth, ruv).r);
  if (zr < vViewZ){ ruv = suv; zr = z0; }
  float path = max(zr - vViewZ, 0.0);
  vec3 behind = texture(uSceneColor, ruv).rgb;
  vec3 T = exp(-uAbsorb*min(path, 600.0));
  vec3 inScat = uScatter*(uSunColor*0.30 + skyRadiance(vec3(0.0,1.0,0.0))*0.75);
  vec3 refracted = behind*T + inScat*(vec3(1.0) - T);

  /* ---- subsurface scattering through wave crests --------------------- */
  vec3 rd = refract(-uSunDir, N, 1.0/1.333);
  float sss = pow(sat(dot(V, -rd)), 4.0);
  sss *= sat(vDisp.y*0.5 + 0.30);
  sss *= sat(1.0 - dot(N, uSunDir))*sat(uSunDir.y*4.0);
  vec3 sssCol = uSSSColor*uSunColor*sss*uSSSStrength;

  /* ---- reflection: sky + screen-space ray march ---------------------- */
  vec3 R = reflect(-V, N);
  if (R.y < 0.0) R = normalize(vec3(R.x, -R.y*0.5, R.z));
  vec3 refl = skyRough(R, rough);

  if (uSSR > 0.5 && facing > 0.0){
    vec3 pos = vW + N*0.06;
    float sl = max(0.4, dist*0.004);
    for (int i = 0; i < 40; i++){
      pos += R*sl; sl *= 1.20;
      vec4 clip = projectionMatrix*viewMatrix*vec4(pos, 1.0);
      if (clip.w <= 0.0) break;
      vec2 up = clip.xy/clip.w*0.5 + 0.5;
      if (up.x < 0.0 || up.x > 1.0 || up.y < 0.0 || up.y > 1.0) break;
      float pz = -(viewMatrix*vec4(pos, 1.0)).z;
      float sz = linearZ(texture(uSceneDepth, up).r);
      if (sz < pz && pz - sz < sl*3.0 + 1.5){
        vec2 e = abs(up - 0.5)*2.0;
        float edge = 1.0 - sat(max(e.x, e.y)*7.0 - 6.0);
        refl = mix(refl, texture(uSceneColor, up).rgb, edge*(1.0 - sat(rough*3.0)));
        break;
      }
    }
  }

  /* ---- sun specular (GGX, widened by solar disc) --------------------- */
  float a  = max(rough, 0.013) + 0.0047; a *= a;
  vec3  H  = normalize(uSunDir + V);
  float nh = sat(dot(N, H)), nv = max(dot(N, V), 1e-3), nl = sat(dot(N, uSunDir));
  float D  = a*a/(PI*pow(nh*nh*(a*a - 1.0) + 1.0, 2.0));
  float kk = a*0.5;
  float G  = (nv/(nv*(1.0-kk)+kk))*(nl/(nl*(1.0-kk)+kk));
  float Fs = 0.02 + 0.98*pow(1.0 - sat(dot(H, V)), 5.0);
  vec3  spec = min(uSunColor*(D*G*Fs)/(4.0*nv)*uGlitter, vec3(600.0));

  /* ---- composite ----------------------------------------------------- */
  float ct = sat(nv);
  float F  = 0.02 + 0.98*pow(1.0 - ct, 5.0);
  F *= (1.0 - foam*0.85);
  vec3 col = mix(refracted + sssCol, refl, F) + spec*(1.0 - foam*0.7);

  vec3 foamLit = uFoamColor*(uSunColor*(0.30 + 0.70*sat(dot(N, uSunDir)))
               + skyRadiance(vec3(0.0,1.0,0.0))*1.25);
  col = mix(col, foamLit, foam);

  /* ---- seen from below: Snell's window + total internal reflection --- */
  if (facing < 0.0){
    vec3 Nb = -N;
    vec3 rr = refract(-V, Nb, 1.333);
    vec3 uc;
    if (dot(rr, rr) < 1e-6) uc = inScat*0.85 + behind*0.15;
    else                    uc = skyRough(normalize(rr), rough*0.5)*0.92 + inScat*0.10;
    uc = mix(uc, foamLit*0.8, foam*0.6);
    col = uc;
  }

  /* ---- horizon fog blends water into the sky ------------------------- */
  if (uUnderwater < 0.5){
    float f = 1.0 - exp(-dist*dist*uFogDensity*uFogDensity);
    col = mix(col, skyRadiance(-V), sat(f));
  }
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
});
export const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
oceanMesh.frustumCulled = false;
