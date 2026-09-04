/* ── parametric surf: shoaling breaker on the island shelf ────────────
   Phase rides on √depth: in shallow water c = √(g·d), so for a
   constant-period wave the accumulated phase ∫k·ds ∝ √d — fronts follow
   depth contours (refraction toward the shore for free) and the
   wavelength shortens as depth drops. Amplitude grows by Green's law
   d^(-1/4); breaking caps it at the McCowan criterion H ≈ 0.78·d, and
   the clipped excess becomes the foam signal.
   Requires: bedAt(vec2), uSurf, uTime. Returns vec3(phase, amp, brk)
   and adds the displacement in-place. */
export const GL_SURF = `
vec3 surfDisplace(vec2 pxz, float bed, inout vec3 disp){
  if (uSurf < 0.001 || bed < -14.0 || bed > 0.5) return vec3(0.0);
  const float GS = 9.81;
  float dw  = max(-bed, 0.25);                    // local water depth
  float om  = 0.90;                               // ~7 s breaker period
  /* 2D turbulent phase warping so breaker lines curve naturally instead of forming rigid ruler rings */
  float phNoise = 1.85*fbm(pxz*0.048 + vec2(uTime*0.04, -uTime*0.03), 3)
                + 0.75*sin(pxz.x*0.028 - pxz.y*0.035 + uTime*0.12);
  float ph  = 2.0*om*sqrt(dw/GS)*10.0 - uTime*om + phNoise;
  /* alongshore amplitude modulation for organic breaker gaps */
  float mod1 = 0.75 + 0.35*fbm(pxz*0.025 + vec2(uTime*0.08), 2);
  float A   = 0.42*pow(3.5/dw, 0.25)*uSurf*mod1;  // Green's-law shoaling
  float Ab  = min(A, 0.39*dw);                    // McCowan cap (H=2A)
  float brk = sat((A - Ab)/max(A, 1e-4)*2.2);     // clipped excess → breaking
  /* asymmetric profile: sharp forward-leaning crest, flat trough */
  float cph  = cos(ph);
  float prof = pow(0.5 + 0.5*cph, 3.0)*1.7 - 0.35;
  float fade = smoothstep(0.5, -3.0, bed);        // engage over the shelf
  disp.y += Ab*prof*fade;
  /* onshore orbital surge (toward shallower water = -grad depth) */
  vec2 g2 = vec2(bedAt(pxz + vec2(6.0, 0.0)) - bedAt(pxz - vec2(6.0, 0.0)),
                 bedAt(pxz + vec2(0.0, 6.0)) - bedAt(pxz - vec2(0.0, 6.0)));
  vec2 shoreDir = normalize(g2 + vec2(1e-5));
  disp.xz += shoreDir*Ab*sin(ph)*0.9*fade;
  return vec3(ph, Ab*fade, brk*fade);
}
`;
