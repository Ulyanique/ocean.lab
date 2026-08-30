/* ── IBL probe passes (app/ibl.js drives them) ──────────────────────────
   Three small (16×16×6) cube passes built per frame from the live sky:
   1. raw radiance face  — skyAmbient (or skyAmbientC + volumetric cloud
      buffer when that backend is active) plus a below-horizon water
      bounce, so hull bottoms see the sea instead of an extrapolated sky;
   2. irradiance         — cosine-weighted hemisphere integral of (1)
      around each texel's direction: the physically correct diffuse
      ambient for an arbitrary surface normal;
   3. rough specular     — a 5-tap angular prefilter of (1) for the
      hull/buoy environment reflection. */

/* fibonacci-hemisphere samples around +Y with cosθ weights (Σw = 1),
   generated at import time — enough taps for a smooth sky (the variance
   comes from the cloud deck, which the prefilter averages anyway).
   Emitted as UNROLLED tap lines: GLSL ES 3.00 (WebGL2) has no array
   initializers in any scope, so a const vec4[32] lookup table would not
   compile — the directions/weights are folded straight into the code. */
function iblIrradTaps(n = 32){
  const GA = Math.PI * (3 - Math.sqrt(5));
  const rows = [];
  let wsum = 0;
  for (let i = 0; i < n; i++){
    const z  = 1 - (i + 0.5) / n;
    const r  = Math.sqrt(Math.max(0, 1 - z * z));
    const ph = GA * i;
    rows.push([ r * Math.cos(ph), r * Math.sin(ph), z, z ]);
    wsum += z;
  }
  const f = (v) => (v < 0 ? `(${v.toFixed(6)})` : v.toFixed(6));
  return rows.map(([x, y, z, w]) =>
    `acc += texture(uIblRaw, t*${f(x)} + b*${f(y)} + N*${f(z)}).rgb * ${(w / wsum).toFixed(6)};`).join('\n  ');
}

export const GL_IBL_FACE_DIRS = `
/* standard cubemap face → direction (OpenGL layout, matches the
   samplerCube sampling convention — texels round-trip losslessly) */
vec3 iblFaceDir(int f, vec2 uv){
  vec2 p = uv*2.0 - 1.0;
  if (f == 0) return normalize(vec3( 1.0, -p.y, -p.x));
  if (f == 1) return normalize(vec3(-1.0, -p.y,  p.x));
  if (f == 2) return normalize(vec3( p.x,  1.0,  p.y));
  if (f == 3) return normalize(vec3( p.x, -1.0, -p.y));
  if (f == 4) return normalize(vec3( p.x, -p.y,  1.0));
  return           normalize(vec3(-p.x, -p.y, -1.0));
}`;

export const GL_IBL_SKY = `
in vec2 vUv;
uniform int   uFace;
uniform vec3  uCamPos;
uniform mat4  uIblView, uIblProj;
uniform vec3  uIblWater;
${GL_IBL_FACE_DIRS}
layout(location=0) out vec4 oC;
void main(){
  vec3 dir = iblFaceDir(uFace, vUv);
  vec3 c;
  if (uCloudMode > 0.5){
    /* clear-sky base; the volumetric deck is a SCREEN-SPACE buffer, so
       it is composited only where this direction projects inside the
       current frustum (same composite as the dome). Directions outside
       fall back to the analytic sky — for a boat near screen centre
       that is a tiny fraction of the hemisphere. */
    c = skyAmbientC(dir, 0.0);
    /* Directions outside the camera frustum cannot sample the screen-space
       volume, but overcast still has to dim the full lighting hemisphere. */
    c *= mix(1.0, 0.22, smoothstep(0.72, 0.99, uCloudCover));
    vec4 sp = uIblProj * uIblView * vec4(uCamPos + dir, 1.0);
    if (sp.w > 0.0){
      vec2 ndc = sp.xy / sp.w;
      if (abs(ndc.x) <= 1.0 && abs(ndc.y) <= 1.0){
        vec2 suv = ndc*0.5 + 0.5;
        vec4 cb = texture(uClouds, suv);
        c = cb.rgb + c * cb.a;
      }
    }
  } else {
    c = skyAmbient(dir);    /* off-frustum analytic cloud approximation */
  }
  /* below the horizon it is the sea, not the sky: the JS side passes a
     scatter-tinted water bounce scaled by sun visibility */
  c = mix(c, uIblWater, smoothstep(0.0, -0.15, dir.y));
  oC = vec4(c, 1.0);
}`;

export const GL_IBL_IRRAD = `
in vec2 vUv;
uniform int   uFace;
uniform samplerCube uIblRaw;
${GL_IBL_FACE_DIRS}
layout(location=0) out vec4 oC;
void main(){
  /* diffuse irradiance E(N) = ∫ max(N·L,0) L(L) dω via a cosine-
     weighted hemisphere around the texel direction N — 32 fibonacci
     taps, unrolled (GLSL ES 3.00 has no array initializers) */
  vec3 N = iblFaceDir(uFace, vUv);
  vec3 t = normalize(cross(abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), N));
  vec3 b = cross(N, t);
  vec3 acc = vec3(0.0);
  ${iblIrradTaps(32)}
  oC = vec4(acc, 1.0);
}`;

export const GL_IBL_SPEC = `
in vec2 vUv;
uniform int   uFace;
uniform samplerCube uIblRaw;
${GL_IBL_FACE_DIRS}
layout(location=0) out vec4 oC;
void main(){
  /* 5-tap angular box blur of the raw radiance = prefiltered rough
     specular probe (one roughness level — these are matte painted
     surfaces, so a single blur is enough). Taps are direction-based,
     so there are no face-boundary seams. */
  float px = 1.0 / 16.0;
  vec3 acc = texture(uIblRaw, iblFaceDir(uFace, vUv)).rgb * 0.4;
  acc += texture(uIblRaw, iblFaceDir(uFace, vUv + vec2( px,  0.0))).rgb * 0.15;
  acc += texture(uIblRaw, iblFaceDir(uFace, vUv - vec2( px,  0.0))).rgb * 0.15;
  acc += texture(uIblRaw, iblFaceDir(uFace, vUv + vec2( 0.0, px))).rgb * 0.15;
  acc += texture(uIblRaw, iblFaceDir(uFace, vUv - vec2( 0.0, px))).rgb * 0.15;
  oC = vec4(acc, 1.0);
}`;
