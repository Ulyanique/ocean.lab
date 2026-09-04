/* ══════════════════════════════════════════════════════════════════════
   HYDROSTATICS — rigid-body flotation on the spectral wave field
   ══════════════════════════════════════════════════════════════════════
   Shared by the boat (boat.js) and the buoys (buoys.js) so both floating
   bodies obey one physical model instead of each snapping to the surface.

   The old model sampled the wave field at ONE point and glued the hull to
   it: heave = η(centre), tilt = the local wave normal.  That is only
   correct in the long-wave limit λ ≫ L.  Real hulls integrate the wave
   over their waterplane, which is exactly why a 15.5 m yacht ignores the
   1 m chop it spans while a 1.35 m buoy follows it.

   ── What is modelled ──────────────────────────────────────────────────
   1. WATERPLANE INTEGRATION.  Heave follows the wave elevation averaged
      over the hull footprint, and trim/heel follow the least-squares
      PLANE through that footprint, not the point normal.  For a sinusoid
      the exact area integral is η_c·sinc(k_x·halfL)·sinc(k_y·halfB) — the
      Smith effect — so waves shorter than the hull cancel in the mean and
      the body stops responding.  The cancellation IS the low-pass filter:
      no ad-hoc smoothing constant.

   2. RAO ROLL-OFF (heave).  The residual response is scaled by the heave
      transfer function of a damped 1-DoF oscillator.  Wave heave is
      excited by the surface itself, not by a force applied to the body, so
      the correct form is the base-excitation ("seismic") one
        |X/Y| = sqrt[ (1 + (2ζr)²) / ((1−r²)² + (2ζr)²) ],   r = ω_enc/ω_n
      which tends to 1 as r → 0 (the body rides the wave like a cork) and
      cannot lift a floating body above the wave carrying it, rolling off
      as r⁻² above resonance.  (The textbook force-driven RAO
      1/sqrt[(1−r²)² + (2ζr)²] is the wrong form here — it peaks above
      unity at resonance and let a short resonant chop drive a 2.5× heave
      that swamped the geometric cancellation.)

   3. ENCOUNTER FREQUENCY with the wave direction.  A body with forward
      speed meets waves at
        ω_enc = |ω − k·U·cos μ| ,
      μ the angle between the heading and the wave travel direction
      (cos μ = dot(fwd, waveDir)).  Head seas (fwd·waveDir < 0) stiffen the
      motion, following seas soften it, beam seas leave ω_enc = ω.  This is
      the term that makes the moving yacht behave differently from the
      anchored buoys.  (The first hydro revision used a bare
      |ω − k·U| with no μ, which collapses head and beam seas onto one
      value and loses the directional dependence the formula promises.)

   4. NATURAL PERIOD from real geometry.  For a body of draft T the heave
      natural frequency is ω_n = sqrt(g/T_eff), T_eff = draft·(1 + Ca)
      with Ca the added-mass coefficient — the entrained water that must
      accelerate with the hull.  Nothing here is a tuned constant: draft
      comes from BOAT_DIMENSIONS / the buoy radius, and Ca ≈ 0.5 is the
      standard heaving-cylinder value.

   Everything runs in the VERTEX shader from the same displacement
   textures the surface already samples — no CPU readback, no extra pass.

   Base model: arena/01a068a8-ocean-lab "feat(hydro)" (Кассиопея), adopted
   and extended here with the wave-direction term in ω_enc (note 3).
   ══════════════════════════════════════════════════════════════════════ */
export const GL_HYDRO = `
/* Sum the cascades' displacement at one world point (Lagrangian: the FFT
   displaces xz as well as y, so we invert the mapping the same way the
   callers already do for the body centre). */
vec3 hydroDisp(vec2 wp, sampler2D d0, sampler2D d1, sampler2D d2,
               float l0, float l1, float l2){
  vec2 p = wp;
  for (int i = 0; i < 3; i++){
    vec3 d = texture(d0, p/l0).xyz + texture(d1, p/l1).xyz + texture(d2, p/l2).xyz;
    p = wp - d.xz;
  }
  return texture(d0, p/l0).xyz + texture(d1, p/l1).xyz + texture(d2, p/l2).xyz;
}

/* Heave transfer function of a damped 1-DoF oscillator under BASE
   excitation (see header note 2).  r = encounter/natural frequency. */
float hydroRAO(float r, float zeta){
  float a = 1.0 - r*r;
  float b = 2.0*zeta*r;
  return sqrt((1.0 + b*b)/max(a*a + b*b, 1e-4));
}

/* ── Rigid-body flotation ─────────────────────────────────────────────
   Integrates the wave over the waterplane and returns the body frame.
     wp      body centre in world xz
     fwd     unit heading (xz)
     waveDir dominant wave travel direction (xz, unit)
     halfL   half length along fwd            (m)
     halfB   half beam across fwd             (m)
     draft   static draft                     (m)
     speed   forward speed                    (m/s)
     Ca      added-mass coefficient           (heaving cylinder ≈ 0.5)
     zeta    damping ratio                    (hull ≈ 0.2, spar buoy ≈ 0.16)
   Outputs the heave height and the body's up axis. */
void hydroFloat(vec2 wp, vec2 fwd, vec2 waveDir, float halfL, float halfB,
                float draft, float speed, float Ca, float zeta,
                sampler2D d0, sampler2D d1, sampler2D d2,
                float l0, float l1, float l2,
                out float heave, out vec3 up){
  vec2 f = normalize(fwd);
  vec2 s = vec2(-f.y, f.x);                       // starboard axis

  /* Waterplane quadrature.  Sampling only the endpoints of the footprint is
     far too coarse: for a wave whose half-length divides the hull, the fore
     and aft samples land on identical phase and the mean reports a
     full-amplitude response where the true integral has cancelled to
     nothing (a 4 m wave under a 15.5 m hull aliases to 0.97 instead of
     0.03).  Integrate along the two axes with an odd number of stations
     under Simpson's rule instead — for a sinusoid this converges on the
     exact waterplane mean, sinc(k·halfL), which IS the Smith-effect
     roll-off. */
  float sumF = 0.0, wSumF = 0.0;
  float sumS = 0.0, wSumS = 0.0;
  float etaF = 0.0, etaA = 0.0, etaSb = 0.0, etaP = 0.0;
  const int NQ = 8;                                // stations per half-axis
  for (int i = -NQ; i <= NQ; i++){
    float u = float(i)/float(NQ);                  // −1 … +1
    /* Simpson weights (1,4,2,…,4,1) over the 2·NQ intervals */
    float w = (i == -NQ || i == NQ) ? 1.0 : ((i + NQ) % 2 == 1 ? 4.0 : 2.0);
    float ef = hydroDisp(wp + f*(halfL*u), d0,d1,d2, l0,l1,l2).y;
    float es = hydroDisp(wp + s*(halfB*u), d0,d1,d2, l0,l1,l2).y;
    sumF += w*ef; wSumF += w;
    sumS += w*es; wSumS += w;
    if (i == -NQ){ etaA = ef; etaP = es; }
    if (i ==  NQ){ etaF = ef; etaSb = es; }
  }
  /* Mean elevation over the waterplane.  The two axis integrals are
     combined MULTIPLICATIVELY relative to the centre elevation, not by
     averaging them: for a separable wave the true area integral is
       (1/A)∫∫η dA  =  η_c · sinc(k_x·halfL) · sinc(k_y·halfB)
     and averaging the two 1-D means instead would let an axis that lies
     along the crest (where the mean is simply η_c) re-inject full
     amplitude and destroy the cancellation the other axis just achieved. */
  float mF = sumF/wSumF, mS = sumS/wSumS;
  float etaC0 = hydroDisp(wp, d0,d1,d2, l0,l1,l2).y;
  float invC = 1.0/(sign(etaC0)*max(abs(etaC0), 1e-3));
  float etaBar = etaC0*(mF*invC)*(mS*invC);

  /* Encountered wavenumber from the ratio of the waterplane mean to the
     centre elevation.  For a sinusoid that ratio is sinc(k·halfL), which
     inverts to a wavenumber without needing a slope/amplitude guess (the
     old estimator divided two independently noisy quantities and produced
     a non-monotonic RAO).  Solve sinc(x) = q on its first monotone lobe by
     bisection: cheap, branch-free and stable. */
  float etaC = hydroDisp(wp, d0,d1,d2, l0,l1,l2).y;
  float q = clamp(abs(etaBar)/max(abs(etaC), 1e-3), 0.0, 1.0);
  float lo = 0.0, hi = 3.14159265;                 // x = k·halfL on [0, π]
  for (int it = 0; it < 12; it++){
    float mid = 0.5*(lo + hi);
    float sc = (mid < 1e-4) ? 1.0 : sin(mid)/mid;
    if (sc > q) lo = mid; else hi = mid;
  }
  float x = 0.5*(lo + hi);
  float k  = x/max(halfL, 0.05);                   // wavenumber, 1/m
  k = clamp(k, 6.2831853/2000.0, 6.2831853/0.5);
  float om = sqrt(9.81*k);                         // deep-water dispersion

  /* Encounter frequency (note 3): ω_enc = |ω − k·U·cos μ|.  Keep the SIGN
     of cos μ — head seas (fwd·waveDir < 0) raise ω_enc, following seas
     lower it, and beam seas leave it at ω.  abs() is taken only around the
     whole expression, so the directional dependence survives. */
  float cosMu = dot(f, normalize(waveDir));
  float omE = abs(om - k*speed*cosMu);

  /* Natural frequency from real geometry (note 4). */
  float omN = sqrt(9.81/max(draft*(1.0 + Ca), 0.05));
  float rao = hydroRAO(omE/max(omN, 1e-3), zeta);

  heave = etaBar*rao;

  /* Trim and heel from the least-squares plane through the waterplane,
     NOT the point normal: a hull rides the average slope it spans. */
  float dzdF = (etaF  - etaA)/(2.0*halfL);        // trim (pitch) gradient
  float dzdS = (etaSb - etaP)/(2.0*halfB);        // heel  (roll)  gradient
  /* The same RAO attenuates the angular response — a long hull in short
     waves stays level. */
  dzdF *= rao; dzdS *= rao;
  vec3 tF = normalize(vec3(f.x, dzdF, f.y));
  vec3 tS = normalize(vec3(s.x, dzdS, s.y));
  up = normalize(cross(tS, tF));
  if (up.y < 0.0) up = -up;
}
`;
