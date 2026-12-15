/* ── First-run GPU tiering ───────────────────────────────────────────────
   Picks sane starting quality from the unmasked renderer string so the very
   first frame is already smooth: software rasterisers (SwiftShader, llvmpipe)
   get the analytic Gerstner path and a low render scale, integrated / mobile
   GPUs start mid-way, discrete GPUs start at native resolution.  Auto-quality
   is switched on in every tier so the scale then converges on the target FPS.
   Only used when there are NO saved settings — a user's own choices win. */
import { Q, F, IS_PHONE } from '../config.js';

export function detectTier(gl){
  let r = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    r = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
  } catch (e) { /* ignore */ }
  const s = r.toLowerCase();
  if (/swiftshader|llvmpipe|softpipe|software|basic render|lavapipe|mesa offscreen/.test(s)) return { tier: 'software', name: r };
  if (IS_PHONE || /mali|adreno|powervr|videocore|apple gpu.*a1\d|intel.*(hd|uhd|iris)|vega 3|vega 6|vega 8/.test(s)) return { tier: 'light', name: r };
  return { tier: 'full', name: r };
}

export function applyTier(gl){
  const t = detectTier(gl);
  Q.auto = true;
  if (t.tier === 'software'){
    Object.assign(Q, { scale: 0.5, targetFps: 30, simRate: 15, cascades: 2, ssrSteps: 8,
      cloudSteps: 16, fogSteps: 16, bloomLevels: 2, meshRings: 140, meshSegs: 220, gerstner: true });
    Object.assign(F, { ssr: false, godRays: false, bloom: false, sss: false, caustics: false,
      buoys: false, birds: false, boat: false, refraction: false });
  } else if (t.tier === 'light'){
    Object.assign(Q, { scale: 0.75, targetFps: 45, simRate: 30, cascades: 2, ssrSteps: 16,
      cloudSteps: 28, fogSteps: 28, bloomLevels: 3, meshRings: 260, meshSegs: 400 });
    Object.assign(F, { ssr: false, caustics: false });
  }
  return t;
}
