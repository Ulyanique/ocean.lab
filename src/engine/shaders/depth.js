/* ── linear depth reconstruction ─────────────────────────────────────── */
export const GL_DEPTH = `
uniform float uNear;
uniform float uFar;
float linearZ(float d){
  float z = d*2.0 - 1.0;
  return (2.0*uNear*uFar)/(uFar + uNear - z*(uFar - uNear));
}
`;
