/* Pure-data reference views shared by the browser and measurement tools.
   Keep these free of DOM/three imports so Node can validate the manifest. */
export const REPRO_SCENES = Object.freeze({
  daylight: {
    label: 'Daylight yacht and open water',
    time: 18,
    camera: { pos: [-95, 16, 585], look: [-210, 5.2, 615], fov: 50 },
    P: { windSpeed: 9, fetch: 200, swell: 0.75, choppiness: 1.25,
         sunElev: 38, sunAzim: 140, turbidity: 2.6, cloudCover: 0.30,
         clarity: 1.4, exposure: 0.84, bloom: 0.18, rain: 0 },
    F: { island: true, boat: true, buoys: true, birds: false }
  },
  'sun-gaze': {
    label: 'Clear daylight looking into the solar disc',
    time: 24,
    camera: { pos: [0, 12, 650], look: 'sun', fov: 48 },
    P: { windSpeed: 8, fetch: 180, sunElev: 17, sunAzim: 128,
         turbidity: 2.4, cloudCover: 0, exposure: 0.82, bloom: 0.18, rain: 0 },
    F: { island: false, boat: false, buoys: false, birds: false }
  },
  'golden-hour': {
    label: 'Resolved low Sun, spectrally warm clouds and wave crests',
    /* This deterministic cloud realization leaves a partially transmitting
       gap across the photosphere, so one frame exercises disc, aureole,
       cloud colour and water glitter together. */
    time: 84,
    camera: { pos: [460, 11, 410], look: 'sun-horizon', fov: 52 },
    P: { windSpeed: 10.5, fetch: 230, swell: 0.7, choppiness: 1.3,
         swellHs: 1.1, swellPeriod: 11, sunElev: 5.5, sunAzim: 118,
         turbidity: 3.4, rayleigh: 2.4, cloudCover: 0.42, clarity: 1,
         exposure: 0.90, bloom: 0.24, rain: 0 },
    F: { island: true, boat: false, buoys: false, birds: false }
  },
  sunset: {
    label: 'Sun below the horizon: twilight sky, warm low fog bank',
    time: 24,
    camera: { pos: [40, 12, 640], look: 'sun-horizon', fov: 52 },
    P: { windSpeed: 7.5, fetch: 190, swell: 0.65, choppiness: 1.2,
         swellHs: 0.9, swellPeriod: 12, sunElev: -1.5, sunAzim: 270,
         turbidity: 4.2, rayleigh: 2.7, cloudCover: 0.38, clarity: 0.95,
         fog: 1.1, exposure: 0.95, bloom: 0.26, rain: 0 },
    F: { island: false, boat: false, buoys: false, birds: false }
  },
  sunrise: {
    label: 'Sun just risen: golden morning light and marine haze',
    time: 30,
    camera: { pos: [-60, 12, 640], look: 'sun-horizon', fov: 52 },
    P: { windSpeed: 5.5, fetch: 150, swell: 0.8, choppiness: 1.05,
         amplitude: 0.95, swellHs: 0.55, swellPeriod: 14, sunElev: 2.8,
         sunAzim: 92, turbidity: 3.6, rayleigh: 2.5, cloudCover: 0.26,
         clarity: 1.25, fog: 0.85, exposure: 0.88, bloom: 0.22, rain: 0 },
    F: { island: true, boat: false, buoys: false, birds: false }
  },
  overcast: {
    label: 'Closed stratus and attenuated direct light',
    time: 14,
    camera: { pos: [40, 13, 650], look: [0, 8, 0], fov: 52 },
    P: { windSpeed: 12, fetch: 300, sunElev: 24, sunAzim: 225,
         turbidity: 5, cloudCover: 1, exposure: 0.78, bloom: 0.12, rain: 0 },
    F: { island: false, boat: false, buoys: false, birds: false }
  },
  storm: {
    label: 'High wind, whitecaps, rain and dense cloud',
    time: 28,
    camera: { pos: [0, 10, 720], look: [0, 7, 0], fov: 58 },
    P: { windSpeed: 24, fetch: 700, depth: 1500, swell: 0.35, spread: 0.85,
         swellHs: 2.6, swellPeriod: 14, swellDir: 250, choppiness: 1.75,
         amplitude: 1.15, sunElev: 26, turbidity: 7.5, rayleigh: 1.1,
         clarity: 0.55, cloudCover: 0.82, foamAmount: 1.5,
         foamThreshold: 0.65, foamStrength: 1.0, foamDecay: 0.67, exposure: 0.74, bloom: 0.16,
         rain: 55 },
    F: { island: false, boat: false, buoys: false, birds: false }
  },
  night: {
    label: 'Physical-size Moon, stars and lunar glitter path',
    time: 36,
    camera: { pos: [300, 13, 520], look: 'moon-horizon', fov: 55 },
    P: { windSpeed: 7.5, fetch: 180, swell: 0.8, choppiness: 1.1,
         sunElev: -12, sunAzim: 128, turbidity: 2, rayleigh: 2.2,
         cloudCover: 0.12, moonPhase: 1, nightAmount: 1, clarity: 1.2,
         exposure: 0.95, bloom: 0.16, glitter: 1.4, rain: 0, fog: 0 },
    F: { island: false, boat: false, buoys: false, birds: false, starsCat: true }
  },
  shore: {
    label: 'Surf, wet sand, terrain materials and caustics',
    time: 20,
    camera: { pos: [360, 8, 245], look: [70, 2, 25], fov: 54 },
    P: { windSpeed: 8, fetch: 170, sunElev: 34, sunAzim: 148,
         cloudCover: 0.22, clarity: 1.5, surf: 1.35,
         exposure: 0.82, bloom: 0.16, rain: 0 },
    F: { island: true, boat: false, buoys: false, birds: false,
         caustics: true }
  },
  'wet-shore': {
    label: 'Rain on the island: soaked sand, puddles, ring ripples',
    /* The same shore view under a convective shower: the Lagarde wet-surface
       model (terrain.js), the rain ring ripples and splash speckle
       (ocean/surface.js) and the coupled storm state (app/storm.js) all get
       a deterministic reference view.  Rain 14 mm/h: well above the wetness
       saturation (12), below lightning territory (6..55 ramp). */
    time: 20,
    camera: { pos: [360, 8, 245], look: [70, 2, 25], fov: 54 },
    P: { windSpeed: 11, fetch: 170, sunElev: 22, sunAzim: 148,
         cloudCover: 0.72, clarity: 1.5, surf: 1.35,
         turbidity: 4.5, fog: 0.7,
         exposure: 0.86, bloom: 0.14, rain: 14 },
    F: { island: true, boat: false, buoys: false, birds: false,
         caustics: true }
  },
  underwater: {
    label: 'Snell window, extinction, caustics and marine snow',
    time: 22,
    camera: { pos: [700, -7, 40], look: [360, -4, 20], fov: 62 },
    P: { windSpeed: 6.5, sunElev: 50, sunAzim: 150, cloudCover: 0.15,
         clarity: 1.6, exposure: 0.84, marineSnow: 0.6, rain: 0 },
    F: { island: true, boat: false, buoys: false, birds: false,
         godRays: true, caustics: true }
  }
});

export const DEFAULT_REPRO_SCENE = 'daylight';
export const DEFAULT_REPRO_FRAME = 48;
export const REPRO_FIXED_DT = 1 / 60;
