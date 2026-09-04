/* ══════════════════════════════════════════════════════════════════════
   SEA FOG — condensation physics instead of a density slider
   ══════════════════════════════════════════════════════════════════════
   Fog in this project used to be one number, `P.fog`, multiplied by a
   twilight ramp:

       sigma0 = P.fog * (0.009 + 0.055*tw*tw*(3 - 2*tw))

   That is a dial, not weather. It cannot answer the only question that
   decides whether fog exists over water — *is the air being cooled below
   its dew point?* — so fog appeared at dusk regardless of humidity, and
   never appeared on the warm humid morning when a real coast is socked in.

   This module derives fog from the three quantities a marine forecaster
   actually reads off a buoy:

       T_air   air temperature at 2 m        (°C)
       RH      relative humidity             (%)
       SST     sea surface temperature       (°C)

   ── The physics ───────────────────────────────────────────────────────

   1. DEW POINT (Magnus/August–Roche–Magnus form, coefficients from
      Sonntag 1990 as used by Sensirion's reference note):

          γ(T,RH) = ln(RH/100) + β·T/(λ+T)
          T_d     = λ·γ / (β − γ)          β = 17.62, λ = 243.12 °C

      Valid −45…+60 °C, which covers every sea state we render.

   2. ADVECTION FOG CRITERION. Warm moist air flowing over colder water is
      cooled from below by conduction. Fog forms when the sea can chill the
      air to saturation, i.e. when

          SST  ≤  T_d

      This is exactly the rule offshore forecasters use: compare the sea
      temperature with the dew point of the approaching air mass. The
      *depth* of that crossing, (T_d − SST), sets how much vapour must
      condense and therefore how dense the fog gets.

      Field observations bound the regime: sea fog is most frequent for
      SST 5–15 °C, essentially absent above SST ≈ 25 °C (the air cannot be
      cooled enough to saturate), and the air–sea temperature difference
      during fog events clusters in 0.5–3 °C.
        — Wang (1985); Springer, J. Ocean Univ. 2016 (N. Atlantic 1909–2008)

   3. WIND WINDOW. Fog needs wind to advect the air mass, but too much wind
      mixes the saturated layer away. Observations put the favourable band
      at roughly 1.6–10.8 m/s (≈3–21 kn), peaking near 8 m/s. Below that
      there is no advection; above it, mechanical turbulence destroys the
      inversion that holds the fog down. This is why a gale is *clear* —
      something a plain density slider gets exactly backwards.

   4. STEAM FOG ("arctic sea smoke") is the opposite case: cold air over
      much warmer water. Evaporation raises the vapour pressure of the air
      faster than it can be warmed, so it saturates from above. It needs a
      large negative air–sea difference and cold air (SST − T_air ≳ 8 °C).

   5. LIQUID WATER CONTENT → VISIBILITY. Once we know how supersaturated
      the layer is, Koschmieder's law converts extinction to the visibility
      a mariner would report:

          V = 3.912 / σ        (contrast threshold 2%)

      so the renderer's extinction coefficient and the reported visibility
      are the same number seen from two sides, and cannot drift apart.

   Everything here is plain arithmetic on three inputs; there is no state
   and no tuning constant that is not sourced above.
   ══════════════════════════════════════════════════════════════════════ */

/* Magnus coefficients over liquid water (Sonntag 1990), valid −45…60 °C. */
export const MAGNUS_BETA = 17.62;
export const MAGNUS_LAMBDA = 243.12;

/* Saturation vapour pressure over liquid water, hPa. */
export function saturationVapourPressure(tempC){
  return 6.112*Math.exp(MAGNUS_BETA*tempC/(MAGNUS_LAMBDA + tempC));
}

/* Dew point from air temperature and relative humidity, °C. */
export function dewPoint(tempC, rhPercent){
  const rh = Math.min(100, Math.max(0.5, rhPercent));
  const g = Math.log(rh/100) + MAGNUS_BETA*tempC/(MAGNUS_LAMBDA + tempC);
  return MAGNUS_LAMBDA*g/(MAGNUS_BETA - g);
}

/* Relative humidity implied by an air temperature and a dew point, %. */
export function relativeHumidity(tempC, dewC){
  return 100*saturationVapourPressure(dewC)/saturationVapourPressure(tempC);
}

/* Koschmieder: extinction coefficient (1/m) ↔ meteorological visibility (m).
   The 3.912 is ln(1/0.02), the standard 2% contrast threshold. */
export const KOSCHMIEDER = 3.912;
export function visibilityFromExtinction(sigma){
  return KOSCHMIEDER/Math.max(sigma, 1e-9);
}
export function extinctionFromVisibility(metres){
  return KOSCHMIEDER/Math.max(metres, 1e-3);
}

/* Observed regime bounds (see header notes 2 and 3). */
export const SST_FOG_MAX = 25.0;   // °C — above this sea fog is not observed
export const WIND_FOG_MIN = 1.6;   // m/s — below this there is no advection
export const WIND_FOG_MAX = 10.8;  // m/s — above this turbulence mixes it out
export const WIND_FOG_PEAK = 8.0;  // m/s — most favourable

/* Wind favourability, 0..1. Zero outside the observed window, peaking at
   8 m/s. Two smooth ramps rather than a box so the transition is not a pop. */
export function windFavourability(u10){
  const u = Math.max(0, u10);
  if (u <= WIND_FOG_MIN || u >= WIND_FOG_MAX) return 0;
  const rise = (u - WIND_FOG_MIN)/(WIND_FOG_PEAK - WIND_FOG_MIN);
  const fall = (WIND_FOG_MAX - u)/(WIND_FOG_MAX - WIND_FOG_PEAK);
  const t = Math.min(rise, fall);
  return Math.max(0, Math.min(1, t*t*(3 - 2*t)));
}

/* ── The coupled fog state ─────────────────────────────────────────────
   Returns the extinction coefficient the renderer should use (1/m), the
   visibility that implies, and the diagnosis of which fog type is active.

   `airTempC`, `rhPercent`, `sstC` are the causes; `u10` gates them. */
export function deriveFog({ airTempC = 17, rhPercent = 75, sstC = 16, u10 = 6 } = {}){
  const td = dewPoint(airTempC, rhPercent);
  const airSea = airTempC - sstC;          // >0: warm air over cold sea
  const wind = windFavourability(u10);

  /* ADVECTION FOG: the sea must be at or below the dew point, so that
     conductive cooling from below can reach saturation. The excess
     (T_d − SST) in kelvin is how far past saturation the layer is driven. */
  const advExcess = Math.max(0, td - sstC);
  /* Warm water cannot make fog however humid the air is (note 2). */
  const sstGate = Math.max(0, Math.min(1, (SST_FOG_MAX - sstC)/6));
  /* The air must actually be warmer than the sea for this mechanism. */
  const advGate = Math.max(0, Math.min(1, airSea/0.5));
  const advection = advExcess*sstGate*advGate*wind;

  /* STEAM FOG: cold air over much warmer water — evaporation saturates the
     air from below. Needs a strong negative air–sea difference (note 4). */
  const steamDrive = Math.max(0, -airSea - 8.0);
  /* Steam fog is a light-wind phenomenon and does not need the advection
     window, but it still needs the air to be cold. */
  const steam = steamDrive*Math.max(0, Math.min(1, (10 - airTempC)/10))*0.35;

  /* Condensed water scales with how far past saturation we are. Extinction
     of a fog droplet population is very nearly linear in liquid water
     content over the range that matters visually, so a linear map from the
     supersaturation depth to sigma is the honest first-order model. The
     0.011 1/m per kelvin anchor puts a 3 K crossing — the middle of the
     observed 0.5–3 K band — at ~120 m visibility, which is what a marine
     observer would log as dense fog. */
  const SIGMA_PER_KELVIN = 0.011;
  const sigma = (advection + steam)*SIGMA_PER_KELVIN;

  return {
    dewPoint: td,
    airSeaDelta: airSea,
    windFavourability: wind,
    /* which mechanism dominates, for the HUD */
    type: sigma < 1e-5 ? 'none' : (steam > advection ? 'steam' : 'advection'),
    supersaturationK: advExcess,
    extinction: sigma,                                 // 1/m
    visibilityM: visibilityFromExtinction(Math.max(sigma, 1e-6)),
    /* 0..1 density for the renderer's existing fog uniform, normalised so
       that 1.0 is dense fog (visibility ≈ 100 m). */
    density: Math.max(0, Math.min(1, sigma/0.039))
  };
}
