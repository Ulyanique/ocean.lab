/* ── sky radiance core: Preetham + simple gradient + rough lookup ────── */
export const GL_SKY_CORE = `
float rayleighPhase(float c){ return (3.0/(16.0*PI))*(1.0 + c*c); }
float hgPhase(float c, float g){
  float g2 = g*g;
  return (1.0/(4.0*PI))*((1.0-g2)/pow(max(1.0 - 2.0*g*c + g2, 1e-4), 1.5));
}
/* direct solar disc visibility:
   - dips with the sun through the refraction band (gone below ~-0.6°)
   - clipped by the sea horizon: directions below dir.y≈0 are ocean,
     so the disc physically sets INTO the water instead of shining
     through fog or the Snell window */
float sunDiscVis(vec3 dir){
  float up = sat((uSunDir.y + 0.010)/0.045);
  up = up*up*(3.0 - 2.0*up);
  float horizon = smoothstep(-0.0015, 0.0025, dir.y);
  /* at night the shading light IS the moon — suppress the solar disc,
     the moon is drawn by nightSky() with maria and phase instead */
  return up*horizon*(1.0 - uNight);
}
/* cheap analytic gradient tuned to roughly match Preetham at mid elevations */
vec3 skySimpleBase(vec3 dir){
  float h = sat(dir.y*0.5 + 0.5);
  vec3 horizon = vec3(0.62, 0.71, 0.78), zenith = vec3(0.11, 0.26, 0.48);
  vec3 c = mix(horizon, zenith, pow(h, 0.55));
  float sunAmt = pow(sat(dot(dir, uSunDir)), 8.0);
  c += vec3(1.0, 0.75, 0.45)*sunAmt*0.55;
  c += vec3(40.0)*smoothstep(SUN_COS, SUN_COS + 0.00006, dot(dir, uSunDir))*sunDiscVis(dir);
  c *= (1.0 - uNight*0.96);      // gradient sky dims to near-black at night
  return applyClouds(c*uSkyGain*sat(uSunDir.y*3.0 + 0.25), dir);
}
/* sky WITHOUT the celestial compositor (stars/planets/moon).
   Use for ambient/diffuse terms — irradiance from point stars is
   physically negligible, and skipping the star loop there makes the
   water shader several sky evaluations cheaper per pixel. */
vec3 skyAmbient(vec3 dir){
  if (uSkySimple > 0.5) return skySimpleBase(dir);
  vec3 up = vec3(0.0,1.0,0.0);
  float zen = acos(max(0.0, dot(up, dir)));
  float inv = 1.0/(cos(zen) + 0.15*pow(max(93.885 - degrees(zen), 1e-3), -1.253));
  vec3 Fex = exp(-(uBetaR*(RAY_ZENITH*inv) + uBetaM*(MIE_ZENITH*inv)));
  float ct = dot(dir, uSunDir);
  vec3 bR = uBetaR * rayleighPhase(ct*0.5 + 0.5);
  vec3 bM = uBetaM * hgPhase(ct, uMieG);
  vec3 tot = max(uBetaR + uBetaM, vec3(1e-9));
  vec3 Lin = pow(uSunE*((bR+bM)/tot)*(1.0 - Fex), vec3(1.5));
  Lin *= mix(vec3(1.0),
             pow(uSunE*((bR+bM)/tot)*Fex, vec3(0.5)),
             sat(pow(1.0 - dot(up, uSunDir), 5.0)));
  vec3 L0 = 0.1*Fex;
  L0 += (uSunE*19000.0*Fex) * smoothstep(SUN_COS, SUN_COS + 0.000018, ct)*sunDiscVis(dir);
  vec3 res = min(((Lin + L0)*0.04 + vec3(0.0, 0.0003, 0.00075))*uSkyGain, vec3(600.0));
  /* moonlit ambient floor so the night ocean is not pure black */
  res += vec3(0.0035, 0.0045, 0.0075)*uNight*(0.35 + 0.65*sat(uMoonDir.y*2.5))*uSkyGain;
  return applyClouds(res, dir);
}
/* full sky = base + stars/planets/Milky Way/moon compositor */
vec3 skyRadiance(vec3 dir){
  return nightSky(skyAmbient(dir), dir);
}
/* horizon-band average, used as a cheap "blurred" reflection for rough
   water. The blurred sample uses skyAmbient: roughness would smear point
   stars to invisibility anyway, so the star loop is skipped there — the
   sharp primary term still reflects stars and the moon. */
vec3 skyRough(vec3 dir, float r){
  vec3 a = skyAmbient(normalize(mix(dir, vec3(dir.x, abs(dir.y)+0.55, dir.z), sat(r*2.2))));
  return mix(skyRadiance(dir), a, sat(r*3.0));
}
`;
