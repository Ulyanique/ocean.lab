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
  /* Limiting-magnitude wash: a point source competes with the scattered
     twilight/moonlit radiance behind it.  Without this term thousands of
     mid-rank catalog stars pop through the dusk band as a dense 1-2 px
     speckle (measured HF grain 3.4/255 in the sunset reference vs 1.1
     with the stars gated) — the real limiting magnitude at civil twilight
     is ~1-2, not the full catalog.  Deep night (sky lum ~0.005) keeps
     ~92%, bright dusk (~0.026) ~58%, daylight kills the layer entirely. */
  float wash = sat(1.0 - dot(sky, vec3(0.30, 0.55, 0.15))*16.0);
  if (uStarsCat > 0.001){
    /* REAL stars, fully procedural: look up the (ra,dec) cell for this
       view ray and draw every catalog star in it as an analytic
       gaussian point — round at any zoom, true position/colour/flux.
       cd: x = ra-0 axis, y = ra-90 axis, z = celestial pole */
    float ra  = fract(atan(cd.y, cd.x)/(2.0*PI) + 1.0);
    float dec = asin(clamp(cd.z, -1.0, 1.0))/PI + 0.5;
    vec2 cell = texelFetch(uStarAtlas,
      ivec2(int(ra*128.0)%128, min(int(dec*64.0), 63)), 0).rg;
    int start = int(cell.r), count = int(cell.g);
    for (int i = 0; i < 32; i++){
      if (i >= count) break;
      int o = (start + i)*2;
      vec4 s0 = texelFetch(uStarAtlas, ivec2(o%2048,     64 + o/2048), 0);
      vec4 s1 = texelFetch(uStarAtlas, ivec2((o + 1)%2048, 64 + (o + 1)/2048), 0);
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
      res += s1.rgb*pt*amp*g*uStarsCat*wash;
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
    res += scol*star*mag*2.2*uStarsProc*wash;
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
  /* Moon: physical angular size, measured LROC albedo, LOLA relief and a
     rough-regolith phase law.  Texture work is dynamically confined to the
     handful of fragments intersecting the disc. */
  float mc = dot(dir, uMoonDir);
  /* Mean apparent lunar radius 0.2666° (0.5332° diameter). */
  const float MOON_COS = 0.99998918;
  if (mc > MOON_COS - 0.00008 && uMoonDir.y > -0.015){
    vec3 frameUp = abs(uMoonDir.y) > 0.985 ? vec3(0.0, 0.0, 1.0)
                                           : vec3(0.0, 1.0, 0.0);
    vec3 T = normalize(cross(uMoonDir, frameUp));
    vec3 B = cross(T, uMoonDir);                       // projected lunar north
    float sinR = sqrt(1.0 - MOON_COS*MOON_COS);
    vec2 q = vec2(dot(dir, T), dot(dir, B))/sinR;
    float r2 = dot(q, q);
    float qr = sqrt(r2);
    float aa = max(fwidth(qr), uPixelAngle/max(sinR, 1e-5)*0.45);
    float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, qr);
    if (disc > 0.001){
      float nz = sqrt(max(1.0 - r2, 0.0));
      vec3 n = vec3(q, nz);

      /* The map is centred on 0° longitude: the familiar Earth-facing maria
         remain fixed while the sphere supplies correct foreshortening. */
      vec2 muv = vec2(atan(n.x, n.z)/(2.0*PI) + 0.5,
                      asin(clamp(n.y, -1.0, 1.0))/PI + 0.5);
      vec3 albedo = texture(uMoonColorMap, muv).rgb;
      float ag = dot(albedo, vec3(0.299, 0.587, 0.114));
      albedo = mix(vec3(ag), albedo, 0.30);             // subtle mineral colour

      /* Relief normal from LOLA.  The finite-difference baseline follows the
         pixel footprint, preserving large craters at normal FOV and finer
         rims when a telephoto camera resolves them, without alias shimmer. */
      vec2 hs = max(uMoonTexel, fwidth(muv)*0.72);
      float hL = texture(uMoonHeightMap, muv - vec2(hs.x, 0.0)).r;
      float hR = texture(uMoonHeightMap, muv + vec2(hs.x, 0.0)).r;
      float hD = texture(uMoonHeightMap, muv - vec2(0.0, hs.y)).r;
      float hU = texture(uMoonHeightMap, muv + vec2(0.0, hs.y)).r;
      vec3 lonT = normalize(vec3(n.z, 0.0, -n.x) + vec3(1e-6, 0.0, 0.0));
      vec3 latT = normalize(cross(n, lonT));
      /* LOLA preview spans roughly 20 km over the 1737.4 km lunar radius. */
      float sx = (hR - hL)*0.020/max(4.0*PI*hs.x, 1e-4);
      float sy = (hU - hD)*0.020/max(2.0*PI*hs.y, 1e-4);
      vec3 nd = normalize(n - lonT*sx - latT*sy);

      /* Illuminated fraction f gives cos(phase angle)=2f-1.  Orient the
         terminator toward the actual projected Sun instead of fixing it to
         screen X, then use a Lommel-Seeliger/Lambert mixture appropriate for
         porous lunar regolith. */
      float phaseCos = clamp(2.0*uMoonPhase - 1.0, -1.0, 1.0);
      vec2 towardSun = vec2(dot(uSunTrue, T), dot(uSunTrue, B));
      towardSun /= max(length(towardSun), 1e-5);
      vec3 Lm = vec3(towardSun*sqrt(max(1.0 - phaseCos*phaseCos, 0.0)), phaseCos);
      float mu0 = max(dot(nd, Lm), 0.0);
      float mu = max(n.z, 0.018);
      float lommel = 2.0*mu0/max(mu0 + mu, 0.025);
      float regolith = mix(lommel, mu0, 0.24)*(0.76 + 0.24*mu);
      float opposition = 1.0 + 0.20*exp(-(1.0 - phaseCos)*32.0);
      float earthshine = 0.022*uNight*(1.0 - uMoonPhase)*(0.45 + 0.55*mu);
      vec3 surface = albedo*vec3(1.04, 1.00, 0.92)
                   *(4.0*regolith*opposition + earthshine);

      /* Airlight dilutes a daytime Moon; at night the solid sphere occludes
         stars even on the unlit side and faint earthshine remains visible. */
      float nm = smoothstep(0.08, 0.75, uNight);
      vec3 mcol = surface + outSky*(1.0 - nm)*0.36;
      float dayLit = smoothstep(0.002, 0.055, regolith);
      float alpha = disc*smoothstep(-0.015, 0.03, uMoonDir.y)
                  *mix(dayLit, 1.0, nm);
      outSky = mix(outSky, mcol, alpha);
    }
    /* Restrained atmospheric/camera halo, scaled by illuminated fraction. */
    outSky += vec3(0.46, 0.52, 0.62)
            *exp(-pow((1.0 - mc)*50000.0, 0.82))
            *(0.050*uNight*sqrt(max(uMoonPhase, 0.0)));
  }
  /* A 22° halo must be keyed to an identified high ice-crystal layer, not
     generic cloud-cover.  The previous proxy drew a giant circular patch
     around the Moon in every lightly cloudy night, so no halo is synthesized
     until the renderer has an explicit cirrus microphysics channel. */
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
