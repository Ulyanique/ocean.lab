/* ── Kelvin wake: analytic wedge solution in arc coordinates ──────────
   The boat runs a circle of radius uBoatR around the origin, which makes
   the wake EXACT in arc coordinates: s = arc length behind the boat
   along its course, q = signed radial offset from the course line. The
   classic Kelvin pattern lives in (s,q):
   - transverse waves: k₀ = g/U², crests curving back (parabolic phase),
     confined to the 19.47° wedge by the (1−t²)^½ envelope
   - divergent waves: shorter, hugging the wedge arms (|t|≈1), crests
     nearly parallel to the arm
   Same chunk serves the vertex shader (displacement) and the fragment
   shader (normal gradient + foam gating). No noise dependencies. */
export const GL_WAKE = `
uniform float uWakeAmp, uBoatPhase, uBoatR, uBoatU;
vec2 wakeCoords(vec2 wp){
  float th = atan(wp.y, wp.x);
  float s  = mod(uBoatPhase - th, 6.2831853)*uBoatR;   // arc behind the boat
  float q  = length(wp) - uBoatR;                      // lateral offset
  return vec2(s, q);
}
float wakeH(vec2 wp){
  vec2 sq = wakeCoords(wp);
  float s = sq.x, q = sq.y, aq = abs(q);
  /* C1 envelopes, not hard cutoffs.

     The fragment shader takes a NUMERIC GRADIENT of wakeH to bend the
     normal, so any discontinuity in height becomes an infinite derivative
     and shows up as a hard bright seam along the wedge arms and a visible
     line where the tail is cut. Widen the skirt and fade out instead of
     returning 0 abruptly (adopted from arena/01a056eb, which hit the same
     artefact). */
  if (s <= 0.0 || s >= 520.0) return 0.0;
  float wedge = 0.36397*s;                 // tan 20°: wedge + a little skirt
  if (aq >= wedge + 18.0) return 0.0;
  float t   = clamp(q/max(wedge, 1e-3), -1.0, 1.0);
  float k0  = 9.81/max(uBoatU*uBoatU, 4.0);
  /* constant steepness: wave height scales with wavelength (∝ U²), so the
     wedge reads identically at 3 m/s and at 14 m/s instead of vanishing
     into millimetre ripples when the boat slows down */
  float aScale = clamp(uBoatU*uBoatU/49.0, 0.25, 2.2);
  float att = aScale*exp(-s*0.005)/(1.0 + s*0.012);
  /* transverse system */
  float trans = cos(k0*(s + 0.4*q*q/max(s, 6.0)))*sqrt(sat(1.0 - t*t));
  /* divergent system, peaked at the arms */
  float dvg = cos(k0*2.83*(s - aq*2.598))*exp(-pow((abs(t) - 0.92)*4.2, 2.0));
  /* Smooth head/tail and lateral falloff: the wedge now dies away instead
     of being clipped, so the numeric-gradient normal stays finite. */
  float headFade = smoothstep(0.0, 16.0, s)*(1.0 - smoothstep(420.0, 520.0, s));
  float sideFade = 1.0 - smoothstep(wedge + 2.0, wedge + 18.0, aq);
  return uWakeAmp*att*(trans*0.30 + dvg*0.34)*headFade*sideFade;
}
`;
