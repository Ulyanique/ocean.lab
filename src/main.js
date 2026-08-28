import * as THREE from 'three';
import './style.css';

const canvas = document.querySelector('#ocean-canvas');

const skyVertexShader = /* glsl */ `
varying vec3 vSkyDirection;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vSkyDirection = worldPosition.xyz - cameraPosition;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const skyFragmentShader = /* glsl */ `
precision highp float;

uniform vec3 uSunDirection;
uniform float uTime;
uniform float uMood;
varying vec3 vSkyDirection;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    value += noise2(p) * amp;
    p = p * 2.03 + 17.1;
    amp *= 0.5;
  }
  return value;
}

vec3 skyRadiance(vec3 direction) {
  vec3 rd = normalize(direction);
  float horizon = smoothstep(-0.16, 0.62, rd.y);
  float storm = clamp(uMood, 0.0, 1.0);
  float blueHour = clamp(-uMood, 0.0, 1.0);
  vec3 horizonColor = vec3(0.34, 0.49, 0.54);
  vec3 zenithColor = vec3(0.014, 0.034, 0.078);
  horizonColor = mix(horizonColor, vec3(0.23, 0.33, 0.36), storm);
  horizonColor = mix(horizonColor, vec3(0.27, 0.43, 0.56), blueHour);
  zenithColor = mix(zenithColor, vec3(0.008, 0.016, 0.032), storm);
  zenithColor = mix(zenithColor, vec3(0.012, 0.037, 0.095), blueHour);
  vec3 color = mix(horizonColor, zenithColor, horizon);

  float warmHaze = exp(-abs(rd.y + 0.015) * 14.0) * (1.0 - smoothstep(0.1, 0.75, abs(rd.x)));
  color += vec3(0.12, 0.105, 0.075) * warmHaze * (1.0 - blueHour * 0.35);

  vec2 cloudUv = rd.xz / max(0.12, rd.y + 0.38);
  float cloud = fbm(cloudUv * 0.42 + vec2(uTime * 0.0015, 0.0));
  float cloudBand = smoothstep(0.57, 0.82, cloud) * smoothstep(0.04, 0.52, rd.y);
  color = mix(color, color + vec3(0.09, 0.095, 0.085), cloudBand * mix(0.18, 0.68, storm));

  float sunDot = max(dot(rd, normalize(uSunDirection)), 0.0);
  float sunEnergy = mix(1.0, 0.42, storm) * mix(1.0, 0.72, blueHour);
  color += vec3(1.0, 0.58, 0.27) * pow(sunDot, 520.0) * 8.0 * sunEnergy;
  color += vec3(1.0, 0.3, 0.09) * pow(sunDot, 86.0) * 0.075 * sunEnergy;
  return color;
}

void main() {
  vec3 direction = normalize(vSkyDirection);
  vec3 color = skyRadiance(direction);
  gl_FragColor = vec4(color, 1.0);
}
`;

const oceanVertexShader = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uWindSpeed;
uniform float uWindDirection;
uniform float uSwell;
uniform float uChoppiness;
uniform float uFoam;
uniform vec4 uImpulses[4];

varying vec3 vWorldPosition;
varying vec3 vNormal;
varying float vFoam;
varying float vWaveHeight;
varying float vViewDistance;

#define PI 3.14159265359
#define GRAVITY 9.81
#define SPECTRAL_WAVES 20

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Direction is encoded as a nautical heading: 0° is north, 90° is east.
vec2 headingDirection(float angle) {
  return normalize(vec2(sin(angle), -cos(angle)));
}

// A compact Phillips/JONSWAP-inspired spectrum. The k² term makes the
// spectrum usable directly as a displacement amplitude in a vertex pass.
float spectralEnergy(float k, vec2 direction, vec2 wind) {
  float windLength = max(4.0, uWindSpeed * uWindSpeed / GRAVITY);
  float alignment = max(dot(direction, wind), 0.0);
  float phillips = 0.00082 * exp(-1.0 / max(k * k * windLength * windLength, 0.0001));
  phillips *= pow(alignment, 2.8) / max(pow(k, 4.0), 0.0001);
  phillips *= exp(-k * k * 0.018);

  // JONSWAP-like peak enhancement around the wind-driven peak.
  float peakK = GRAVITY / max(uWindSpeed * uWindSpeed, 4.0);
  float peak = exp(-pow((k - peakK) / max(peakK * 0.65, 0.025), 2.0));
  return phillips * (1.0 + 1.45 * peak);
}

void oceanSample(vec2 point, out float height, out vec2 gradient, out vec2 lateral, out vec3 gerstnerNormal) {
  height = 0.0;
  gradient = vec2(0.0);
  lateral = vec2(0.0);
  gerstnerNormal = vec3(0.0);

  vec2 wind = headingDirection(uWindDirection);
  float windScale = mix(0.72, 1.52, clamp(uWindSpeed / 22.0, 0.0, 1.0));
  float spread = mix(1.8, 0.72, clamp(uWindSpeed / 20.0, 0.0, 1.0));

  for (int i = 0; i < SPECTRAL_WAVES; i++) {
    float fi = float(i);
    float normalizedIndex = (fi + 0.5) / float(SPECTRAL_WAVES);
    float wavelength = mix(2.8, 66.0, pow(normalizedIndex, 1.24)) * uSwell * windScale;
    float k = 2.0 * PI / wavelength;
    float angle = uWindDirection + (hash11(fi * 9.17 + 2.4) - 0.5) * spread;
    vec2 direction = headingDirection(angle);
    float energy = spectralEnergy(k, direction, wind);
    float amplitude = 0.034 * sqrt(max(energy * k * k, 0.0));
    amplitude *= mix(0.62, 1.28, clamp(uWindSpeed / 18.0, 0.0, 1.0));
    amplitude *= 0.78 + 0.22 * hash11(fi + 4.7);
    amplitude = clamp(amplitude, 0.004, 0.46) * uSwell;

    float frequency = sqrt(GRAVITY * k);
    float phase = dot(point, direction) * k + frequency * uTime * 0.72 + hash11(fi * 3.1) * 6.28318;
    float sine = sin(phase);
    float cosine = cos(phase);
    float steepness = clamp(uChoppiness * amplitude * k * 1.42, 0.0, 0.82);

    height += amplitude * cosine;
    gradient += -amplitude * k * sine * direction;
    lateral += direction * (amplitude * steepness * sine);

    // Exact Gerstner tangents preserve the crest normal after horizontal
    // displacement; this is more stable than deriving it from height alone.
    float horizontalAmplitude = amplitude * steepness;
    vec3 tangentX = vec3(
      1.0 + horizontalAmplitude * k * direction.x * direction.x * cosine,
      -amplitude * k * direction.x * sine,
      horizontalAmplitude * k * direction.x * direction.y * cosine
    );
    vec3 tangentZ = vec3(
      horizontalAmplitude * k * direction.x * direction.y * cosine,
      -amplitude * k * direction.y * sine,
      1.0 + horizontalAmplitude * k * direction.y * direction.y * cosine
    );
    gerstnerNormal += cross(tangentZ, tangentX);
  }

  // Capillary detail keeps the near field alive without adding geometry.
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float wavelength = (0.82 + fi * 0.38) * (0.78 + uWindSpeed * 0.018);
    float k = 2.0 * PI / wavelength;
    float angle = uWindDirection + (hash11(fi * 7.31 + 19.0) - 0.5) * 2.7;
    vec2 direction = headingDirection(angle);
    float amplitude = (0.004 + 0.0012 * hash11(fi + 3.0)) * (0.42 + uChoppiness * 0.72);
    float phase = dot(point, direction) * k + sqrt(GRAVITY * k) * uTime * 0.92 + fi * 1.7;
    height += amplitude * cos(phase);
    gradient += -amplitude * k * sin(phase) * direction;
  }

  // Localized impulses are short-lived radial gravity waves.
  for (int i = 0; i < 4; i++) {
    vec4 impulse = uImpulses[i];
    float age = uTime - impulse.z;
    if (age > 0.0 && age < 5.5 && impulse.w > 0.0) {
      vec2 offset = point - impulse.xy;
      float distanceToImpact = length(offset);
      float radius = age * (2.9 + uWindSpeed * 0.075);
      float width = 0.11 + age * 0.042;
      float ringDistance = distanceToImpact - radius;
      float ring = exp(-pow(ringDistance / width, 2.0));
      float envelope = exp(-age * 0.82) * impulse.w;
      float wave = sin(ringDistance * 10.0) * ring * envelope;
      height += wave * 0.46;
      if (distanceToImpact > 0.001) {
        gradient += normalize(offset) * wave * 1.4;
      }
    }
  }
}

void main() {
  float height;
  vec2 gradient;
  vec2 lateral;
  vec3 gerstnerNormal;
  oceanSample(position.xy, height, gradient, lateral, gerstnerNormal);

  vec2 surfaceXZ = position.xy + lateral * uChoppiness;
  vec3 worldPosition = vec3(surfaceXZ.x, height, surfaceXZ.y);
  vec3 slopeNormal = normalize(vec3(-gradient.x * 0.72, 1.0, -gradient.y * 0.72));
  vec3 localNormal = normalize(mix(normalize(gerstnerNormal), slopeNormal, 0.22));

  float slope = length(gradient);
  float crest = smoothstep(0.34, 1.18, slope);
  float foamBreakup = 0.64 + 0.36 * noise2(surfaceXZ * 0.075 + vec2(uTime * 0.018, -uTime * 0.011));

  vWorldPosition = worldPosition;
  vNormal = localNormal;
  vWaveHeight = height;
  vFoam = clamp(crest * foamBreakup, 0.0, 1.0);
  vViewDistance = distance(cameraPosition, worldPosition);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPosition, 1.0);
}
`;

const oceanFragmentShader = /* glsl */ `
precision highp float;

uniform vec3 uSunDirection;
uniform float uTime;
uniform float uMood;
uniform float uWindSpeed;
uniform float uWindDirection;
uniform float uFoam;

varying vec3 vWorldPosition;
varying vec3 vNormal;
varying float vFoam;
varying float vWaveHeight;
varying float vViewDistance;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Pixel-scale capillary normals are evaluated here instead of on the mesh.
// This keeps the highlight continuous between vertices and removes the
// faceted checkerboard look that a high-frequency vertex field can produce.
vec2 microGradient(vec2 point) {
  vec2 gradient = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float k = mix(7.2, 15.0, fi / 2.0);
    float angle = uWindDirection + (fi - 1.0) * 1.17;
    vec2 direction = normalize(vec2(sin(angle), -cos(angle)));
    float amplitude = (0.0022 + fi * 0.0008) * (0.7 + uWindSpeed * 0.018);
    float phase = dot(point, direction) * k + uTime * (1.6 + fi * 0.4) + fi * 2.1;
    gradient += -amplitude * k * sin(phase) * direction;
  }
  return gradient;
}

vec3 skyRadiance(vec3 direction) {
  vec3 rd = normalize(direction);
  float horizon = smoothstep(-0.16, 0.62, rd.y);
  float storm = clamp(uMood, 0.0, 1.0);
  float blueHour = clamp(-uMood, 0.0, 1.0);
  vec3 horizonColor = vec3(0.34, 0.49, 0.54);
  vec3 zenithColor = vec3(0.014, 0.034, 0.078);
  horizonColor = mix(horizonColor, vec3(0.23, 0.33, 0.36), storm);
  horizonColor = mix(horizonColor, vec3(0.27, 0.43, 0.56), blueHour);
  zenithColor = mix(zenithColor, vec3(0.008, 0.016, 0.032), storm);
  zenithColor = mix(zenithColor, vec3(0.012, 0.037, 0.095), blueHour);
  vec3 color = mix(horizonColor, zenithColor, horizon);
  float haze = exp(-abs(rd.y + 0.015) * 14.0);
  color += vec3(0.12, 0.105, 0.075) * haze * (1.0 - blueHour * 0.35);
  float sunDot = max(dot(rd, normalize(uSunDirection)), 0.0);
  float sunEnergy = mix(1.0, 0.42, storm) * mix(1.0, 0.72, blueHour);
  color += vec3(1.0, 0.58, 0.27) * pow(sunDot, 520.0) * 8.0 * sunEnergy;
  color += vec3(1.0, 0.3, 0.09) * pow(sunDot, 86.0) * 0.075 * sunEnergy;
  return color;
}

void main() {
  vec3 normal = normalize(vNormal);
  vec2 micro = microGradient(vWorldPosition.xz);
  normal = normalize(normal + vec3(-micro.x * 0.72, 0.0, -micro.y * 0.72));
  vec3 viewDirection = normalize(cameraPosition - vWorldPosition);
  vec3 reflectedDirection = reflect(-viewDirection, normal);
  vec3 reflectedSky = skyRadiance(reflectedDirection);

  float facing = max(dot(normal, viewDirection), 0.0);
  float fresnel = 0.035 + 0.965 * pow(1.0 - facing, 5.0);
  float horizonLift = smoothstep(0.0, 0.75, 1.0 - normal.y);

  vec3 deepWater = vec3(0.006, 0.052, 0.075);
  vec3 bodyWater = vec3(0.012, 0.19, 0.215);
  vec3 water = mix(deepWater, bodyWater, clamp(0.26 + horizonLift * 0.4 + fresnel * 0.7, 0.0, 1.0));
  water += vec3(0.0, 0.045, 0.037) * (0.5 + 0.5 * sin(vWorldPosition.x * 0.045 + uTime * 0.15));

  vec3 color = mix(water, reflectedSky, clamp(fresnel * 0.84 + 0.035, 0.0, 0.94));

  float roughness = clamp(0.14 + length(normal.xz) * 0.28, 0.14, 0.46);
  float sunAlignment = max(dot(reflect(-normalize(uSunDirection), normal), viewDirection), 0.0);
  float sunSpecular = pow(sunAlignment, mix(330.0, 88.0, roughness));
  float broadSpecular = pow(sunAlignment, mix(72.0, 32.0, roughness));
  color += vec3(1.0, 0.67, 0.38) * sunSpecular * (2.0 - roughness * 0.65);
  color += vec3(0.46, 0.78, 0.71) * broadSpecular * 0.09;

  float foamNoise = smoothstep(0.28, 0.78, noise2(vWorldPosition.xz * 0.16 + vec2(uTime * 0.025, 0.0)));
  float foam = clamp(vFoam * (0.7 + foamNoise * 0.55) * uFoam, 0.0, 1.0);
  vec3 foamColor = mix(vec3(0.45, 0.72, 0.7), vec3(0.88, 0.98, 0.91), foam);
  color = mix(color, foamColor, foam * 0.74);

  // Atmospheric perspective dissolves the finite simulation tile into the sky.
  float fog = smoothstep(102.0, 235.0, vViewDistance);
  vec3 horizonSky = skyRadiance(normalize(cameraPosition - vWorldPosition + vec3(0.0, 2.0, -8.0)));
  color = mix(color, horizonSky, fog * 0.72);

  float sparkle = pow(max(dot(reflectedDirection, normalize(uSunDirection)), 0.0), 75.0);
  color += vec3(0.6, 0.86, 0.77) * sparkle * (1.0 - fog) * 0.12;

  gl_FragColor = vec4(color, 1.0);
}
`;

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.8));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.98;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 600);
camera.position.set(0, 10.5, 28);
camera.lookAt(0, 0, -36);

const sunDirection = new THREE.Vector3(-0.28, 0.26, -0.925).normalize();
const impulses = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, -100, 0));

const skyMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uSunDirection: { value: sunDirection },
    uTime: { value: 0 },
    uMood: { value: 0 },
  },
  vertexShader: skyVertexShader,
  fragmentShader: skyFragmentShader,
  side: THREE.BackSide,
  depthWrite: false,
  depthTest: false,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(390, 32, 18), skyMaterial);
sky.frustumCulled = false;
scene.add(sky);

const oceanUniforms = {
  uTime: { value: 0 },
  uMood: { value: 0 },
  uWindSpeed: { value: 13 },
  uWindDirection: { value: THREE.MathUtils.degToRad(315) },
  uSwell: { value: 1 },
  uChoppiness: { value: 0.72 },
  uFoam: { value: 0.86 },
  uSunDirection: { value: sunDirection },
  uImpulses: { value: impulses },
};

const segmentCount = window.innerWidth < 700 ? 190 : 340;
const oceanGeometry = new THREE.PlaneGeometry(260, 260, segmentCount, segmentCount);
const oceanMaterial = new THREE.ShaderMaterial({
  uniforms: oceanUniforms,
  vertexShader: oceanVertexShader,
  fragmentShader: oceanFragmentShader,
  // The source PlaneGeometry is in XY while the shader maps it to XZ.
  // DoubleSide keeps the surface visible when that basis flips winding.
  side: THREE.DoubleSide,
  extensions: { derivatives: true },
});
const ocean = new THREE.Mesh(oceanGeometry, oceanMaterial);
ocean.frustumCulled = false;
scene.add(ocean);

const state = {
  windSpeed: 13,
  direction: 315,
  swell: 1,
  choppiness: 0.72,
  foam: 0.78,
  mood: 0,
  running: true,
  simulationTime: 0,
  orbitX: 0,
  orbitY: 0,
};

const elements = {
  windSpeed: document.querySelector('#wind-speed'),
  windSpeedValue: document.querySelector('#wind-speed-value'),
  directionValue: document.querySelector('#wind-direction-value'),
  swell: document.querySelector('#swell'),
  swellValue: document.querySelector('#swell-value'),
  choppiness: document.querySelector('#choppiness'),
  choppinessValue: document.querySelector('#choppiness-value'),
  compass: document.querySelector('#compass'),
  needle: document.querySelector('.compass-needle'),
  pauseButton: document.querySelector('#pause-button'),
  pauseLabel: document.querySelector('#pause-label'),
  surfaceState: document.querySelector('#surface-state'),
  surfaceSubstate: document.querySelector('#surface-substate'),
  fpsValue: document.querySelector('#fps-value'),
  seaHeight: document.querySelector('#sea-height'),
  clock: document.querySelector('#clock'),
};

function cardinalDirection(degrees) {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return names[Math.round((degrees % 360) / 45) % 8];
}

function setRangeFill(input) {
  const percent = ((Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min))) * 100;
  input.style.setProperty('--fill', `${percent}%`);
}

function updateDirectionUI() {
  const degree = (state.direction + 360) % 360;
  elements.directionValue.innerHTML = `${cardinalDirection(degree)} <small>${Math.round(degree)}°</small>`;
  elements.needle.style.transform = `rotate(${degree}deg)`;
}

function syncUI() {
  elements.windSpeed.value = state.windSpeed;
  elements.swell.value = state.swell;
  elements.choppiness.value = state.choppiness;
  setRangeFill(elements.windSpeed);
  setRangeFill(elements.swell);
  setRangeFill(elements.choppiness);
  elements.windSpeedValue.innerHTML = `${state.windSpeed.toFixed(1)} <small>m/s</small>`;
  elements.swellValue.innerHTML = `${state.swell.toFixed(2)} <small>×</small>`;
  elements.choppinessValue.innerHTML = `${state.choppiness.toFixed(2)} <small>κ</small>`;
  updateDirectionUI();
  skyMaterial.uniforms.uMood.value = state.mood;
  oceanUniforms.uMood.value = state.mood;
  oceanUniforms.uWindSpeed.value = state.windSpeed;
  oceanUniforms.uWindDirection.value = THREE.MathUtils.degToRad(state.direction);
  oceanUniforms.uSwell.value = state.swell;
  oceanUniforms.uChoppiness.value = state.choppiness;
  oceanUniforms.uFoam.value = state.foam;
  elements.seaHeight.textContent = (0.22 + state.windSpeed * 0.075 * state.swell).toFixed(2);
}

function setPreset(name) {
  const presets = {
    open: { windSpeed: 13, direction: 315, swell: 1, choppiness: 0.72, foam: 0.78, mood: 0 },
    storm: { windSpeed: 22.4, direction: 28, swell: 1.5, choppiness: 1.04, foam: 1.0, mood: 1 },
    calm: { windSpeed: 5.6, direction: 248, swell: 0.68, choppiness: 0.3, foam: 0.25, mood: -1 },
  };
  Object.assign(state, presets[name]);
  document.querySelectorAll('.preset').forEach((button) => button.classList.toggle('active', button.dataset.preset === name));
  syncUI();
}

elements.windSpeed.addEventListener('input', () => {
  state.windSpeed = Number(elements.windSpeed.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
elements.swell.addEventListener('input', () => {
  state.swell = Number(elements.swell.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
elements.choppiness.addEventListener('input', () => {
  state.choppiness = Number(elements.choppiness.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
document.querySelectorAll('.preset').forEach((button) => button.addEventListener('click', () => setPreset(button.dataset.preset)));

function setPaused(paused) {
  state.running = !paused;
  elements.pauseButton.classList.toggle('is-playing', paused);
  elements.pauseLabel.textContent = paused ? 'RESUME' : 'PAUSE';
  elements.surfaceState.textContent = paused ? 'PAUSED' : 'ACTIVE';
  elements.surfaceSubstate.textContent = paused ? 'time frozen' : 'analytical normal';
}
elements.pauseButton.addEventListener('click', () => setPaused(state.running));
function resetView() {
  state.orbitX = 0;
  state.orbitY = 0;
  setPreset('open');
}
document.querySelector('#reset-view').addEventListener('click', resetView);
window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
  if (event.key.toLowerCase() === 'r') resetView();
  if (event.code === 'Space') {
    event.preventDefault();
    setPaused(state.running);
  }
});

let compassDragging = false;
function updateCompassFromPointer(event) {
  const rect = elements.compass.getBoundingClientRect();
  const x = event.clientX - (rect.left + rect.width / 2);
  const y = event.clientY - (rect.top + rect.height / 2);
  if (Math.hypot(x, y) < 8) return;
  const degrees = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  state.direction = Math.round(degrees);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  updateDirectionUI();
  oceanUniforms.uWindDirection.value = THREE.MathUtils.degToRad(state.direction);
}
elements.compass.addEventListener('pointerdown', (event) => {
  compassDragging = true;
  elements.compass.setPointerCapture(event.pointerId);
  updateCompassFromPointer(event);
});
elements.compass.addEventListener('pointermove', (event) => {
  if (compassDragging) updateCompassFromPointer(event);
});
elements.compass.addEventListener('pointerup', () => { compassDragging = false; });
elements.compass.addEventListener('pointercancel', () => { compassDragging = false; });

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const impactPoint = new THREE.Vector3();
let pointerDown = false;
let pointerMoved = false;
let lastPointer = { x: 0, y: 0 };
let impulseIndex = 0;

canvas.addEventListener('pointerdown', (event) => {
  pointerDown = true;
  pointerMoved = false;
  lastPointer = { x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (!pointerDown) return;
  const dx = event.clientX - lastPointer.x;
  const dy = event.clientY - lastPointer.y;
  if (Math.abs(dx) + Math.abs(dy) > 2) pointerMoved = true;
  state.orbitX = THREE.MathUtils.clamp(state.orbitX - dx * 0.0021, -0.72, 0.72);
  state.orbitY = THREE.MathUtils.clamp(state.orbitY + dy * 0.0015, -0.38, 0.38);
  lastPointer = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener('pointerup', (event) => {
  if (pointerDown && !pointerMoved) {
    pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    if (raycaster.ray.intersectPlane(waterPlane, impactPoint)) {
      if (Math.abs(impactPoint.x) < 122 && Math.abs(impactPoint.z) < 122) {
        impulses[impulseIndex].set(impactPoint.x, impactPoint.z, state.simulationTime, 1.0);
        impulseIndex = (impulseIndex + 1) % impulses.length;
      }
    }
  }
  pointerDown = false;
  pointerMoved = false;
});
canvas.addEventListener('pointercancel', () => { pointerDown = false; pointerMoved = false; });

function applyCamera() {
  const desired = new THREE.Vector3(
    Math.sin(state.orbitX) * 35,
    10.5 + state.orbitY * 17,
    Math.cos(state.orbitX) * 28,
  );
  camera.position.lerp(desired, 0.075);
  camera.lookAt(state.orbitX * 3.2, 0.15 + state.orbitY * 1.5, -36);
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, width < 700 ? 1.35 : 1.8));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

syncUI();
setPaused(false);

let lastFrame = performance.now();
let frameAccumulator = 0;
let frameCount = 0;
const startedAt = performance.now();

function animate(now) {
  requestAnimationFrame(animate);
  const delta = Math.min((now - lastFrame) / 1000, 0.08);
  lastFrame = now;

  if (state.running) state.simulationTime += delta;
  oceanUniforms.uTime.value = state.simulationTime;
  skyMaterial.uniforms.uTime.value = state.simulationTime;
  applyCamera();
  renderer.render(scene, camera);

  frameAccumulator += delta;
  frameCount += 1;
  if (frameAccumulator > 0.5) {
    const fps = Math.round(frameCount / frameAccumulator);
    elements.fpsValue.textContent = String(Math.min(99, fps));
    frameAccumulator = 0;
    frameCount = 0;
  }
  const elapsed = Math.floor((now - startedAt) / 1000);
  const hours = String(Math.floor(elapsed / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0');
  const seconds = String(elapsed % 60).padStart(2, '0');
  elements.clock.textContent = `${hours}:${minutes}:${seconds}`;
}

requestAnimationFrame(animate);
