/* ══════════════════════════════════════════════════════════════════════
   CLOUD GLSL — strings for the volumetric cloud backend (clouds.js).
   Kept in shaders/ with all other GLSL so tools/glsl-check.mjs can lint
   them without importing three.js. The module side composes them with
   GL_HEAD exactly as before.
   ══════════════════════════════════════════════════════════════════════ */

/* shared uniforms (referenced by the noise/envelope chunk below) */
/* Layer state shared by the screen march, environment cube and shadow map. */
export const GL_CLOUD_LAYER_UNIFORMS = `
uniform vec3 uDrift;
uniform float uBase, uHeight, uHalfXZ, uDensity, uCoverage, uCoverageEdge,
              uNoiseScale, uHeightFalloff, uOvercast;
`;
export const GL_CLOUD_UNIFORMS = `
uniform mat4 uInvProj, uInvView;
uniform vec3 uCamPos, uSunDir;
uniform float uFlash;   // lightning in-cell glow (app/storm.js); the camera
                        // path gets it here, the env path via GL_SKY
${GL_CLOUD_LAYER_UNIFORMS}
`;

/* shared noise/envelope (view march + shadow pass must agree) */
export const GL_CLOUD_NOISE = `
float ch13(vec3 p){
  p = fract(p*0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x*p.y*p.z*(p.x + p.y + p.z));
}
float cvn(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f*f*(3.0 - 2.0*f);
  return mix(
    mix(mix(ch13(i+vec3(0,0,0)), ch13(i+vec3(1,0,0)), f.x),
        mix(ch13(i+vec3(0,1,0)), ch13(i+vec3(1,1,0)), f.x), f.y),
    mix(mix(ch13(i+vec3(0,0,1)), ch13(i+vec3(1,0,1)), f.x),
        mix(ch13(i+vec3(0,1,1)), ch13(i+vec3(1,1,1)), f.x), f.y), f.z);
}
float cfbm(vec3 p, int oct){
  float v = 0.0, a = 0.5;
  mat3 m = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
  for (int i = 0; i < 5; i++){
    if (i >= oct) break;
    v += a*cvn(p); p = m*p*2.02; a *= 0.5;
  }
  return v;
}
/* Vertical envelope only.  The old camera-centred XZ box had literal
   axis-aligned walls; at grazing angles they were the reported square sky.
   An atmospheric layer is unbounded horizontally. */
float cprof(vec3 p, out float yl){
  yl = (p.y - uBase) / max(uHeight, 1e-3);
  if (yl <= 0.0 || yl >= 1.0) return 0.0;
  return smoothstep(0.0, 0.10, yl) * smoothstep(1.0, 0.78, yl);
}
/* Shared low-cost density for shadow and light rays.  uDensity is an
   extinction coefficient in m^-1 (not an arbitrary 0..1 opacity). */
float cdens(vec3 p){
  float yl;
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  vec3 q = p*uNoiseScale + uDrift;
  float macro = cvn(q*0.19 + vec3(11.0, 3.0, -7.0));
  float n = cfbm(q + vec3((macro - 0.5)*0.7), 3)*1.07;
  float cov = uCoverage*(1.0 - uHeightFalloff*yl) + (macro - 0.5)*0.12;
  float th = 1.0 - cov;
  float shaped = smoothstep(th - uCoverageEdge, th + uCoverageEdge, n);
  /* Once the control enters the overcast range, add a continuous stratus
     body.  At 100% cover no random pinhole may pass direct sunlight. */
  float stratus = uOvercast*(0.48 + 0.16*cvn(q*1.7 + 29.0));
  return max(shaped, stratus)*prof*uDensity;
}
`;

/* pass 1 body: the volume march (half-res HDR, scatter.rgb + transmittance.a) */
export const GL_CLOUD_MARCH = `
uniform vec3 uSunColor, uFogColor, uHazeColor;
uniform float uFrame, uDetail, uDetailScale, uSteps, uMaxSpan, uLightStepSize,
              uAniso, uAmbient, uSunStrength;

/* full density (view march): 4 octaves + a detail octave that frays edges */
float cdensFull(vec3 p, out float yl, float t){
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  vec3 q = p*uNoiseScale + uDrift;
  float macro = cvn(q*0.19 + vec3(11.0, 3.0, -7.0));
  /* Mild domain warp removes the unmistakable stacked-fBm look. */
  q += vec3(cvn(q*0.43 + 5.0), cvn(q*0.37 + 13.0), cvn(q*0.41 - 9.0))*0.42;
  float n = cfbm(q, 4);
  float cov = uCoverage*(1.0 - uHeightFalloff*yl) + (macro - 0.5)*0.12;
  float th = 1.0 - cov;
  float d = smoothstep(th - uCoverageEdge, th + uCoverageEdge, n);
  if (d > 0.001 && uDetail > 0.0){
    /* The detail octave's ~17 m billows alias below one texel of the
       half-res volume buffer past ~1.5 km — sub-pixel noise that neither
       the cloud resolve nor TAA can average out (it drifts with the wind).
       Fade it with march distance: distant sheets keep their macro shape
       and read as smooth stratus instead of static grain. */
    float dFade = 1.0 - smoothstep(1200.0, 5000.0, t);
    d = clamp(d - (1.0 - d)*cfbm(q*uDetailScale + uDrift*2.0 + 19.0, 3)*uDetail*dFade, 0.0, 1.0);
  }
  d = max(d, uOvercast*(0.48 + 0.16*cvn(q*1.7 + 29.0)));
  return d*prof*uDensity;
}
/* sun-ward optical depth: 5 exponentially spaced cheap samples */
float ctau(vec3 p, vec3 L){
  float d0 = uLightStepSize;
  return cdens(p + L*(0.5*d0))*(1.0*d0) + cdens(p + L*(1.5*d0))*(1.4*d0)
       + cdens(p + L*(3.2*d0))*(2.4*d0) + cdens(p + L*(6.0*d0))*(3.6*d0)
       + cdens(p + L*(10.5*d0))*(5.0*d0);
}
float hg(float c, float g){
  float g2 = g*g;
  return (1.0 - g2)/(12.5663706*pow(1.0 + g2 - 2.0*g*c, 1.5));
}
vec2 hitLayer(vec3 ro, vec3 rd){
  /* Parallel rays only hit when the camera itself is inside the deck. */
  if (abs(rd.y) < 1e-5){
    if (ro.y > uBase && ro.y < uBase + uHeight) return vec2(0.0, uMaxSpan);
    return vec2(1.0, -1.0);
  }
  float a = (uBase - ro.y)/rd.y;
  float b = (uBase + uHeight - ro.y)/rd.y;
  return vec2(min(a, b), max(a, b));
}
vec4 marchCloud(vec3 ro, vec3 rd, float dither){
  vec2 hit = hitLayer(ro, rd);
  float tN = max(hit.x, 0.0);
  float tF = min(hit.y, tN + uMaxSpan);
  if (tF <= tN){
    /* A perfectly horizontal ray never intersects a flat layer.  Real
       atmosphere/earth curvature replaces that measure-zero clear line
       with cloud haze; otherwise full overcast showed a white horizon seam. */
    float horizonOc = uOvercast*smoothstep(-0.008, 0.012, rd.y);
    float tr = mix(1.0, 0.14, horizonOc);
    return vec4(uHazeColor*(1.0 - tr), tr);
  }

  /* clear-sky guard (see clouds.js renderClouds): coverage below 2 % shapes
     to zero density everywhere — skip the slab entirely */
  if (uCoverage < 0.02 && uOvercast <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);

  float span = tF - tN;
  float stepLen = span/uSteps;
  float cosT = dot(rd, uSunDir);
  /* per-ray multi-scatter phase set: sharp forward lobe + back lobe,
     flattening toward isotropic with each "scattering" */
  /* A thick overcast has multiply-scattered away the sharp forward solar
     lobe, so it must not show a moon-like white dot where the sun is. */
  float gCloud = uAniso*(1.0 - 0.88*uOvercast);
  float ph0 = mix(hg(cosT, gCloud), hg(cosT, -0.22), 0.22);
  float ph1 = mix(hg(cosT, gCloud*0.55), 0.0796, 0.35);
  const float ph2 = 0.0796;

  float t = tN + stepLen*dither;
  float trans = 1.0;
  vec3 scat = vec3(0.0);

  for (int i = 0; i < 128; i++){
    if (float(i) >= uSteps || t > tF) break;
    vec3 p = ro + rd*t;
    float yl;
    float d = cdensFull(p, yl, t);
    if (d > 0.001){
      float tau = ctau(p, uSunDir);
      float single = ph0*exp(-tau);
      float multiple = ph1*0.55*exp(-tau*0.40)
                     + ph2*0.25*exp(-tau*0.15);
      float pw = 1.0 - 0.6*exp(-d*10.0);                     // Beer–Powder
      /* Low cloud bases see warm horizon radiance at sunset; tops see more
         blue zenith skylight. This is ambient fill, not leaked direct sun. */
      vec3 ambTint = mix(uHazeColor, uFogColor, smoothstep(0.12, 0.88, yl));
      vec3 amb = ambTint*uAmbient*(0.35 + 0.65*yl);
      /* The first event retains atmospheric spectral reddening. Successive
         scattering mixes in diffuse horizon light but remains chromatic.
         Closed overcast removes the direct event completely; only physically
         diffuse/multiply-scattered skylight can illuminate its interior. */
      vec3 multiTint = mix(uSunColor, uHazeColor, 0.28 + 0.24*sat(tau*0.08));
      vec3 beam = uSunColor*(single*(1.0 - uOvercast))
                + multiTint*(multiple*(1.0 - 0.55*uOvercast));
      vec3 lum = beam*(uSunStrength*pw) + amb;
      /* lightning: the stroke lights cloud interiors from within — the
         "inner glow" feature of every serious cloud renderer.  It rides
         the same multi-scatter transmittance: dense cores near the stroke
         stay bright while the outer sheet barely warms. */
      lum += vec3(0.60, 0.68, 0.90)*uFlash*(0.55 + 0.45*pw);
      float ai = 1.0 - exp(-d*stepLen);
      scat += trans*ai*lum;
      trans *= 1.0 - ai;
      if (trans < 0.03) break;
    }
    t += stepLen;
  }

  /* aerial perspective: distant clouds melt into horizon haze */
  float hazeAmt = 1.0 - exp(-tN*0.00016);
  scat = mix(scat, uHazeColor*(1.0 - trans), hazeAmt);
  return vec4(scat, trans);
}`;

/* Screen-space entry point. The radiance integrator is also used by
   the world-direction environment cube, preventing a second cloud model. */
export const GL_CLOUD_VOL = `
in vec2 vUv;
layout(location=0) out vec4 oC;
/* Interleaved-gradient noise (Jimenez): adjacent pixels get WELL-SPREAD
   offsets instead of independent random ones. At 1 sample/pixel the white
   hash produced full-variance grain that the temporal resolve can only
   random-walk inside its own clamp envelope (measured HF grain ~53/255);
   IGN turns the same 1 spp budget into a low-variance high-frequency
   pattern the upscale and the eye average out. Frame offset progresses by
   the golden ratio so successive frames decorrelate without a visible
   period. */
float volIgn(vec2 px, float frame){
  return fract(52.9829189*fract(dot(px + frame*vec2(5.588238, 5.958377),
                                      vec2(0.06711056, 0.00583715))));
}
void main(){
  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  float dither = volIgn(gl_FragCoord.xy, mod(uFrame, 64.0));
  oC = marchCloud(uCamPos, rd, dither);
}`;

/* pass 2 body: top-down XZ sun-transmittance map (cloud shadows).
   Every screen pixel is unprojected onto the y=0 plane; the result is a
   map of transmittance of a ray shot UP the sun direction from that
   point. Water/terrain sample it with (vW.xz - uCamPos.xz)/2h + 0.5. */
export const GL_CLOUD_SHADOW = `
in vec2 vUv;
layout(location=0) out vec4 oC;
void main(){
  /* This target is a true orthographic XZ map.  The old implementation
     rendered the camera perspective into it and later sampled it as an XZ
     map, producing view-shaped dark blocks and moving shore shadows. */
  vec3 p0 = vec3(uCamPos.x + (vUv.x*2.0 - 1.0)*uHalfXZ,
                 0.0,
                 uCamPos.z + (vUv.y*2.0 - 1.0)*uHalfXZ);
  if (uSunDir.y < 0.015){ oC = vec4(1.0); return; }
  float tN = (uBase - p0.y)/uSunDir.y;
  float tF = (uBase + uHeight - p0.y)/uSunDir.y;
  float st = (tF - tN)/12.0;
  float tau = 0.0;
  /* Interleaved rotation in the map prevents a visible twelve-band comb
     while keeping this pass cheap enough to update every second frame. */
  float j = fract(52.9829189*fract(dot(gl_FragCoord.xy,
                                      vec2(0.06711056, 0.00583715))));
  for (int i = 0; i < 12; i++)
    tau += cdens(p0 + uSunDir*(tN + st*(float(i) + j)))*st;
  float tr = exp(-tau);
  /* Complete overcast is a hard physical upper bound on transmission. */
  tr = min(tr, mix(1.0, 0.015, uOvercast));
  oC = vec4(vec3(tr), 1.0);
}`;

/* pass 3 body: temporal resolve — reproject last frame's result and blend.
   Reprojection runs through a representative point on the layer midplane
   (stable for any camera motion); a 5-tap neighbourhood clamp kills
   ghosting at cloud boundaries. */
export const GL_CLOUD_RESOLVE = `
in vec2 vUv;
uniform sampler2D tCurrent, tHistory;
uniform mat4 uInvProj, uInvView, uPrevViewProj;
uniform vec3 uCamPos;
uniform vec2 uTexel;
uniform float uMidY, uBlend;
layout(location=0) out vec4 oC;
void main(){
  /* 3×3 neighbourhood: variance clipping (Salvi) instead of a raw min/max
     box.  The march is jittered per frame, so the current sample is one
     noisy draw; a min/max clamp against a 5-tap plus-shaped box rejected
     most of the history whenever that draw was an outlier and the buffer
     never converged (sunset probe: 4 % per-pixel neighbour noise at frame
     48).  μ ± γσ tracks the true signal envelope and lets the history
     accumulate while still rejecting genuine disocclusion. */
  vec4 cur = texture(tCurrent, vUv);
  /* 3×3 VARIANCE clipping (Salvi-style m ± γσ): with a 1-spp jittered
     march every tap is an independent noisy estimate, and a tight envelope
     around them turns the history into a random walk that NEVER converges
     (the frozen grain measured in the reference frames).  Variance stats
     are a more stable envelope than a raw min/max AABB — outliers widen a
     min/max box but only nudge σ — and the γ=1.5 margin still lets the
     history average toward the mean; the midplane reprojection carries
     motion, and clouds drift slowly, so ghosting stays invisible. */
  vec4 m1 = vec4(0.0), m2 = vec4(0.0);
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++){
      vec4 c = texture(tCurrent, vUv + vec2(float(x), float(y))*uTexel);
      m1 += c; m2 += c*c;
    }
  m1 /= 9.0; m2 /= 9.0;
  vec4 sigma = sqrt(max(m2 - m1*m1, vec4(0.0)));
  const float GAMMA = 1.5;
  vec4 mn = m1 - GAMMA*sigma, mx = m1 + GAMMA*sigma;
  vec4 ex = vec4(0.002);

  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  float denom = abs(rd.y) < 0.02 ? sign(rd.y + 1e-5)*0.02 : rd.y;
  float tMid = (uMidY - uCamPos.y)/denom;
  tMid = tMid <= 0.0 ? 3000.0 : clamp(tMid, 250.0, 9000.0);
  vec3 wp = uCamPos + rd*tMid;
  vec4 pc = uPrevViewProj*vec4(wp, 1.0);
  vec2 puv = pc.xy/max(pc.w, 1e-4)*0.5 + 0.5;
  float blend = uBlend;
  if (pc.w <= 0.0 || puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0) blend = 0.0;
  vec4 hist = clamp(texture(tHistory, puv), mn - ex, mx + ex);
  oC = mix(cur, hist, blend);
}`;
