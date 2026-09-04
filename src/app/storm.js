/* ══════════════════════════════════════════════════════════════════════
   STORM STATE — lightning flashes + rain soak of the ground
   ══════════════════════════════════════════════════════════════════════
   One coupled state for everything the storm does BEYOND the rain streaks
   (app/rain.js) and the wave/rain coupling (ocean/surface.js).  Two outputs:

     flash      0..1 luminous multiplier of the whole sky/cloud/water chain
     groundWet  0..1 rain soak of the island (drives terrain.js Lagarde model)

   Both are pure functions of simulation time, so reference captures stay
   bit-reproducible under the fixed-dt repro loop.

   ── Lightning physics ─────────────────────────────────────────────────
   A real negative cloud-to-ground flash is not a single pulse: it is a
   MULTI-STROKE sequence — the first return stroke, then 2-5 re-strikes
   riding the same ionised channel, each ~0.5 kA..30 kA, the whole flash
   lasting 0.2-2 s (Rakov & Uman, "Lightning: Physics and Effects",
   Cambridge Univ. Press 2003, ch. 4/9).  The eye reads a single-exponential
   "camera flash" as fake precisely because it lacks the re-strike stutter,
   so the envelope here is a sum of exponentially-decaying strokes:

       I(t) = Σ_j  a_j · exp(-(t - t0_j)/τ)      for t > t0_j

   with τ = 140 ms (intermediate stroke light decay; Rakov & Uman tabulate
   tens-to-hundreds of ms), the first stroke strongest, re-strikes spaced
   60-180 ms apart with 30-60 % amplitude (their measured inter-stroke
   intervals and relative amplitude ranges, ibid.).

   ── Flash RATE vs rain rate ───────────────────────────────────────────
   Deep convective cells produce both heavy rain and lightning; the
   correlation of flash density with precipitation is well documented
   (e.g. Zipser 1994, "Deep cumulonimbus cloud systems in the tropics with
   large radar-bright anvils but no lightning" — the exception that proves
   the coupling).  We map P.rain (mm/h) → mean inter-flash period:
   light rain (≈6 mm/h) never flashes, a hurricane-rate 55 mm/h cell
   flashes every ~3.5 s.  The schedule is drawn from the SEEDED random()
   stream (app/random.js), so captures are deterministic.

   ── Ground soak ───────────────────────────────────────────────────────
   The terrain wetness follows a first-order relaxation toward a rain-rate
   dependent steady state:  dwet/dt = (wet_ss(R) − wet)/τ,  with the fill
   time constant (≈9 s) deliberately shorter than the drying one (≈30 s):
   asphalt/sand films reach saturation in minutes of rain but take much
   longer to evaporate (the standard wet-surface hysteresis; see Lagarde,
   "Water Drop 3b — Physically based wet surfaces", 2014, and Lagarde &
   de Rousiers, "Moving Frostbite to PBR 3.0", SIGGRAPH 2014, §5.5).
   Reference scenes are steady-state views, so syncUniforms pre-warms the
   state to wet_ss at scene start — a camera crew arriving mid-storm. */
import { random } from './random.js';

const TAU_STROKE = 0.14;              // s — single stroke light decay
const WET_FILL_T = 9.0;               // s — soak time constant
const WET_DRY_T  = 30.0;              // s — drying time constant (hysteresis)

/* active strokes: [{t0, a}] in simulation time; pruned when dead */
let strokes = [];
/* next strike time; ∞ = no lightning (rain too light) */
let nextAt = Infinity;
let period = Infinity;
/* rain-soak state */
let wet = 0, wetSS = 0;
let lastT = null;

/* mean inter-flash period (s) for a rain rate R mm/h.  6 mm/h and below
   reads as a steady non-convective rain — no lightning.  55 mm/h (the
   storm preset) → 3.5 s, i.e. a very active cell. */
export function flashPeriod(R){
  if (R < 6.0) return Infinity;
  const k = Math.min(1, (R - 6) / 49);        // 0 at 6 mm/h … 1 at 55
  return 11.0 - 7.5 * k;                      // 11 s → 3.5 s
}

/* steady-state ground wetness for rain rate R (0..1).  Saturates just
   above 12 mm/h — a real downpour keeps every porous surface at film
   saturation. */
export function wetSteadyState(R){ return Math.min(1, R / 12); }

/* advance the state to simulation time t (seconds).  dt comes from the
   caller's clock; repro's fixed dt makes this bit-reproducible. */
export function updateStorm(t, rain){
  if (lastT === null) lastT = t;
  const dt = Math.max(0, t - lastT);
  lastT = t;

  /* schedule: the first stroke lands 0.78 s after the cell "arrives" —
     ~2 frames before capture frame 48 of the 60 Hz repro clock (avoiding
     a float-exact tie between the accumulated sim clock and nextAt), so
     the storm reference views show an active, slightly-decayed stroke.
     Then period-to-period with the seeded stream. */
  const p = flashPeriod(rain);
  if (p !== period){
    period = p;
    nextAt = (p === Infinity) ? Infinity : t + 0.78;
  }
  if (t >= nextAt){
    /* multi-stroke sequence: first stroke + 2-4 re-strikes */
    const nRestrikes = 2 + Math.floor(random() * 3);        // 2..4
    strokes.push({ t0: t, a: 1.0 });
    let t0 = t;
    for (let j = 0; j < nRestrikes; j++){
      t0 += 0.06 + random() * 0.12;                          // 60..180 ms
      strokes.push({ t0, a: 0.30 + random() * 0.30 });       // 30..60 %
    }
    nextAt = t + period * (0.75 + random() * 0.5);
  }
  strokes = strokes.filter(s => t - s.t0 < TAU_STROKE * 8);
  const flash = strokes.reduce((I, s) => {
    const a = t - s.t0;
    return a >= 0 ? I + s.a * Math.exp(-a / TAU_STROKE) : I;
  }, 0);

  /* ground soak: first-order relaxation with hysteresis (fill ≠ dry) */
  wetSS = wetSteadyState(rain);
  const tau = wetSS > wet ? WET_FILL_T : WET_DRY_T;
  wet += (wetSS - wet) * (1 - Math.exp(-dt / tau));

  return { flash: Math.min(1.35, flash), wet };
}

/* pre-warm for steady-state reference scenes: the crew arrived mid-storm */
export function prewarmStorm(rain){
  wet = wetSteadyState(rain);
  lastT = null;
}

export function resetStorm(){
  strokes = []; nextAt = Infinity; period = Infinity;
  wet = 0; wetSS = 0; lastT = null;
}
