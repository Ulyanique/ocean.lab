/* ── procedural cloud layer (2-D fbm on a virtual plane) ─────────────── */
export const GL_SKY_CLOUDS = `
float chash(vec2 p){
  p = fract(p*vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x*p.y);
}
float cnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(chash(i), chash(i+vec2(1,0)), u.x),
             mix(chash(i+vec2(0,1)), chash(i+vec2(1,1)), u.x), u.y);
}
float cfbm(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a*cnoise(p); p = p*2.13 + 31.7; a *= 0.5; }
  return s;
}
/* cloud density at a point of the (dimensionless) cloud plane — shared
   by the sky dome and by cloudShadow() on the water/terrain below */
float cloudDens(vec2 cp){
  vec2 cuv = cp*1.15 + vec2(uCloudTime*0.020, uCloudTime*0.012);
  float f  = cfbm(cuv) + 0.30*cnoise(cp*4.1 - vec2(uCloudTime*0.05));
  float th = 1.02 - uCloudCover*0.92;
  return smoothstep(th, th + 0.34, f);
}
/* sun attenuation under the cloud deck: project the surface point up
   the TRUE sun ray onto the same virtual plane (height ~1200 m) the sky
   uses, sample the same density field. Multiplies every direct-sun term
   → drifting dark patches on the sea, THE telltale of a live ocean. */
float cloudShadow(vec2 wpxz, vec2 camxz){
  if (uCloudCover < 0.004) return 1.0;
  float sy = max(uSunTrue.y, 0.10);
  vec2 cp = (wpxz - camxz + uSunTrue.xz/sy*1200.0)/1200.0;
  float d = cloudDens(cp);
  /* penumbra soft, never fully black (ambient skylight remains) */
  return 1.0 - d*0.62*sat(uSunTrue.y*5.0 + 0.25);
}
vec3 applyClouds(vec3 res, vec3 dir){
  if (uCloudCover < 0.004 || dir.y < 0.02) return res;
  vec2 cp  = dir.xz/(dir.y + 0.09);                    // project onto cloud plane
  float d  = cloudDens(cp);
  if (d < 0.004) return res;
  float fade = smoothstep(0.02, 0.14, dir.y);
  /* cloud colour derives from local sky luminance → consistent at sunset */
  float lum = clamp(dot(res, vec3(0.35, 0.50, 0.15)), 0.0, 1.4);
  float ct  = dot(dir, uSunDir)*0.5 + 0.5;
  vec3 cg = vec3(lum)*vec3(1.65, 1.62, 1.58)*(0.72 + 0.55*pow(ct, 3.0));
  cg *= mix(1.0, 0.52, smoothstep(0.15, 0.95, d));     // darker cores
  return mix(res, cg, d*fade*0.92);
}
`;
