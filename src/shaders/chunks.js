/* ══════════════════════════════════════════════════════════════════════
   SHARED GLSL CHUNKS
   ══════════════════════════════════════════════════════════════════════ */

export const GL_HEAD = `
precision highp float;
precision highp int;
#define PI 3.141592653589793
vec2 cmul(vec2 a, vec2 b){ return vec2(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
float sat(float x){ return clamp(x, 0.0, 1.0); }
vec3  sat3(vec3 x){ return clamp(x, 0.0, 1.0); }
`;

/* gravity-capillary dispersion — shared by spectrum synthesis and time
   evolution so group velocity and phase speed stay consistent.
   w²(k) = (g·k + (σ/ρ)·k³)·tanh(k·D)   with σ/ρ = 7.4e-5 m³/s² for seawater */
export const GL_DISPERSION = `
const float G_ACC   = 9.81;
const float SIG_RHO = 7.4e-5;
float dispW(float k, float depth){
  float t = tanh(min(k*depth, 20.0));
  return sqrt((G_ACC*k + SIG_RHO*k*k*k)*t);
}
float dispWd(float k, float depth){
  float a  = min(k*depth, 20.0);
  float th = tanh(a), ch = cosh(a);
  float w  = max(dispW(k, depth), 1e-6);
  float num = (G_ACC + 3.0*SIG_RHO*k*k)*th
            + (G_ACC*k + SIG_RHO*k*k*k)*depth/(ch*ch);
  return num/(2.0*w);
}
`;

/* ── Preetham analytic sky, evaluated per-pixel and shared by the sky
      dome, the water reflection and the ambient term on the terrain ─── */
export const GL_SKY = `
uniform vec3  uSunDir;
uniform vec3  uBetaR;
uniform vec3  uBetaM;
uniform float uSunE;
uniform float uMieG;
uniform float uSkyGain;
uniform float uSkySimple;      // 1 → cheap gradient sky (F.sky off)
uniform float uCloudCover;     // 0 → clouds skipped entirely
uniform float uCloudTime;
uniform vec3  uMoonDir;
uniform float uNight;          // 0 day … 1 deep night (crossfade factor)
uniform float uMoonPhase;      // 0 new … 1 full
uniform mat3  uStarRot;        // world (horizon) → celestial (equatorial) frame
uniform vec3  uSunTrue;        // real sun direction (uSunDir crossfades to moon)
uniform sampler2D uStarIdx;    // 128×64 cell grid: R = start, G = count
uniform sampler2D uStarList;   // packed stars: 2 texels each (dir+flux, col+rank)
uniform vec4  uPlanets[4];     // xyz = world dir, w = linear flux (0 = hidden)
uniform float uStarsCat;       // catalog star brightness (0 = off)
uniform float uStarsProc;      // procedural star brightness (0 = off)
const float RAY_ZENITH = 8.4e3;
const float MIE_ZENITH = 1.25e3;
const float SUN_COS    = 0.9999566769464484;

/* ── procedural cloud layer (2-D fbm on a virtual plane) ─────────────── */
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
vec3 applyClouds(vec3 res, vec3 dir){
  if (uCloudCover < 0.004 || dir.y < 0.02) return res;
  vec2 cp  = dir.xz/(dir.y + 0.09);                    // project onto cloud plane
  vec2 cuv = cp*1.15 + vec2(uCloudTime*0.020, uCloudTime*0.012);
  float f  = cfbm(cuv) + 0.30*cnoise(cp*4.1 - vec2(uCloudTime*0.05));
  float th = 1.02 - uCloudCover*0.92;
  float d  = smoothstep(th, th + 0.34, f);
  if (d < 0.004) return res;
  float fade = smoothstep(0.02, 0.14, dir.y);
  /* cloud colour derives from local sky luminance → consistent at sunset */
  float lum = clamp(dot(res, vec3(0.35, 0.50, 0.15)), 0.0, 1.4);
  float ct  = dot(dir, uSunDir)*0.5 + 0.5;
  vec3 cg = vec3(lum)*vec3(1.65, 1.62, 1.58)*(0.72 + 0.55*pow(ct, 3.0));
  cg *= mix(1.0, 0.52, smoothstep(0.15, 0.95, d));     // darker cores
  return mix(res, cg, d*fade*0.92);
}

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
/* ── night sky: stars, Milky Way band, moon ──────────────────────────── */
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
  /* asymmetry peaks mid-twilight and vanishes by deep night, when the
     whole dome is equally dark */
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
      float pt = exp(-d2*4.0e6);                     // ~0.05° round core
      if (pt < 0.001) continue;
      /* dusk gate by rank: brightest appear first */
      float g = smoothstep((1.0 - s1.a)*0.72, (1.0 - s1.a)*0.72 + 0.24, nl);
      res += s1.rgb*pt*s0.w*40.0*g*uStarsCat;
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
    float pt = exp(-d2*5.0e6);                         // ~0.05° core
    res += vec3(1.0, 0.97, 0.90)*pt*fl*40.0*smoothstep(0.05, 0.35, nl);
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
  const float MOON_COS = 0.99988;                      // ~0.9° apparent radius
  if (mc > MOON_COS - 0.0007 && uMoonDir.y > -0.015){
    /* tangent frame on the moon disc */
    vec3 T = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5, 0.0, 0.0));
    vec3 B = cross(T, uMoonDir);
    float sinR = sqrt(1.0 - MOON_COS*MOON_COS);
    vec2 q = vec2(dot(dir, T), dot(dir, B))/sinR;      // |q| < 1 inside the disc
    float r2 = dot(q, q);
    float disc = smoothstep(1.0, 0.90, sqrt(r2));
    if (disc > 0.001){
      /* local sphere normal → real terminator curve */
      float nz = sqrt(max(1.0 - r2, 0.0));
      vec3 n = vec3(q, nz);
      float a = (1.0 - uMoonPhase)*PI;                 // 0 = full … π = new
      vec3 Lm = vec3(sin(a), 0.0, cos(a));             // phase light direction
      float lit = sat(dot(n, Lm))*0.92 + 0.06*uNight;  // earthshine only at night
      /* maria: fbm over disc coordinates */
      float maria = 0.72 + 0.28*cfbm(q*3.6 + vec2(7.3, 2.1));
      vec3 M = vec3(0.95, 0.93, 0.88)*maria*lit;
      /* DAYTIME: the disc is a pale wash — its radiance is comparable
         to the blue sky, and airlight in front dilutes it; at night it
         dominates the dark sky. Unlit part is transparent by day. */
      float k = mix(0.85, 4.0, uNight);
      vec3 mcol = M*k + outSky*mix(0.72, 0.0, uNight);
      float alpha = disc*smoothstep(-0.015, 0.03, uMoonDir.y)
                  * mix(sat(lit*1.6), 1.0, uNight*0.85);
      outSky = mix(outSky, mcol, alpha);
    }
    /* halo — night only (daytime sky swallows it) */
    outSky += vec3(0.5, 0.55, 0.65)*exp(-pow((1.0 - mc)*9000.0, 0.8))*0.55*uNight;
  }
  /* stars/MW carry their own twilight fade (nl); moon composited over */
  return outSky;
}

/* cheap analytic gradient tuned to roughly match Preetham at mid elevations */
vec3 skySimple(vec3 dir){
  float h = sat(dir.y*0.5 + 0.5);
  vec3 horizon = vec3(0.62, 0.71, 0.78), zenith = vec3(0.11, 0.26, 0.48);
  vec3 c = mix(horizon, zenith, pow(h, 0.55));
  float sunAmt = pow(sat(dot(dir, uSunDir)), 8.0);
  c += vec3(1.0, 0.75, 0.45)*sunAmt*0.55;
  c += vec3(40.0)*smoothstep(SUN_COS, SUN_COS + 0.00006, dot(dir, uSunDir))*sunDiscVis(dir);
  c *= (1.0 - uNight*0.96);      // gradient sky dims to near-black at night
  return nightSky(applyClouds(c*uSkyGain*sat(uSunDir.y*3.0 + 0.25), dir), dir);
}
vec3 skyRadiance(vec3 dir){
  if (uSkySimple > 0.5) return skySimple(dir);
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
  return nightSky(applyClouds(res, dir), dir);
}
// horizon-band average, used as a cheap "blurred" reflection for rough water
vec3 skyRough(vec3 dir, float r){
  vec3 a = skyRadiance(normalize(mix(dir, vec3(dir.x, abs(dir.y)+0.55, dir.z), sat(r*2.2))));
  return mix(skyRadiance(dir), a, sat(r*3.0));
}
`;

/* ── value-noise fBm (world-space detail, foam breakup, sand) ────────── */
export const GL_NOISE = `
float vhash(vec2 p){
  p = fract(p*vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x*p.y);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(vhash(i), vhash(i+vec2(1,0)), u.x),
             mix(vhash(i+vec2(0,1)), vhash(i+vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    s += a*vnoise(p); p = p*2.03 + 17.1; a *= 0.5;
  }
  return s;
}
`;

export const GL_DEPTH = `
uniform float uNear;
uniform float uFar;
float linearZ(float d){
  float z = d*2.0 - 1.0;
  return (2.0*uNear*uFar)/(uFar + uNear - z*(uFar - uNear));
}
`;

/* ── interactive ripple field: height + analytic gradient sampling ───── */
export const GL_RIPPLE = `
uniform sampler2D uRip;
uniform vec2  uRipCenter;
uniform float uRipSize, uRippleAmp;
// returns (height, dh/dx, dh/dz, edgeFade)
vec4 rippleAt(vec2 wp){
  vec2 uv = (wp - uRipCenter)/uRipSize + 0.5;
  vec2 m  = abs(uv - 0.5);
  float fade = 1.0 - smoothstep(0.38, 0.5, max(m.x, m.y));
  if (fade <= 0.0) return vec4(0.0);
  float e = 1.5/512.0;
  float h  = texture(uRip, uv).r;
  float hx = texture(uRip, uv + vec2(e, 0.0)).r - texture(uRip, uv - vec2(e, 0.0)).r;
  float hz = texture(uRip, uv + vec2(0.0, e)).r - texture(uRip, uv - vec2(0.0, e)).r;
  float ws = uRipSize*2.0*e;    // world span of the central difference
  return vec4(vec3(h, hx/ws, hz/ws)*uRippleAmp*fade, fade);
}
`;
