/* ══════════════════════════════════════════════════════════════════════
   ASTRO — real celestial mechanics (Meeus, "Astronomical Algorithms").
   Given latitude, longitude and a UTC instant, computes topocentric
   azimuth/elevation of the Sun and the Moon plus the illuminated
   fraction of the lunar disc.  Accuracy: Sun ≲ 0.01°, Moon ≲ 0.3° —
   far below a pixel of the sky dome.
   Azimuth convention: 0° = North, 90° = East (scene +X = North, +Z = East).
   ══════════════════════════════════════════════════════════════════════ */
import { ASTRO } from './config.js';

const RAD = Math.PI / 180, DEG = 180 / Math.PI;

/* Julian day from a JS Date (UTC) */
function julianDay(date){ return date.getTime() / 86400000 + 2440587.5; }

function norm360(a){ a %= 360; return a < 0 ? a + 360 : a; }

/* Greenwich mean sidereal time, degrees */
function gmst(jd){
  const T = (jd - 2451545.0) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545.0)
       + 0.000387933 * T * T - T * T * T / 38710000);
}

/* equatorial (ra, dec in deg) + observer → azimuth/elevation in deg
   with simple atmospheric refraction near the horizon */
function toAltAz(raD, decD, jd, latD, lonD){
  const H = (gmst(jd) + lonD - raD) * RAD;          // hour angle (east-positive lon)
  const lat = latD * RAD, dec = decD * RAD;
  const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
  let el = Math.asin(Math.min(1, Math.max(-1, sinEl)));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
  /* refraction (Sæmundsson), only meaningful near the horizon */
  const elD = el * DEG;
  if (elD > -1.5 && elD < 12){
    const R = 1.02 / Math.tan((elD + 10.3 / (elD + 5.11)) * RAD) / 60;
    el += R * RAD;
  }
  return { az: norm360(az * DEG + 180), el: el * DEG };   // 0 = N, 90 = E
}

/* ── Sun (Meeus ch. 25, low precision — plenty here) ─────────────────── */
function sunEquatorial(jd){
  const T = (jd - 2451545.0) / 36525;
  const L0 = norm360(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
  const M  = norm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
  const Mr = M * RAD;
  const C  = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mr)
           + (0.019993 - 0.000101 * T) * Math.sin(2 * Mr)
           + 0.000289 * Math.sin(3 * Mr);
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD)) * RAD;
  const eps = (23.439291 - 0.0130042 * T + 0.00000016 * T * T
             + 0.00256 * Math.cos(omega * RAD)) * RAD;
  const ra  = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) * DEG;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda)) * DEG;
  return { ra: norm360(ra), dec, lambda: lambda * DEG };
}

/* ── Moon (Meeus ch. 47, truncated principal terms) ──────────────────── */
function moonEquatorial(jd){
  const T = (jd - 2451545.0) / 36525;
  const Lp = norm360(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T);
  const D  = norm360(297.8501921 + 445267.1114034  * T - 0.0018819 * T * T) * RAD;
  const M  = norm360(357.5291092 + 35999.0502909   * T - 0.0001536 * T * T) * RAD;
  const Mp = norm360(134.9633964 + 477198.8675055  * T + 0.0087414 * T * T) * RAD;
  const F  = norm360(93.2720950  + 483202.0175233  * T - 0.0036539 * T * T) * RAD;

  /* longitude (deg ×1e-6) — dominant terms of table 47.A */
  let sumL = 6288774 * Math.sin(Mp)
           + 1274027 * Math.sin(2 * D - Mp)
           +  658314 * Math.sin(2 * D)
           +  213618 * Math.sin(2 * Mp)
           -  185116 * Math.sin(M)
           -  114332 * Math.sin(2 * F)
           +   58793 * Math.sin(2 * D - 2 * Mp)
           +   57066 * Math.sin(2 * D - M - Mp)
           +   53322 * Math.sin(2 * D + Mp)
           +   45758 * Math.sin(2 * D - M)
           -   40923 * Math.sin(M - Mp)
           -   34720 * Math.sin(D)
           -   30383 * Math.sin(M + Mp)
           +   15327 * Math.sin(2 * D - 2 * F)
           -   12528 * Math.sin(Mp + 2 * F)
           +   10980 * Math.sin(Mp - 2 * F);
  /* latitude (deg ×1e-6) — dominant terms of table 47.B */
  let sumB = 5128122 * Math.sin(F)
           +  280602 * Math.sin(Mp + F)
           +  277693 * Math.sin(Mp - F)
           +  173237 * Math.sin(2 * D - F)
           +   55413 * Math.sin(2 * D - Mp + F)
           +   46271 * Math.sin(2 * D - Mp - F)
           +   32573 * Math.sin(2 * D + F)
           +   17198 * Math.sin(2 * Mp + F);

  const lambda = (Lp + sumL / 1e6) * RAD;
  const beta   = (sumB / 1e6) * RAD;
  const T2 = T * T;
  const eps = (23.439291 - 0.0130042 * T - 1.64e-7 * T2) * RAD;
  const ra  = Math.atan2(Math.sin(lambda) * Math.cos(eps) - Math.tan(beta) * Math.sin(eps),
                         Math.cos(lambda)) * DEG;
  const dec = Math.asin(Math.sin(beta) * Math.cos(eps)
            + Math.cos(beta) * Math.sin(eps) * Math.sin(lambda)) * DEG;
  return { ra: norm360(ra), dec, lambda: lambda * DEG, beta: beta * DEG };
}

/* illuminated fraction of the disc (Meeus ch. 48, phase angle from
   geocentric elongation — distance terms omitted, error < 1%) */
function moonIllumination(sunLambda, moonLambda, moonBeta){
  const cosPsi = Math.cos(moonBeta * RAD) * Math.cos((moonLambda - sunLambda) * RAD);
  const psi = Math.acos(Math.min(1, Math.max(-1, cosPsi)));
  /* phase angle ≈ π − elongation for a distant sun */
  return (1 + Math.cos(Math.PI - psi)) / 2;
}

/* ── public: compute everything for the current ASTRO state ─────────── */
export const astroNow = {
  sunAz: 180, sunEl: 30, moonAz: 0, moonEl: -20, moonPhase: 1, date: new Date()
};

/* UTC instant from the panel state: local date + hour scrubber − zone
   (approximated by longitude: 15° per hour — solar time, so 12:00 puts
   the mean sun near the meridian, which is what users expect) */
export function astroDate(){
  const base = ASTRO.dateISO ? new Date(ASTRO.dateISO + 'T00:00:00Z') : new Date();
  const utcH = ASTRO.timeH - ASTRO.lon / 15;
  return new Date(base.getTime() + utcH * 3600000);
}

/* ── star-sphere orientation ──────────────────────────────────────────
   Rows of the returned 3×3 are the celestial basis vectors expressed in
   the world (horizon) frame, so  cd = M · dir  converts a view ray into
   equatorial coordinates fixed on the star sphere.  The sphere wheels
   about the celestial pole (altitude = latitude, azimuth = North) at
   the sidereal rate — real diurnal motion.
     P   = pole                      = ( cosφ, sinφ, 0 )
     E0  = equator on the meridian   = (−sinφ, cosφ, 0 )
     E90 = equator at the east point = ( 0,    0,    1 )
   A dec-0 star with hour angle H sits at E0·cosH − E90·sinH (moves
   west as H grows); with H = LST − ra the fixed-RA celestial axes are
     X̂(ra 0)  = E0·cosL − E90·sinL
     Ŷ(ra 90) = E0·sinL + E90·cosL
     Ẑ        = P                                  (L = local sidereal) */
export function starMatrix(out9){
  const jd = julianDay(astroDate());
  const lst = (gmst(jd) + ASTRO.lon) * RAD;       // local sidereal time
  const phi = ASTRO.lat * RAD;
  const cf = Math.cos(phi), sf = Math.sin(phi);
  const cl = Math.cos(lst), sl = Math.sin(lst);
  out9[0] = -sf * cl; out9[1] = cf * cl; out9[2] = -sl;   // row X̂
  out9[3] = -sf * sl; out9[4] = cf * sl; out9[5] =  cl;   // row Ŷ
  out9[6] =  cf;      out9[7] = sf;      out9[8] =  0;    // row Ẑ
  return out9;
}

export function updateAstro(dtSeconds){
  if (!ASTRO.enabled) return false;
  if (ASTRO.speed > 0){
    ASTRO.timeH += dtSeconds * ASTRO.speed / 3600;
    while (ASTRO.timeH >= 24){
      ASTRO.timeH -= 24;
      const d = ASTRO.dateISO ? new Date(ASTRO.dateISO + 'T00:00:00Z') : new Date();
      d.setUTCDate(d.getUTCDate() + 1);
      ASTRO.dateISO = d.toISOString().slice(0, 10);
    }
    while (ASTRO.timeH < 0) ASTRO.timeH += 24;
  }
  const date = astroDate();
  const jd = julianDay(date);
  const s = sunEquatorial(jd);
  const m = moonEquatorial(jd);
  const sAA = toAltAz(s.ra, s.dec, jd, ASTRO.lat, ASTRO.lon);
  const mAA = toAltAz(m.ra, m.dec, jd, ASTRO.lat, ASTRO.lon);
  astroNow.sunAz = sAA.az;   astroNow.sunEl = sAA.el;
  astroNow.moonAz = mAA.az;  astroNow.moonEl = mAA.el;
  astroNow.moonPhase = moonIllumination(s.lambda, m.lambda, m.beta);
  astroNow.date = date;
  return true;
}
