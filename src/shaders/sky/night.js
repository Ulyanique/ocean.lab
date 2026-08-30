/* ── night sky compositor: stars (catalog + procedural), planets,
      Milky Way, moon (day & night). Requires uniforms + clouds chunk. ── */
export const GL_SKY_NIGHT = `
float shash3(vec3 p){
  p = fract(p*0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x*p.y*p.z*(p.x + p.y + p.z));
}
vec3 nightSky(vec3 sky, vec3 dir){
  if (dir.y < -0.02) return sky;
  vec3 res = vec3(0.0);

  /* twilight gradient: the sky darkens first OPPOSITE the set sun.
     nl = local darkness for this view direction (0 bright … 1 dark) */
  vec2 sh = uSunTrue.xz;
  float shl = length(sh);
  float anti = shl > 1e-4 ? 0.5 - 0.5*dot(normalize(dir.xz + vec2(1e-5, 0.0)), sh/shl) : 0.5;
  /* asymmetry peaks mid-twilight and vanishes by deep night */
  float nl = sat(uNight + anti*uNight*(1.0 - uNight)*1.8);

  /* celestial frame: the star pattern is fixed on the rotating sphere —
     it wheels around the celestial pole with sidereal time */
  vec3 cd = uStarRot*dir;

  if (uNight >= 0.003){
  if (uStarsCat > 0.001){
    /* REAL stars, fully procedural: look up the (ra,dec) cell for this
       view ray and draw every catalog star in it as an analytic
       gaussian point — round at any zoom, true position/colour/flux.
       cd: x = ra-0 axis, y = ra-90 axis, z = celestial pole */
    float ra  = fract(atan(cd.y, cd.x)/(2.0*PI) + 1.0);
    float dec = asin(clamp(cd.z, -1.0, 1.0))/PI + 0.5;
    vec2 cell = texelFetch(uStarIdx,
      ivec2(int(ra*128.0)%128, min(int(dec*64.0), 63)), 0).rg;
    int start = int(cell.r), count = int(cell.g);
    for (int i = 0; i < 32; i++){
      if (i >= count) break;
      int o = (start + i)*2;
      vec4 s0 = texelFetch(uStarList, ivec2(o%2048,     o/2048), 0);
      vec4 s1 = texelFetch(uStarList, ivec2((o + 1)%2048, (o + 1)/2048), 0);
      float c = dot(cd, s0.xyz);
      float d2 = max(1.0 - c*c, 0.0);
      /* A camera-like PSF with a sub-pixel core.  The previous ×40 HDR
         impulse fed bloom with hundreds of stops and looked like a fuzzy
         lamp rather than a point source. */
      float sigma = max(uPixelAngle*0.42, 0.00010);
      float pt = exp(-0.5*d2/(sigma*sigma));
      if (pt < 0.001) continue;
      /* dusk gate by rank: brightest appear first */
      float g = smoothstep((1.0 - s1.a)*0.72, (1.0 - s1.a)*0.72 + 0.24, nl);
      float amp = min(2.2, s0.w*0.18);
      res += s1.rgb*pt*amp*g*uStarsCat;
    }
  }
  if (uStarsProc > 0.001){
    /* procedural layer: hashed points + faint dust, celestial frame */
    vec3 sd = cd*340.0;
    vec3 cell = floor(sd);
    float star = smoothstep(0.985, 1.0, shash3(cell));
    vec3 fp = fract(sd) - 0.5;
    star *= smoothstep(0.42, 0.05, length(fp));
    float mag = 0.4 + 0.6*shash3(cell + 7.31);
    star *= smoothstep((1.0 - mag)*0.75, (1.0 - mag)*0.75 + 0.22, nl);
    vec3 scol = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.92, 0.78), shash3(cell + 3.7));
    res += scol*star*mag*2.2*uStarsProc;
    float dust = smoothstep(0.962, 1.0, shash3(floor(cd*900.0)))*0.22;
    res += vec3(0.8, 0.85, 1.0)*dust*smoothstep(0.55, 0.95, nl)*uStarsProc;
  }
  /* planets: painted as bright points at their ephemeris positions */
  for (int i = 0; i < 4; i++){
    float fl = uPlanets[i].w;
    if (fl <= 0.0) continue;
    float c = dot(dir, uPlanets[i].xyz);
    float d2 = max(1.0 - c*c, 0.0);
    float sigma = max(uPixelAngle*0.38, 0.00009);
    float pt = exp(-0.5*d2/(sigma*sigma));
    res += vec3(1.0, 0.97, 0.90)*pt*fl*smoothstep(0.05, 0.35, nl);
  }
  /* Milky Way along the REAL galactic plane: normal = north galactic
     pole (ra 192.86°, dec 27.13°) in equatorial coords; brightens
     toward the galactic centre (ra 266.4°, dec -28.9°), last to appear */
  vec3 mwN = vec3(-0.8677, -0.1979, 0.4560);
  vec3 gc  = vec3(-0.0550, -0.8734, -0.4839);
  float band = exp(-pow(dot(cd, mwN)*3.4, 2.0));
  float bulge = 0.55 + 0.85*sat(dot(cd, gc));
  float mw = band*bulge*(0.35 + 0.65*cfbm(cd.xy*6.0 + cd.z*4.0 + 13.7));
  res += vec3(0.36, 0.42, 0.60)*mw*0.16*smoothstep(0.6, 1.0, nl);
  /* horizon extinction — stars fade into the sea haze */
  res *= smoothstep(-0.02, 0.12, dir.y);
  } /* end night gate — the moon below is visible in DAYTIME too */

  vec3 outSky = sky + res;
  /* moon: proper disc coordinates + Lambert-shaded sphere for the phase */
  float mc = dot(dir, uMoonDir);
  /* Mean apparent lunar radius 0.2666° (the old value was 0.89° radius,
     making the moon 3.3× oversized and visibly soft). */
  const float MOON_COS = 0.99998918;
  if (mc > MOON_COS - 0.00008 && uMoonDir.y > -0.015){
    /* tangent frame on the moon disc */
    vec3 T = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5, 0.0, 0.0));
    vec3 B = cross(T, uMoonDir);
    float sinR = sqrt(1.0 - MOON_COS*MOON_COS);
    vec2 q = vec2(dot(dir, T), dot(dir, B))/sinR;      // |q| < 1 inside the disc
    float r2 = dot(q, q);
    float qr = sqrt(r2);
    float aa = max(fwidth(qr), uPixelAngle/max(sinR, 1e-5)*0.45);
    float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, qr);
    if (disc > 0.001){
      /* local sphere normal → real terminator curve */
      float nz = sqrt(max(1.0 - r2, 0.0));
      vec3 n = vec3(q, nz);
      float a = (1.0 - uMoonPhase)*PI;                 // 0 = full … π = new
      vec3 Lm = vec3(sin(a), 0.0, cos(a));             // phase light direction
      float lit = sat(dot(n, Lm))*0.92 + 0.06*uNight;  // earthshine only at night
      /* Low-frequency maria plus fine crater albedo.  The detail is clipped
         by the true disc, so it remains sharp under TAA instead of becoming
         a uniformly glowing spot. */
      float maria = 0.60 + 0.40*cfbm(q*3.1 + vec2(7.3, 2.1));
      float crater = cnoise(q*18.0 + vec2(31.0, -17.0));
      maria *= 0.90 + 0.16*crater;
      vec3 M = vec3(0.90, 0.88, 0.82)*maria*lit;
      /* DAYTIME: the disc is a pale wash — its radiance is comparable
         to the blue sky, and airlight in front dilutes it; at night it
         dominates the dark sky. Unlit part is transparent by day. */
      float k = mix(0.72, 1.65, uNight);
      vec3 mcol = M*k + outSky*mix(0.72, 0.0, uNight);
      float alpha = disc*smoothstep(-0.015, 0.03, uMoonDir.y)
                  * mix(sat(lit*1.6), 1.0, uNight*0.85);
      outSky = mix(outSky, mcol, alpha);
    }
    /* A restrained camera/air halo, not a second oversized lunar disc. */
    outSky += vec3(0.46, 0.52, 0.62)
            *exp(-pow((1.0 - mc)*50000.0, 0.82))*0.060*uNight;
  }
  /* ── 22° ice halo: refraction through hexagonal cirrus crystals.
     Needs thin high cloud (uCloudCover as cirrus proxy) and a bright
     moon. Sharp inner edge at 22°, soft outer skirt, faint red inner
     rim (ice is dispersive), sky slightly darkened just inside the
     ring (no 22°-deflected light lands there). */
  if (uNight > 0.05 && uMoonDir.y > 0.03 && uCloudCover > 0.04){
    float ang = degrees(acos(clamp(mc, -1.0, 1.0)));
    float cirr = smoothstep(0.04, 0.25, uCloudCover)*(1.0 - smoothstep(0.55, 0.85, uCloudCover));
    float amp = cirr*uNight*uMoonPhase*sat(uMoonDir.y*4.0)*0.030;
    /* asymmetric ring profile: hard inside, trailing outside */
    float ring = smoothstep(21.2, 22.1, ang)*exp(-max(ang - 22.1, 0.0)*0.55);
    outSky += (vec3(0.55, 0.60, 0.70)*ring
             + vec3(0.30, 0.10, 0.05)*exp(-pow((ang - 21.8)*1.8, 2.0)))*amp;
    outSky *= 1.0 - smoothstep(21.5, 16.0, ang)*step(10.0, ang)*amp*4.0;
  }
  /* In the analytic fallback, celestial sources must sit behind the cloud
     layer just as they do behind volume transmittance in raymarch mode. */
  if (uCloudMode < 0.5 && uCloudCover > 0.003 && dir.y > -0.002){
    vec2 cp = dir.xz/(dir.y + 0.09);
    vec2 cp2 = dir.xz/(dir.y + 0.05)*0.62 + vec2(37.0);
    float deck = max(cloudDens(cp), cloudDens(cp2)*0.45);
    float celestialT = 1.0 - deck*0.985;
    celestialT = min(celestialT,
                     mix(1.0, 0.012, smoothstep(0.76, 0.99, uCloudCover)));
    outSky = sky + (outSky - sky)*celestialT;
  }
  /* stars/MW carry their own twilight fade (nl); moon composited over */
  return outSky;
}
`;
