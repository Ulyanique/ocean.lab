/* ══════════════════════════════════════════════════════════════════════
   FALLING PRECIPITATION — a stateless GPU streak pool driven by physics
   ══════════════════════════════════════════════════════════════════════
   Same philosophy as spray.js: a fixed pool of line segments, fully
   procedural in the vertex shader, zero simulation state.  What changed
   from the first version (density = P.rain/200, one 9 m/s speed, 0.5 m
   streaks): every quantity is now a consequence of the drop-size
   distribution in app/precip.js and the per-frame WX state.

   ── Per drop ─────────────────────────────────────────────────────────
   • Diameter from the exponential DSD by inverse CDF, truncated at the
     0.8 mm visibility floor:  D = 0.8 − ln(u)/Λ,  Λ = 4.1·R^−0.21 mm⁻¹.
     Heavier rain → smaller Λ → bigger drops, exactly as in nature.
   • Speed: Atlas–Ulbrich v = 3.778·D^0.67 m/s (1 mm → 3.8, 3 mm → 7.9),
     PLUS the wind vector: a drop relaxes to the air velocity with
     τ = v_t/g ≈ 0.5 s, far shorter than its fall time, so it carries the
     full wind.  In a gale the trajectory is nearly horizontal — the
     first storm capture was dry because a vertical spawn column put
     every drop 70 m downwind of the viewer.
   • Streak = velocity × 1/60 s (camera shutter): 6 m/s → 10 cm.  Width
     ∝ D (a 3 mm drop is a fatter line than a 1 mm one).
   • Brightness: Garg & Nayar (2006, SIGGRAPH, "Photorealistic rendering
     of rain streaks") — a drop is a wide-angle lens refracting ~165° of
     the environment, so its radiance ≈ the environment AVERAGE (about
     half sky, half sea): streaks read darker than the bright sky and
     brighter than dark water.  Plus a forward-scatter lobe of the sun
     (backlit "silver rain", Tatarchuk & Isidoro 2006 ATI ToyShop).
     Longer streaks dilute the same light over more pixels.
   • Snow (WX.snow): 0.9–1.3 m/s (aggregate flakes, Locatelli & Hobbs
     1974), round dots not streaks, diffuse white body, side-slip flutter.

   ── Population ───────────────────────────────────────────────────────
   uDensity = flux(D ≥ 0.8 mm) / RAIN_POOL_FLUX, from precip.dropFlux:
   284 drops m⁻² s⁻¹ at 1 mm/h, 1 764 at 10, 4 780 at 50 → the pool is
   4 % / 25 % / 68 % alive.  Snowflakes are ~10× fewer per m² than drops
   at the same liquid rate (bigger, slower).

   ── Where it renders (the important decision) ────────────────────────
   NOT into the main scene.  The first three browser captures showed no
   rain at 60 mm/h although the pool was drawing: the streaks went into
   mainRT BEFORE the TAA resolve, whose 3×3 neighbourhood clamp and 0.88
   history blend reject exactly this kind of feature — 1 px wide, moving
   6 m/s, uncorrelated frame to frame.  Every production renderer draws
   rain, sparks and other fast thin particles AFTER temporal AA for that
   reason (Unreal "Translucency after TAA" / separate-translucency pass;
   Frostbite's post-TAA particle composite, Andersson SIGGRAPH 2011).
   So rain has its own target (T.rainRT, shares the main depth buffer for
   occlusion by boat/island/water) and is composited in finalPass:
   col = col·(1 − a) + rgb.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { GL_HEAD } from '../shaders/head.js';
import { mpLambda, dropFlux, AU_V0, AU_P } from './precip.js';

/* Pool size.  First Chromium capture at 60 mm/h with 4 000 drops in a
   12 m × 16 m cylinder gave 0.4 drops/m³ — a few lonely streaks against
   1 145 real drops ≥ 0.8 mm per m³ (N0/Λ·e^−0.8Λ at Λ = 1.74).  16 000
   drops in an 8 m × 10 m cylinder is ~9/m³ (24 000): a 130× sub-sample but a
   readable veil.  32 000 line vertices cost < 0.1 ms; the fill cost is
   what matters and 1-px lines are nearly free. */
export const RAIN_N = 24000;             // drops (2 vertices each)
/* drops m⁻² s⁻¹ represented at uDensity = 1: a violent 100 mm/h shaft
   (6 990 visible drops m⁻² s⁻¹) still fits at density 1 */
export const RAIN_POOL_FLUX = 7000;

const geo = new THREE.BufferGeometry();
{
  const a = new Float32Array(RAIN_N * 2 * 3);
  for (let i = 0; i < RAIN_N; i++){
    a[(i * 2) * 3]     = i;  a[(i * 2) * 3 + 1]     = 0;   // head
    a[(i * 2 + 1) * 3] = i;  a[(i * 2 + 1) * 3 + 1] = 1;   // tail
  }
  geo.setAttribute('position', new THREE.BufferAttribute(a, 3));
}

export const rainU = {
  uCamPos:{ value: new THREE.Vector3() },
  uTime:{ value: 0 },
  uWind:{ value: new THREE.Vector2(0, 0) },   // wind dir × speed, m/s
  uDensity:{ value: 0 },                      // fraction of the pool alive
  uLambda:{ value: 4.1 },                     // DSD slope Λ, mm⁻¹
  uSnow:{ value: 0 },                         // 0 rain … 1 snow
  uPixelM:{ value: 1.58e-3 },                 // metres per pixel at 1 m (2·tan(fov/2)/H)
  uAmbient:{ value: new THREE.Vector3(0.4, 0.45, 0.5) },
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) },
  uSunDir:{ value: new THREE.Vector3(0, 1, 0) }
};

export const rainMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: rainU,
  transparent: true,
  depthWrite: false,
  depthTest: true,
  /* premultiplied "over" into a target cleared to 0: rgb accumulates the
     streak colour × alpha, alpha accumulates coverage */
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
uniform vec2 uWind;
uniform float uTime, uDensity, uLambda, uSnow, uPixelM;
out float vA;
out float vBack;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id  = position.x;
  float tip = position.y;                       // 0 = head, 1 = tail
  /* population gate: only the first uDensity fraction of the pool */
  if (h21(vec2(id, 4.4)) > uDensity){ gl_Position = vec4(2.0,2.0,2.0,1.0); vA = 0.0; vBack = 0.0; return; }
  /* drop diameter from the exponential DSD (inverse CDF), truncated at
     the 0.8 mm visibility floor: D = Dmin − ln(u)/Λ */
  float u  = max(h21(vec2(id, 7.7)), 1e-4);
  float D  = 0.8 - log(u)/uLambda;              // mm
  /* Atlas–Ulbrich terminal velocity; snow aggregates fall at ~1 m/s */
  float vRain = ${AU_V0.toFixed(3)}*pow(min(D, 6.0), ${AU_P.toFixed(2)});
  float VFALL = mix(vRain, 0.9 + 0.4*h21(vec2(id, 2.2)), uSnow);
  /* Spawn volume.  A 20 mm/h shaft holds ~650 drops ≥ 0.8 mm per m³
     (N0/Λ·e^−0.8Λ) — no pool can populate a 40 m radius at that density,
     and a 1/60 s shutter only resolves drops within a few metres anyway
     (an 8 cm streak at 5 m is ~5 px at 640 px / 58°).  So the pool is a
     REPRESENTATIVE SUB-SAMPLE concentrated where streaks are resolvable:
     an 8 m radius, 10 m tall cylinder around the camera.  The relative
     statistics (D, v, flux ratios between rates) are exact; the absolute
     count is a display budget, not a physical claim. */
  const float H = 10.0, RAD = 8.0, S = 12.0;    // cylinder height/radius, segment length (m)
  /* each drop lives on a short segment of length S along its own velocity
     vector, threaded through a random point of the cylinder and re-rolled
     every cycle — dense around the viewer at any wind, trajectory exact */
  vec3 vel = vec3(uWind.x, -VFALL, uWind.y);
  float speed = length(vel);
  float T  = S/speed;                           // seconds per cycle
  float ph = fract(uTime/T + h21(vec2(id, 9.1)));
  float cyc = floor(uTime/T + h21(vec2(id, 9.1)));
  float ang = h21(vec2(id, cyc))*6.2831853;
  float rad = sqrt(h21(vec2(id + 31.0, cyc)))*RAD;
  vec3 c0 = vec3(uCamPos.x + cos(ang)*rad, uCamPos.y + (h21(vec2(id + 57.0, cyc)) - 0.5)*H + 2.0,
                 uCamPos.z + sin(ang)*rad);
  vec3 p = c0 + vel*((ph - 0.5)*T);
  /* snow flutter: flakes tumble, side-slipping ~0.3 m/s pseudo-randomly */
  p.xz += uSnow*0.3*vec2(sin(uTime*1.7 + id), cos(uTime*1.3 + id*0.7));
  /* streak: the tail is where the drop was one shutter (1/60 s) ago;
     snowflakes are round — a very short segment reads as a dot */
  p -= vel*tip*mix(0.0167, 0.004, uSnow);
  vec4 mv = viewMatrix*vec4(p, 1.0);
  float d = max(-mv.z, 0.5);
  /* Per-pixel coverage.  Honest single-drop optics gives almost nothing:
     a 2 mm drop covers 25 % of a pixel footprint at 5 m, and during a
     1/60 s shutter it dwells on any one pixel for footprint/streak ≈ 8 %
     of the exposure.  Real rain is visible because there are ~3 000× more
     drops than our pool (see the spawn-volume note), so each rendered
     streak REPRESENTS a bundle of unresolved neighbours: coverage × a
     representation gain, capped at 0.5 for the nearest, fading out by
     ~12 m where the column's contribution is already carried by the
     aerial extinction (uPrecipExt).  Faster drops dilute the light over
     longer lines: ∝ 1/√speed (the bundle grows with swept volume). */
  float footprint = d*uPixelM;                                 // m per pixel at this depth
  float cover = min(1.0, (D*1e-3)/max(footprint, 1e-3));
  float streakK = mix(clamp(sqrt(6.0/max(speed, 1.0)), 0.3, 1.0), 1.0, uSnow);
  vA = (1.0 - tip*0.8)*smoothstep(12.0, 1.5, d)*min(0.5, cover*2.2)*streakK;
  vBack = 1.0;
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}
in float vA;
in float vBack;
uniform vec3 uAmbient, uSunColor, uSunDir;
uniform float uSnow;
layout(location=0) out vec4 oC;
void main(){
  if (vA < 0.004) discard;
  /* A drop is a wide-angle lens: it refracts a ~165° field of view (Garg
     & Nayar 2006), so its radiance is close to the AVERAGE of the whole
     environment — about half sky, half sea — plus a forward-scatter lobe
     of the sun.  uAmbient is the horizon-sky radiance the renderer uses
     for birds/spray; the sea is ~0.35–0.5× of that under an overcast
     (waterSkyRatio 0.34–0.97 in the probes), so the average sits at
     ~0.65× the horizon sky. */
  vec3 col = uAmbient*0.65;
  col += uSunColor*0.03*max(uSunDir.y, 0.0)*vBack;
  /* snow is a diffuse white body: albedo ~0.9 under the full hemisphere */
  col = mix(col, uAmbient*1.6 + vec3(0.12), uSnow);
  oC = vec4(col*vA, vA);                        // premultiplied
}`
});

export const rainMesh = new THREE.LineSegments(geo, rainMat);
rainMesh.frustumCulled = false;
/* a scene of its own: rendered after TAA into T.rainRT (see main.js) */
export const rainScene = new THREE.Scene();
rainScene.add(rainMesh);

/* Drive the pool from the per-frame weather state.  Returns the live
   fraction of the pool (0 → nothing to draw). */
export function driveRain(rateMmH, snow, windDirRad, windSpeed, camPos, simTime, pixelM){
  const R = Math.max(0, rateMmH);
  rainU.uCamPos.value.copy(camPos);
  rainU.uTime.value = simTime;
  rainU.uWind.value.set(Math.cos(windDirRad) * windSpeed, Math.sin(windDirRad) * windSpeed);
  rainU.uLambda.value = mpLambda(Math.max(R, 0.1));
  rainU.uSnow.value = snow;
  if (pixelM) rainU.uPixelM.value = pixelM;
  /* visible drop flux (D ≥ 0.8 mm) → fraction of the pool; snowflakes
     are ~10× fewer per m² than raindrops at the same liquid rate */
  const flux = dropFlux(R, 0.8) * (1 - 0.9 * snow);
  rainU.uDensity.value = Math.min(1, flux / RAIN_POOL_FLUX);
  return rainU.uDensity.value;
}
