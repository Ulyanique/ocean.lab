/* ── gravity-capillary dispersion — shared by spectrum synthesis and
   time evolution so group velocity and phase speed stay consistent.
   w²(k) = (g·k + (σ/ρ)·k³)·tanh(k·D)  with σ/ρ = 7.4e-5 m³/s² (seawater) */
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
