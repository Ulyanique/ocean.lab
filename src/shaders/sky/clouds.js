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
   by the sky dome and by cloudShadow() on the water/terrain below.
   uCloudRef scales the deck: in volumetric mode the DOME uses the
   volume buffer (analytic deck off) while water reflections keep a
   soft ghost of this field (uCloudRef ≈ 0.45) at the far horizon. */
float cloudDens(vec2 cp){
  vec2 cuv = cp*1.15 + vec2(uCloudTime*0.020, uCloudTime*0.012);
  float f  = cfbm(cuv) + 0.30*cnoise(cp*4.1 - vec2(uCloudTime*0.05));
  float th = 1.02 - uCloudCover*uCloudRef*0.92;
  float broken = smoothstep(th, th + 0.34, f);
  /* Closed stratus at the end of the range: full cover must not contain
     random holes that expose the sun, moon or stars. */
  float overcast = smoothstep(0.76, 0.99, uCloudCover);
  return max(broken, overcast*0.985);
}
/* sun attenuation under the cloud deck.
   mode 1 (volumetric): sample the real top-down sun-transmittance map
   rendered by clouds.js — the ray is marched through the actual volume,
   so shadows drift with the cloud field and match the sky exactly.
   mode 0: project the surface point up the TRUE sun ray onto the same
   virtual plane (height ~1200 m) the sky uses, sample the analytic
   density field. Multiplies every direct-sun term → drifting dark
   patches on the sea, THE telltale of a live ocean. */
float cloudShadow(vec2 wpxz, vec2 camxz){
  float overcast = smoothstep(0.72, 0.98, uCloudCover);
  if (uCloudMode > 0.5){
    vec2 uv = (wpxz - camxz)/uClHalfXZ*0.5 + 0.5;
    if (uv.x < 0.002 || uv.x > 0.998 || uv.y < 0.002 || uv.y > 0.998)
      return mix(1.0, 0.015, overcast);
    vec2 px = 1.0/vec2(textureSize(uClShadow, 0));
    /* Four rotated neighbours approximate the finite angular solar disc:
       soft penumbrae without another volume march. */
    float s = texture(uClShadow, uv).r*0.40;
    s += texture(uClShadow, uv + vec2( 1.5,  0.5)*px).r*0.15;
    s += texture(uClShadow, uv + vec2(-0.5,  1.5)*px).r*0.15;
    s += texture(uClShadow, uv + vec2(-1.5, -0.5)*px).r*0.15;
    s += texture(uClShadow, uv + vec2( 0.5, -1.5)*px).r*0.15;
    return min(s, mix(1.0, 0.015, overcast));
  }
  if (uCloudCover < 0.004) return 1.0;
  float sy = max(uSunTrue.y, 0.10);
  vec2 cp = (wpxz - camxz + uSunTrue.xz/sy*1200.0)/1200.0;
  float d = cloudDens(cp);
  /* Direct irradiance, not ambient skylight: complete cloud can remove it. */
  float broken = 1.0 - d*0.86*sat(uSunTrue.y*5.0 + 0.25);
  return min(broken, mix(1.0, 0.025, overcast));
}
vec3 applyClouds(vec3 res, vec3 dir){
  if (uCloudCover < 0.004 || dir.y < -0.002) return res;
  vec2 cp  = dir.xz/(dir.y + 0.09);                    // project onto cloud plane
  float d  = cloudDens(cp);
  /* second, higher deck: slower parallax (farther plane), thinner veil —
     two layers sliding at different rates read as depth immediately */
  vec2 cp2 = dir.xz/(dir.y + 0.05)*0.62 + vec2(37.0);
  float d2 = cloudDens(cp2)*0.45;
  if (d < 0.004 && d2 < 0.004) return res;
  /* Atmospheric perspective closes the layer into the horizon instead of
     cutting it to black at an arbitrary elevation. */
  float fade = smoothstep(0.002, 0.10, dir.y);
  /* cloud colour derives from local sky luminance → consistent at sunset */
  float lum = clamp(dot(res, vec3(0.35, 0.50, 0.15)), 0.0, 1.4);
  float ct  = dot(dir, uSunDir)*0.5 + 0.5;
  vec3 cg = vec3(lum)*vec3(1.65, 1.62, 1.58)*(0.72 + 0.55*pow(ct, 3.0));

  /* ── fake volume, three tricks on one density field ──────────────────
     1. silver lining: sample density a step TOWARD the sun on the plane;
        where it falls off the sun grazes the edge → bright rim */
  vec2 sunStep = normalize(uSunDir.xz + vec2(1e-5))*0.22/(dir.y + 0.09);
  float dSun = cloudDens(cp + sunStep);
  float rim  = sat((d - dSun)*3.0)*smoothstep(0.05, 0.45, d)*(1.0 - smoothstep(0.7, 1.0, d));
  cg += vec3(1.9, 1.7, 1.45)*lum*rim*(0.55 + 0.45*pow(ct, 2.0));
  /* 2. self-shadowed bases: thick cores are lit from above, so their
        undersides (low view elevation) darken more than their tops */
  float base = smoothstep(0.15, 0.95, d)*(1.0 - dir.y*0.55);
  cg *= mix(1.0, 0.44, base);
  /* 3. sunset underlighting: when the sun is near the horizon it shines
        UNDER the deck and paints the bases warm — the classic fire sky */
  float low = smoothstep(0.28, 0.06, abs(uSunTrue.y))*sat(uSunTrue.y*14.0 + 0.6);
  cg += vec3(1.55, 0.62, 0.28)*lum*low*base*pow(ct, 1.5)*2.1;

  vec3 outc = mix(res, cg, d*fade*0.92);
  /* thin high veil composited over, no volume tricks needed */
  return mix(outc, vec3(lum)*vec3(1.5, 1.48, 1.46), d2*fade*0.30);
}
`;
