/* ══════════════════════════════════════════════════════════════════════
   WEATHER STATE — the per-frame precipitation/visibility/lightning object
   ══════════════════════════════════════════════════════════════════════
   ocean/weather.js (Кассиопея, merged) couples the SEA STATE to wind and
   fetch: Hs, Tp, whitecaps, spindrift.  This module is the other half:
   what falls out of the sky and what it does to the air, the light, the
   sound and the surface.  Both read the same causes in P (windSpeed,
   fetch, rain, cloudCover, airTemp) and never write them back.

   P.rain is a WMO rain rate in mm/h liquid equivalent (drizzle < 0.5,
   light < 2.5, moderate < 10, heavy < 50, violent ≥ 50).  Snow is the
   same rate with the phase set by P.airTemp (Dai 2008 logistic).

   updateWeather(dt, simTime) fills WX once per frame BEFORE syncUniforms;
   every consumer (rain.js, ripples.js, sky.js, clouds.js, surface.js via
   uniformSync, terrain.js via SKY_U, audio.js, hud.js, ui.js) reads WX
   and never re-derives from P.rain.  That single-source rule is what the
   harness scenario U tests: a slider move must reach all ten consumers.

   ── Lightning ────────────────────────────────────────────────────────
   Cloud-to-ground flash rate scales with CONVECTIVE rainfall, not with
   rain in general (Petersen & Rutledge 1998, JGR 103:14025: ~1 flash per
   10⁷–10⁸ kg of convective rain; drizzle and stratiform rain make none).
   We treat R − 10 mm/h as the convective part: mean gap between flashes
   min(60, max(4, 600/(R−10))) s — a 25 mm/h cell flashes every ~40 s, a
   60 mm/h squall every ~12 s.  Gaps are exponential (Poisson).  A flash
   lights the sky for ~0.1 s (return-stroke luminosity decays over tens of
   ms, several strokes per flash; Uman 1987 ch. 1) — we use exp(−t/0.12).
   Thunder arrives d/343 s later (1–8 km → 3–23 s); loudness ∝ 1/(1+0.35d)
   from geometric spreading + ISO 9613-1 high-frequency absorption that
   turns a near crack into a distant rumble (audio.js does the filtering).
   Disabled in ?repro=1 — golden frames must be deterministic.
   ══════════════════════════════════════════════════════════════════════ */
import { P, F, REPRO_MODE } from '../config.js';
import { random } from './random.js';
import {
  dropFlux, rainExtinction, snowExtinction, visibility, ringWaveMSS,
  rainEddyViscosity, mpLambda, meanFallSpeed, beaufort,
  snowFraction, rainClassOf
} from './precip.js';

/* snowFraction / rainClassOf live in precip.js (pure, node-testable); re-exported for callers. */
export { snowFraction, rainClassOf };

export const WX = {
  rain: 0,              // mm/h liquid equivalent (copy of P.rain, clamped)
  snow: 0,              // snow mass fraction 0..1
  rainClass: 'none',    // WMO class
  extinction: 0,        // m⁻¹, precipitation only (haze/fog are separate)
  visibilityM: Infinity,
  ringMSS: 0,           // added mean-square slope of the sea surface
  eddyViscosity: 0,     // m²/s (Tsimplis)
  dropFluxVisible: 0,   // drops ≥ 0.8 mm per m² per s (streak pool)
  ringFlux: 0,          // drops ≥ 2 mm per m² per s (visible impact rings)
  lambda: 4.1,          // DSD slope, mm⁻¹
  fallSpeed: 0,         // mass-weighted terminal velocity, m/s
  flash: 0,             // lightning flash intensity 0..1 (decays 120 ms)
  flashDir: [0, 0.3, 1],// unit direction to the last flash
  thunderQueue: [],     // pending thunder cues: {at: simTime, loud}
  beaufort: 0,
  sunDim: 1,            // direct-sun transmittance through the rain column
  groundWet: 0          // 0..1 surface wetness memory (soaks in seconds, dries in minutes)
};

let flashTimer = 0, nextFlashIn = 8;

/* Direct-sun transmittance through the rain column between the cloud
   base and the sea: exp(−β·L) with L the slant path under the deck.  For
   a 620 m base (CLOUD_SLAB) and the extinction of a 10 mm/h shaft
   (β ≈ 1.6e-3 m⁻¹) this is 0.37 at the zenith, 0.22 at 40° — the visible
   darkening under a rain cell that no exposure knob should have to fake. */
function sunDimming(beta, sunElev){
  const s = Math.max(Math.sin(Math.max(sunElev, 2) * Math.PI / 180), 0.05);
  const L = 620 / s;
  return Math.exp(-beta * Math.min(L, 6000));
}

export function updateWeather(dt, simTime){
  const R = Math.max(0, P.rain || 0);
  const T = P.airTemp ?? 18;
  const snow = F.snow === false ? 0 : snowFraction(T);
  WX.rain = R;
  WX.snow = snow;
  WX.rainClass = rainClassOf(R);
  WX.lambda = mpLambda(Math.max(R, 0.1));
  WX.fallSpeed = R > 0 ? meanFallSpeed(R) : 0;
  /* Snow wetness from air temperature: below −2 °C the flakes are dry
     dendrites (large, slow, opaque — Rasmussen 1999 "dry" curve); as the
     air warms toward the melting point they rime, aggregate and collapse
     into denser wet flakes with ~4× less cross-section per unit mass. */
  const wet = Math.min(1, Math.max(0, (T + 2) / 3.5));
  const betaRain = rainExtinction(R), betaSnow = snowExtinction(R, wet);
  WX.extinction = betaRain * (1 - snow) + betaSnow * snow;
  WX.visibilityM = visibility(WX.extinction);
  /* snow does not ring the surface and hardly roughens it: flakes melt on
     contact with a > 0 °C sea without a crater */
  WX.ringMSS = ringWaveMSS(R) * (1 - snow);
  WX.eddyViscosity = rainEddyViscosity(R) * (1 - snow);
  WX.dropFluxVisible = dropFlux(R, 0.8);
  WX.ringFlux = dropFlux(R, 2.0) * (1 - snow);
  WX.beaufort = beaufort(P.windSpeed);
  WX.sunDim = R > 0 ? sunDimming(WX.extinction, P.sunElev) : 1;

  /* Ground wetness memory.  Sand/rock darken within ~10 s of the first
     drops (1 mm/h = 2.8e-4 mm/s; a monolayer film is ~1e-2 mm) and dry
     over minutes (evaporation ~0.2 mm/h in cool damp air → a 0.1 mm film
     lasts ~30 min; we use 4 min so the effect is legible in a session).
     Snow does not wet until it melts, so the liquid fraction only. */
  const liquid = R * (1 - snow);
  const soak = 1 - Math.exp(-dt * Math.min(1, liquid) / 10);
  const dry  = 1 - Math.exp(-dt / 240);
  WX.groundWet = liquid > 0.05 ? WX.groundWet + (1 - WX.groundWet) * soak
                               : WX.groundWet * (1 - dry);

  /* lightning: Poisson flashes while the rain is convective (≥ 10 mm/h).
     Reference captures must stay deterministic — no flashes in repro. */
  WX.flash *= Math.exp(-dt / 0.12);
  if (WX.flash < 1e-3) WX.flash = 0;
  const conv = Math.max(0, R - 10);
  if (conv > 0 && F.lightning !== false && !REPRO_MODE){
    flashTimer += dt;
    if (flashTimer >= nextFlashIn){
      flashTimer = 0;
      const meanInterval = Math.min(60, Math.max(4, 60 * 10 / conv));
      nextFlashIn = -Math.log(Math.max(random(), 1e-6)) * meanInterval;   // exponential gap
      /* flash somewhere on the horizon, 1–8 km away, low elevation */
      const az = random() * Math.PI * 2, distKm = 1 + random() * 7;
      const el = 0.08 + random() * 0.25;
      WX.flashDir = [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
      WX.flash = 0.6 + 0.4 * random();
      WX.thunderQueue.push({ at: simTime + distKm * 1000 / 343, loud: 1 / (1 + distKm * 0.35) });
    }
  } else {
    flashTimer = 0;
  }
  return WX;
}

/* Thunder cues whose sound has arrived by `simTime` (consumed by audio). */
export function takeThunder(simTime){
  const due = [];
  for (let i = WX.thunderQueue.length - 1; i >= 0; i--){
    if (WX.thunderQueue[i].at <= simTime) due.push(...WX.thunderQueue.splice(i, 1));
  }
  return due;
}

/* ── Real-world weather presets ────────────────────────────────────────
   Each one is a documented sea state: climatological U10, fetch, rain
   rate, cloud cover, air temperature, sun elevation for the given place
   and season.  Values are meteorological, not artistic — the look must
   emerge from the physics downstream (ocean/weather.js derives Hs/Tp/
   whitecaps from U10+fetch when P.weatherCoupled is on; this module
   derives everything precipitation does). */
export const WEATHER_PRESETS = {
  'Тропический ливень (Мальдивы, ЮЗ муссон)': {
    /* SW-monsoon squall at Malé (May–Oct): convective cells 30–50 mm/h,
       12 m/s gusts, 28 °C, near-full stratocumulus/cumulonimbus deck;
       visibility ~1 km inside the shaft (Maldives Met Service climatology) */
    windSpeed: 12, fetch: 400, rain: 40, airTemp: 28, cloudCover: 0.92,
    turbidity: 6, sunElev: 35, clarity: 1.4, fog: 0.2
  },
  'Морось в Ла-Манше (Плимут, ноябрь)': {
    /* stratus drizzle 0.4 mm/h, 8 m/s SW, 9 °C, 100 % cover, low sun
       (Met Office Plymouth Mount Batten Nov normals: 9.3 °C, 110 mm/mo) */
    windSpeed: 8, fetch: 300, rain: 0.4, airTemp: 9, cloudCover: 1.0,
    turbidity: 4, sunElev: 14, clarity: 0.6, fog: 0.9
  },
  'Снежный шквал (Лофотены, февраль)': {
    /* Arctic snow shower: 2 mm/h liquid equivalent, −3 °C, 15 m/s NW,
       visibility a few hundred metres (Norwegian Met Institute, Røst) */
    windSpeed: 15, fetch: 500, rain: 2, airTemp: -3, cloudCover: 0.95,
    turbidity: 3, sunElev: 6, clarity: 1.2, fog: 0.4
  },
  'Гроза в Мексиканском заливе': {
    /* summer afternoon thunderstorm: 25 mm/h, 16 m/s outflow gusts, 24 °C
       under the anvil, cumulonimbus 0.85; lightning every ~40 s */
    windSpeed: 16, fetch: 250, rain: 25, airTemp: 24, cloudCover: 0.85,
    turbidity: 5, sunElev: 28, clarity: 0.9, fog: 0.3
  },
  'Пассат (Барбадос, ясно)': {
    /* NE trade wind, 7 m/s, 27 °C, 0.3 fair-weather cumulus, dry — the
       control point where every precipitation term must be exactly zero */
    windSpeed: 7, fetch: 1000, rain: 0, airTemp: 27, cloudCover: 0.30,
    turbidity: 2.5, sunElev: 55, clarity: 1.8, fog: 0.15
  }
};

export function applyWeatherPreset(name){
  const w = WEATHER_PRESETS[name];
  if (!w) return false;
  Object.assign(P, w);
  return true;
}
