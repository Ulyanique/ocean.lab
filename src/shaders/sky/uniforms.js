/* ── shared sky uniform declarations (GLSL) ──────────────────────────── */
export const GL_SKY_UNIFORMS = `
uniform vec3  uSunDir;
/* Direct solar transmittance at the observer, including the sun-power
   control but not per-fragment horizon clipping. Keeping it separate from
   uSunDir lets the geometric disc retain its spectrum when the scene light
   crossfades to the Moon at night. */
uniform vec3  uSolarColor;
uniform vec3  uBetaR;
uniform vec3  uBetaM;
uniform float uSunE;
/* unified direct-sun factor (sky.js SUN.E0 = P.sunPower × twilight vis,
   /SUN_POWER_REF): scales the in-scatter so «Сила солнца» and sunset move
   sky, water tint, clouds and shadows in lockstep. 1.0 at default. */
uniform float uE0;
uniform float uMieG;
uniform float uSkyGain;
uniform float uSkySimple;      // 1 → cheap gradient sky (F.sky off)
uniform float uCloudCover;     // 0 → clouds skipped entirely
uniform float uCloudTime;
/* volumetric cloud backend (clouds.js, registry component "clouds") */
uniform float uCloudMode;      // 1 → raymarch backend active
uniform float uCloudRef;       // analytic-cloud scale for reflections (ghost in mode 1)
uniform float uClHalfXZ;       // cloud slab half-extent, m (shadow-map projection)
uniform sampler2D uClouds;     // volume buffer: scatter.rgb + view transmittance.a
uniform sampler2D uClShadow;   // top-down XZ sun-transmittance map (0..1)
uniform vec3  uMoonDir;
uniform float uNight;          // 0 day … 1 deep night (crossfade factor)
uniform float uMoonPhase;      // 0 new … 1 full
/* NASA LROC albedo + LOLA elevation. They are touched only by the tiny
   lunar-disc branch, so realistic surface detail has effectively zero
   full-frame texture cost. */
uniform sampler2D uMoonColorMap;
uniform sampler2D uMoonHeightMap;
uniform vec2  uMoonTexel;
uniform mat3  uStarRot;        // world (horizon) → celestial (equatorial) frame
uniform vec3  uSunTrue;        // real sun direction (uSunDir crossfades to moon)
uniform sampler2D uStarIdx;    // 128×64 cell grid: R = start, G = count
uniform sampler2D uStarList;   // packed stars: 2 texels each (dir+flux, col+rank)
uniform vec4  uPlanets[4];     // xyz = world dir, w = linear flux (0 = hidden)
uniform float uStarsCat;       // catalog star brightness (0 = off)
uniform float uStarsProc;      // procedural star brightness (0 = off)
uniform float uRainbow;        // rainbow strength (follows the rain knob)
uniform vec2  uViewport;       // main HDR target size, exact screen-space cloud UV
uniform float uPixelAngle;     // vertical radians per pixel (celestial antialiasing)
const float RAY_ZENITH = 8.4e3;
const float MIE_ZENITH = 1.25e3;
/* Mean apparent solar radius 0.2666°, matching the lunar disc. */
const float SUN_COS    = 0.99998918;
`;
