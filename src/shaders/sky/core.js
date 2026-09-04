/* ── sky radiance core: Preetham + twilight + simple + rough lookup ──── */
export const GL_SKY_CORE = `
/* ── twilight physics, applied when the sun is within ±12° of the
      horizon. Three real phenomena, all keyed to the TRUE sun:
      1. Earth's shadow: the planet's own shadow climbing the
         anti-solar sky as a blue-grey darkening wedge
      2. Belt of Venus: backscattered reddened sunlight fringing the
         shadow's upper edge with pink
      3. ozone zenith: the Chappuis-band absorption that keeps the
         twilight zenith deep blue instead of grey                    */
vec3 applyTwilight(vec3 res, vec3 dir){
  float sy = uSunTrue.y;
  /* engagement window: strongest just after sunset, gone by night */
  float tw = smoothstep(0.21, 0.03, sy)*smoothstep(-0.21, -0.05, sy);
  if (tw < 0.003 || dir.y < -0.02) return res;
  vec2 sh = uSunTrue.xz;
  float shl = max(length(sh), 1e-4);
  float anti = -dot(normalize(dir.xz + vec2(1e-5, 0.0)), sh/shl); // 1 = anti-solar
  float antiW = sat(anti*0.5 + 0.5);
  /* shadow rim altitude: the shadow rises as the sun sinks (~ -sunEl) */
  float rim = sat(-sy*1.9 + 0.02);
  /* Earth's shadow: darken below the rim on the anti-solar side */
  float shadow = smoothstep(rim + 0.10, rim - 0.06, dir.y)*antiW*tw;
  res *= 1.0 - shadow*0.38;
  res  = mix(res, res*vec3(0.72, 0.82, 1.05), shadow*0.55);        // cold shadow core
  /* Belt of Venus: pink fringe hugging the shadow's upper edge */
  float belt = exp(-pow((dir.y - rim - 0.035)/0.055, 2.0))*antiW*tw;
  belt *= smoothstep(-0.02, 0.05, dir.y);
  float lum = clamp(dot(res, vec3(0.30, 0.55, 0.15)), 0.006, 1.0);
  res += vec3(0.98, 0.42, 0.36)*belt*lum*1.35;
  /* ozone: Chappuis absorption keeps the twilight zenith deep blue */
  float oz = sat(dir.y)*tw;
  res *= mix(vec3(1.0), vec3(0.82, 0.88, 1.12), oz*0.6);
  if (uLightningFlash > 0.001){
    res += vec3(1.25, 1.45, 2.20) * uLightningFlash * 5.5;
  }
  return res;
}
/* ── rainbow: Descartes geometry on the anti-solar point ──────────────
   Primary bow at 42° from the anti-solar direction (red outside at
   42.4°, violet inside at 40.5°), fainter secondary at 51° with the
   colour order REVERSED, and Alexander's dark band between them.
   Needs sunlit rain: strength = uRainbow × sun elevation gate. */
vec3 applyRainbow(vec3 res, vec3 dir){
  if (uRainbow < 0.003) return res;
  float gate = uRainbow*sat(uSunTrue.y*6.0)*(1.0 - uNight);
  if (gate < 0.003) return res;
  vec3 anti = -uSunTrue;
  float ca = dot(dir, normalize(anti));
  float ang = degrees(acos(clamp(ca, -1.0, 1.0)));
  /* luminance of the backdrop drives visibility (bows are additive scatter) */
  float lum = clamp(dot(res, vec3(0.30, 0.55, 0.15))*2.2, 0.02, 0.8);
  /* primary: red 42.4° … violet 40.5° */
  vec3 bow = vec3(0.0);
  bow.r += exp(-pow((ang - 42.20)/0.45, 2.0));
  bow.g += exp(-pow((ang - 41.45)/0.45, 2.0));
  bow.b += exp(-pow((ang - 40.70)/0.45, 2.0));
  /* supernumerary fringe just inside the violet edge */
  bow.gb += vec2(0.30, 0.45)*exp(-pow((ang - 39.6)/0.35, 2.0));
  res += bow*lum*gate*0.36;
  /* Alexander's dark band 42.4°–50.4°: less light scattered our way */
  float alex = smoothstep(42.6, 44.0, ang)*smoothstep(50.4, 48.8, ang);
  res *= 1.0 - alex*gate*0.16;
  /* secondary: reversed colours, ~43% as bright, wider */
  vec3 bow2 = vec3(0.0);
  bow2.b += exp(-pow((ang - 50.60)/0.65, 2.0));
  bow2.g += exp(-pow((ang - 51.60)/0.65, 2.0));
  bow2.r += exp(-pow((ang - 52.70)/0.65, 2.0));
  res += bow2*lum*gate*0.16;

  /* fogbow (white fog arc): Airy droplet diffraction spreads spectrum into a broad white band at 38°–44° */
  float fogGate = clamp(uHaze * 1.8, 0.0, 1.0) * sat(uSunTrue.y * 6.0) * (1.0 - uNight);
  if (fogGate > 0.003){
    float fogArc = exp(-pow((ang - 41.0)/2.6, 2.0));
    vec3 fogCol = vec3(0.92, 0.95, 1.00) * fogArc;
    fogCol.r += exp(-pow((ang - 43.2)/1.2, 2.0)) * 0.22;  // faint reddish outer edge
    fogCol.b += exp(-pow((ang - 38.5)/1.2, 2.0)) * 0.28;  // faint bluish inner edge
    res += fogCol * lum * fogGate * 0.20;
  }

  return res;
}
float rayleighPhase(float c){ return (3.0/(16.0*PI))*(1.0 + c*c); }
float hgPhase(float c, float g){
  float g2 = g*g;
  return (1.0/(4.0*PI))*((1.0-g2)/pow(max(1.0 - 2.0*g*c + g2, 1e-4), 1.5));
}
/* per-channel Henyey–Greenstein for the spectral aureole (G6).  Aerosol has a
   weak Ångström wavelength dependence: shorter λ forward-scatters a little
   less sharply (lower g), so the blue lobe is wider than the red one — the
   circumsolar aureole is red at the core and blue at the rim. */
vec3 hgPhase3(float c, vec3 g){
  vec3 g2 = g*g;
  return (1.0/(4.0*PI))*((vec3(1.0) - g2)/pow(max(vec3(1.0) - 2.0*g*c + g2, vec3(1e-4)), vec3(1.5)));
}
/* direct solar disc visibility:
   - dips with the sun through the refraction band (gone below ~-0.6°)
   - clipped by the sea horizon: directions below dir.y≈0 are ocean,
     so the disc physically sets INTO the water instead of shining
     through fog or the Snell window */
float sunDiscVis(vec3 dir){
  /* Keyed to the TRUE sun (uSunTrue): below the horizon uSunDir is
     crossfaded toward the moon, so the disc must vanish with the real
     sun, not follow the moon across the twilight sky. */
  float up = sat((uSunTrue.y + 0.010)/0.045);
  up = up*up*(3.0 - 2.0*up);
  float horizon = smoothstep(-0.0015, 0.0025, dir.y);
  /* at night the shading light IS the moon — suppress the solar disc,
     the moon is drawn by nightSky() with maria and phase instead */
  return up*horizon*(1.0 - uNight);
}
float sunDiscMask(vec3 dir, float ct){
  /* Atmospheric flattening near the horizon: vertical atmospheric density
     gradient refracts lower rays more, squashing the setting solar disc
     vertically into an oval shape as seen in ocean photographs. */
  float sy = uSunTrue.y;
  float flatten = 1.0 + 0.32 * smoothstep(0.08, -0.01, sy);
  vec3 sunNorm = normalize(uSunTrue);
  vec3 upRef = abs(sunNorm.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 sunU = normalize(cross(sunNorm, upRef));
  vec3 sunV = cross(sunU, sunNorm);
  vec3 dRel = dir - sunNorm;
  float du = dot(dRel, sunU);
  float dv = dot(dRel, sunV) * flatten;
  float dist2 = du*du + dv*dv;
  float sinR2 = max(1.0 - SUN_COS*SUN_COS, 1e-8);
  float ctFlat = sqrt(max(0.0, 1.0 - dist2));
  float aa = max(fwidth(ctFlat)*0.7, uPixelAngle*sqrt(sinR2)*0.45);
  return smoothstep(SUN_COS - aa, SUN_COS + aa, ctFlat);
}
/* Solar photosphere limb darkening.  The quadratic coefficients are a
   broad-band camera approximation: the edge is dimmer, but never turns
   into the soft gaussian blob produced by atmospheric glare or bloom. */
float sunLimb(float ct){
  float sinR2 = max(1.0 - SUN_COS*SUN_COS, 1e-8);
  float r2 = (1.0 - ct*ct)/sinR2;
  float mu = sqrt(sat(1.0 - r2));
  float d = 1.0 - mu;
  return 1.0 - 0.47*d - 0.23*d*d;
}
vec3 solarDisc(vec3 dir, float ct){
  float mask = sunDiscMask(dir, ct)*sunDiscVis(dir);
  if (mask <= 0.0) return vec3(0.0);                    // skip limb work off-disc
  /* Source radiance has its own HDR budget.  It must not inherit uSunE:
     uSunE is hemispheric irradiance and collapses near the horizon, whereas
     the photosphere remains a resolved high-radiance disc whose reddening
     is already carried by uSolarColor. */
  return uSolarColor*(64.0*sunLimb(ct)*mask)*uSkyGain;
}
/* cheap analytic gradient tuned to roughly match Preetham at mid elevations */
vec3 skySimpleBaseC(vec3 dir, float cloudOn){
  float h = sat(dir.y*0.5 + 0.5);
  vec3 horizon = vec3(0.62, 0.71, 0.78), zenith = vec3(0.11, 0.26, 0.48);
  vec3 c = mix(horizon, zenith, pow(h, 0.55));
  float sunAmt = pow(sat(dot(dir, uSunDir)), 8.0);
  c += vec3(1.0, 0.75, 0.45)*sunAmt*0.55*uE0;   // follows the unified E0
  c *= (1.0 - uNight*0.96);      // gradient sky dims to near-black at night
  c = c*uSkyGain*sat(uSunDir.y*3.0 + 0.25);
  /* Add the photosphere after scaling the atmospheric gradient. */
  c += solarDisc(dir, dot(dir, uSunTrue));
  return cloudOn < 0.5 ? c : applyClouds(c, dir);
}
vec3 skySimpleBase(vec3 dir){ return skySimpleBaseC(dir, 1.0); }
/* sky WITHOUT the celestial compositor (stars/planets/moon).
   Use for ambient/diffuse terms — irradiance from point stars is
   physically negligible, and skipping the star loop there makes the
   water shader several sky evaluations cheaper per pixel.
   skyAmbientC(dir, 0) = the same sky with the analytic cloud deck
   disabled — the volumetric backend composites its buffer instead. */
vec3 skyAmbientC(vec3 dir, float cloudOn){
  /* Single return point: ANGLE's HLSL lowering emits an X4000
     "potentially uninitialized" warning for multi-return functions, and
     the extra noise sits right next to real shader diagnostics. */
  vec3 res = vec3(0.0);
  if (uSkySimple > 0.5){
    res = skySimpleBaseC(dir, cloudOn);
  } else {
    vec3 up = vec3(0.0,1.0,0.0);
    float zen = acos(max(0.0, dot(up, dir)));
    float inv = 1.0/(cos(zen) + 0.15*pow(max(93.885 - degrees(zen), 1e-3), -1.253));
    vec3 Fex = exp(-(uBetaR*(RAY_ZENITH*inv) + uBetaM*(MIE_ZENITH*inv)));
    float ct = dot(dir, uSunDir);
    vec3 bR = uBetaR * rayleighPhase(ct*0.5 + 0.5);
    /* Spectral aureole (G6): per-channel aerosol asymmetry g — red forward-
       scatters sharpest, blue widest — so single scatter carries a real
       red-core/blue-rim chromaticity around the sun.  uSpectral=0 falls back
       to the shared scalar uMieG exactly. */
    vec3 gS = clamp(vec3(uMieG + 0.05*uSpectral, uMieG, uMieG - 0.05*uSpectral), vec3(0.0), vec3(0.96));
    vec3 bM = uBetaM * hgPhase3(ct, gS);
    vec3 tot = max(uBetaR + uBetaM, vec3(1e-9));
    /* in-scatter ∝ direct solar irradiance → scale by the unified E0
       (uE0, uSunE are scalar factors — the product is a float scale) */
    float E = uE0*uSunE;
    /* Single-scattering radiance is linear in source irradiance.  The former
       artistic pow(1.5) broadened the forward lobe into a giant exposure blob
       and violated energy scaling as the sun-power control changed. */
    vec3 Lin = E*((bR+bM)/tot)*(1.0 - Fex);
    /* Multiple scattering (2nd order).  Single scatter leaves the anti-solar
       sky a dark dip and mutes sunset colours.  Real higher-order scatter
       smooths the hemisphere and shifts it toward the forward (sunward) lobe.
       Cheap Hosek-Wilkie-style analytic shape — an isotropic floor plus a
       mild forward lobe, weighted by the same (1 - Fex) path transmittance so
       it is strongest along low slant paths — tinted by the extincted solar
       spectrum (uMSColor: white at noon, orange-red at sunset) and scaled by
       the unified solar energy E, so it vanishes at night. */
    vec3 Lms = E*uMultiScatter*(0.55 + 0.45*sat(ct))*uMSColor*(vec3(1.0) - Fex);
    /* Do not apply the old low-sun sqrt boost here.  It was not a scattering
       order; at sunset it multiplied the whole Mie lobe into a 20° lamp-like
       patch and partially neutralised the spectral extinction in Fex. */
    vec3 L0 = 0.1*Fex;
    /* Civil-twilight afterglow.  Once the disc sets, uE0 collapses to zero and
       with it the whole in-scatter — yet the sky is still fed by tangent
       sunlight that has traversed a very long, deeply reddened path.  Model it
       as a warm Mie forward lobe hugging the horizon at the sun's AZIMUTH (the
       true direction points below the horizon and would bury the lobe), tinted
       by the extincted spectrum uTwilightColor and weighted by the slant
       transmittance (1 - Fex) so it peaks at the waterline and fades with
       altitude.  The energy uTwilightE is zero above +2°, so the daylight and
       golden-hour skies are untouched. */
    vec3 Ltw = vec3(0.0);
    if (uTwilightE > 0.0){
      /* uSunTrue (real sun, pre moon-crossfade): once the disc sets,
         uSunDir is crossfaded toward the moon, so the afterglow must be
         keyed to the TRUE azimuth or it points at the anti-solar sky. */
      vec3  sunTw = normalize(vec3(uSunTrue.x, 0.0, uSunTrue.z));
      float ctTw  = dot(dir, sunTw);
      Ltw = uTwilightE*uTwilightColor*hgPhase(ctTw, uMieG)*(vec3(1.0) - Fex);
    }
    /* Keep atmospheric forward scatter and the geometric photosphere on
       separate HDR budgets.  Preetham's analytic Mie lobe is singular enough
       to make a many-degree white plateau when aimed at the Sun.  Compress
       only that circumsolar lobe, colour-preservingly; the rest of the sky is
       untouched and the 0.533° source is added afterwards. */
    res = ((Lin + L0 + Lms + Ltw)*0.045 + vec3(0.0, 0.0003, 0.00075))*uSkyGain;
    float aureole = 1.0 - smoothstep(0.0014, 0.090, max(1.0 - ct, 0.0));
    float peak = max(res.r, max(res.g, res.b));
    float start = mix(10.0, 3.0, aureole);
    float roll = mix(6.0, 2.0, aureole);
    if (peak > start){
      float d = peak - start;
      float newPeak = start + d/(1.0 + d/roll);
      res *= newPeak/max(peak, 1e-6);
    }
    res += solarDisc(dir, dot(dir, uSunTrue));
    /* moonlit ambient floor so the night ocean is not pure black */
    res += vec3(0.0035, 0.0045, 0.0075)*uNight*(0.35 + 0.65*sat(uMoonDir.y*2.5))*uSkyGain;
    res = applyRainbow(applyTwilight(res, dir), dir);
  }
  return cloudOn < 0.5 ? res : applyClouds(res, dir);
}
vec3 skyAmbient(vec3 dir){ return skyAmbientC(dir, 1.0); }
/* ── aerial perspective: shared spectral transmittance ─────────────────
   T(d) = exp(-(β_R(λ) + β_M + marineHaze)·d) built from the SAME Rayleigh
   and Mie coefficients the sky uses, plus a near-surface marine-haze term
   (sea-salt aerosol + humidity) that is densest toward the waterline and
   scaled by uHaze on the CPU (boosted through twilight).  The single-scatter
   aerial-perspective blend of an object toward the sky radiance in its view
   direction is col*T + skyDir*(1-T) — the same structure Bruneton's model
   applies to distant geometry, but without a second full sky integration.
   Height grading uses the view direction: horizontal (horizon) paths stay
   inside the haze, steeply down/up paths leave it. */
vec3 aerialT(vec3 dir, float d){
  /* Haze is concentrated in a thin layer near the horizon line.
     Looking steeply down at nearby water (dir.y < -0.05) traverses minimal haze. */
  float h = smoothstep(-0.18, 0.02, dir.y) * (1.0 - smoothstep(0.02, 0.25, dir.y));
  float effDist = min(d, 8000.0);
  return exp(-(uBetaR + uBetaM + vec3(uHaze*h))*effDist);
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
  /* The full-sphere cache is final HDR sky radiance generated by the same
     volume integrator as the visible cloud buffer. Hardware trilinear LOD is
     both a real angular roughness filter and vastly cheaper than re-running
     Preetham + procedural fallback clouds for every water fragment. */
  if (uCloudMode > 0.5 && uSkyEnvReady > 0.5){
    float lod = clamp(sat(r)*uSkyEnvMaxLod, 0.0, uSkyEnvMaxLod);
    return textureLod(uSkyEnv, normalize(dir), lod).rgb;
  }
  float k = sat(r*3.0);
  vec3 a = skyAmbient(normalize(mix(dir, vec3(dir.x, abs(dir.y)+0.55, dir.z), sat(r*2.2))));
  /* At this roughness point sources are below one pixel after convolution;
     skipping the 32-entry star-cell loop is mathematically equivalent. */
  if (k > 0.985) return a;
  return mix(skyRadiance(dir), a, k);
}
`;
