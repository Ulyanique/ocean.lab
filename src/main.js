import { Matrix4, MathUtils, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3, Vector4 } from 'three';
import './style.css';

const canvas = document.querySelector('#ocean-canvas');
const ui = {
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
  controlPanel: document.querySelector('#control-panel'),
  controlsToggle: document.querySelector('#controls-toggle'),
  panelClose: document.querySelector('#panel-close'),
  focusButton: document.querySelector('#focus-button'),
  renderScale: document.querySelector('#render-scale'),
  renderScaleValue: document.querySelector('#render-scale-value'),
  qualityReadout: document.querySelector('#quality-readout'),
  cameraFov: document.querySelector('#camera-fov'),
  cameraFovValue: document.querySelector('#camera-fov-value'),
  cameraHeight: document.querySelector('#camera-height'),
  cameraHeightValue: document.querySelector('#camera-height-value'),
  cameraSpeed: document.querySelector('#camera-speed'),
  cameraSpeedValue: document.querySelector('#camera-speed-value'),
  cameraPresets: document.querySelectorAll('[data-camera-height]'),
  panelTabs: document.querySelectorAll('.panel-tab'),
  controlViews: document.querySelectorAll('.control-view'),
  moduleToggles: document.querySelectorAll('[data-module]'),
  qualityOptions: document.querySelectorAll('[data-quality]'),
};

const oceanShader = /* wgsl */ `
struct OceanUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  params0: vec4<f32>, // time, wind speed, wind heading radians, swell
  params1: vec4<f32>, // choppiness, foam, weather mood, unused
  params2: vec4<f32>, // physics, displacement, gerstner chop, micro normals
  params3: vec4<f32>, // reflections, foam, subsurface, sky
  environment: vec4<f32>, // island x, island z, radius, waterline
  impulses: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> u: OceanUniforms;
@group(0) @binding(1) var fieldTexture: texture_2d<f32>;
@group(0) @binding(2) var fieldSampler: sampler;
@group(0) @binding(3) var fieldOutput: texture_storage_2d<rgba16float, write>;

struct Sample {
  height: f32,
  gradient: vec2<f32>,
  lateral: vec2<f32>,
  gerstnerNormal: vec3<f32>,
  foam: f32,
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) foam: f32,
  @location(3) viewDistance: f32,
};

const PI: f32 = 3.14159265359;
const GRAVITY: f32 = 9.81;
const SPECTRAL_WAVES: i32 = 20;

fn hash11(value: f32) -> f32 {
  var p = fract(value * 0.1031);
  p = p * (p + 33.33);
  p = p * (p + p);
  return fract(p);
}

fn hash21(point: vec2<f32>) -> f32 {
  var p = fract(point * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}

fn noise2(point: vec2<f32>) -> f32 {
  let cell = floor(point);
  var local = fract(point);
  local = local * local * (3.0 - 2.0 * local);
  return mix(
    mix(hash21(cell), hash21(cell + vec2<f32>(1.0, 0.0)), local.x),
    mix(hash21(cell + vec2<f32>(0.0, 1.0)), hash21(cell + vec2<f32>(1.0, 1.0)), local.x),
    local.y
  );
}

fn headingDirection(angle: f32) -> vec2<f32> {
  return normalize(vec2<f32>(sin(angle), -cos(angle)));
}

fn spectralEnergy(k: f32, direction: vec2<f32>, wind: vec2<f32>) -> f32 {
  let windSpeed = u.params0.y;
  let windLength = max(4.0, windSpeed * windSpeed / GRAVITY);
  let alignment = max(dot(direction, wind), 0.0);
  var phillips = 0.00082 * exp(-1.0 / max(k * k * windLength * windLength, 0.0001));
  phillips = phillips * pow(alignment, 2.8) / max(pow(k, 4.0), 0.0001);
  phillips = phillips * exp(-k * k * 0.018);

  let peakK = GRAVITY / max(windSpeed * windSpeed, 4.0);
  let peak = exp(-pow((k - peakK) / max(peakK * 0.65, 0.025), 2.0));
  return phillips * (1.0 + 1.45 * peak);
}

fn oceanSample(point: vec2<f32>) -> Sample {
  var result: Sample;
  result.height = 0.0;
  result.gradient = vec2<f32>(0.0);
  result.lateral = vec2<f32>(0.0);
  result.gerstnerNormal = vec3<f32>(0.0);
  result.foam = 0.0;

  let time = u.params0.x;
  let windSpeed = u.params0.y;
  let windHeading = u.params0.z;
  let swell = u.params0.w;
  let choppiness = u.params1.x;
  let wind = headingDirection(windHeading);
  if (u.params2.x < 0.5) { return result; }
  let windScale = mix(0.72, 1.52, clamp(windSpeed / 22.0, 0.0, 1.0));
  let spread = mix(1.8, 0.72, clamp(windSpeed / 20.0, 0.0, 1.0));

  for (var i: i32 = 0; i < SPECTRAL_WAVES; i = i + 1) {
    let fi = f32(i);
    let normalizedIndex = (fi + 0.5) / f32(SPECTRAL_WAVES);
    let wavelength = mix(2.8, 66.0, pow(normalizedIndex, 1.24)) * swell * windScale;
    let k = 2.0 * PI / wavelength;
    let angle = windHeading + (hash11(fi * 9.17 + 2.4) - 0.5) * spread;
    let direction = headingDirection(angle);
    let energy = spectralEnergy(k, direction, wind);
    var amplitude = 0.075 * sqrt(max(energy * k * k, 0.0));
    amplitude = amplitude * mix(0.62, 1.28, clamp(windSpeed / 18.0, 0.0, 1.0));
    amplitude = amplitude * (0.78 + 0.22 * hash11(fi + 4.7));
    amplitude = clamp(amplitude, 0.004, 0.46) * swell;

    let frequency = sqrt(GRAVITY * k);
    let phase = dot(point, direction) * k + frequency * time * 0.72 + hash11(fi * 3.1) * 6.28318;
    let sine = sin(phase);
    let cosine = cos(phase);
    let steepness = clamp(choppiness * amplitude * k * 1.42, 0.0, 0.82);

    result.height = result.height + amplitude * cosine;
    result.gradient = result.gradient - amplitude * k * sine * direction;
    result.lateral = result.lateral + direction * (amplitude * steepness * sine);

    let horizontalAmplitude = amplitude * steepness;
    let tangentX = vec3<f32>(
      1.0 + horizontalAmplitude * k * direction.x * direction.x * cosine,
      -amplitude * k * direction.x * sine,
      horizontalAmplitude * k * direction.x * direction.y * cosine,
    );
    let tangentZ = vec3<f32>(
      horizontalAmplitude * k * direction.x * direction.y * cosine,
      -amplitude * k * direction.y * sine,
      1.0 + horizontalAmplitude * k * direction.y * direction.y * cosine,
    );
    result.gerstnerNormal = result.gerstnerNormal + cross(tangentZ, tangentX);
    let horizontalJacobian = tangentX.x * tangentZ.z - tangentX.z * tangentZ.x;
    result.foam = result.foam + max(0.0, 1.0 - horizontalJacobian) * 0.24;
  }

  for (var i: i32 = 0; i < 4; i = i + 1) {
    let fi = f32(i);
    let wavelength = (1.45 + fi * 0.62) * (0.82 + windSpeed * 0.014);
    let k = 2.0 * PI / wavelength;
    let angle = windHeading + (hash11(fi * 7.31 + 19.0) - 0.5) * 2.7;
    let direction = headingDirection(angle);
    let amplitude = (0.0022 + 0.0007 * hash11(fi + 3.0)) * (0.42 + choppiness * 0.56);
    let phase = dot(point, direction) * k + sqrt(GRAVITY * k) * time * 0.92 + fi * 1.7;
    result.height = result.height + amplitude * cos(phase);
    result.gradient = result.gradient - amplitude * k * sin(phase) * direction;
  }

  for (var i: i32 = 0; i < 4; i = i + 1) {
    let impulse = u.impulses[i];
    let age = time - impulse.z;
    if (age > 0.0 && age < 5.5 && impulse.w > 0.0) {
      let offset = point - impulse.xy;
      let distanceToImpact = length(offset);
      let radius = age * (2.9 + windSpeed * 0.075);
      let width = 0.11 + age * 0.042;
      let ringDistance = distanceToImpact - radius;
      let ring = exp(-pow(ringDistance / width, 2.0));
      let envelope = exp(-age * 0.82) * impulse.w;
      let wave = sin(ringDistance * 10.0) * ring * envelope;
      result.height = result.height + wave * 0.46;
      if (distanceToImpact > 0.001) {
        result.gradient = result.gradient + normalize(offset) * wave * 1.4;
      }
    }
  }

  result.gerstnerNormal = normalize(result.gerstnerNormal);
  return result;
}

@vertex
fn vertexMain(@location(0) position: vec2<f32>) -> VertexOutput {
  // The compute field is sampled with linear filtering, giving the render
  // mesh a continuous displacement instead of evaluating 24 waves per vertex.
  let uv = clamp(position / 260.0 + vec2<f32>(0.5), vec2<f32>(0.002), vec2<f32>(0.998));
  let texel = vec2<f32>(1.0 / 256.0);
  let field = textureSampleLevel(fieldTexture, fieldSampler, uv, 0.0);
  let displacementEnabled = select(0.0, 1.0, u.params2.y > 0.5);
  let chopEnabled = select(0.0, 1.0, u.params2.z > 0.5);
  let fieldLeft = textureSampleLevel(fieldTexture, fieldSampler, uv - vec2<f32>(texel.x, 0.0), 0.0);
  let fieldRight = textureSampleLevel(fieldTexture, fieldSampler, uv + vec2<f32>(texel.x, 0.0), 0.0);
  let fieldBack = textureSampleLevel(fieldTexture, fieldSampler, uv - vec2<f32>(0.0, texel.y), 0.0);
  let fieldFront = textureSampleLevel(fieldTexture, fieldSampler, uv + vec2<f32>(0.0, texel.y), 0.0);
  let cellSize = 260.0 / 256.0;
  let gradient = vec2<f32>(
    (fieldRight.r - fieldLeft.r) / (2.0 * cellSize),
    (fieldFront.r - fieldBack.r) / (2.0 * cellSize),
  );
  let surfaceXZ = position + field.gb * u.params1.x * chopEnabled * displacementEnabled;
  let worldPosition = vec3<f32>(surfaceXZ.x, field.r * displacementEnabled, surfaceXZ.y);
  let normal = normalize(vec3<f32>(-gradient.x * 0.72, 1.0, -gradient.y * 0.72));
  let slope = length(gradient);
  let slopeCrest = smoothstep(0.34, 1.18, slope);
  let jacobianCrest = clamp(field.a * 0.68, 0.0, 1.0);
  let crest = max(slopeCrest, jacobianCrest);
  let foamBreakup = 0.64 + 0.36 * noise2(surfaceXZ * 0.075 + vec2<f32>(u.params0.x * 0.018, -u.params0.x * 0.011));

  var output: VertexOutput;
  output.position = u.viewProj * vec4<f32>(worldPosition, 1.0);
  output.worldPosition = worldPosition;
  output.normal = normal;
  output.foam = clamp(crest * foamBreakup, 0.0, 1.0);
  output.viewDistance = distance(u.cameraPos.xyz, worldPosition);
  return output;
}

fn displayColor(color: vec3<f32>) -> vec3<f32> {
  let mapped = color / (color + vec3<f32>(1.0));
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(0.454545));
}

fn skyRadiance(direction: vec3<f32>) -> vec3<f32> {
  if (u.params3.w < 0.5) { return vec3<f32>(0.0); }
  let rd = normalize(direction);
  let horizon = smoothstep(-0.16, 0.62, rd.y);
  let storm = clamp(u.params1.z, 0.0, 1.0);
  let blueHour = clamp(-u.params1.z, 0.0, 1.0);
  var horizonColor = vec3<f32>(0.34, 0.49, 0.54);
  var zenithColor = vec3<f32>(0.014, 0.034, 0.078);
  horizonColor = mix(horizonColor, vec3<f32>(0.15, 0.23, 0.27), storm);
  horizonColor = mix(horizonColor, vec3<f32>(0.27, 0.43, 0.56), blueHour);
  zenithColor = mix(zenithColor, vec3<f32>(0.004, 0.009, 0.02), storm);
  zenithColor = mix(zenithColor, vec3<f32>(0.012, 0.037, 0.095), blueHour);
  var color = mix(horizonColor, zenithColor, horizon);
  let haze = exp(-abs(rd.y + 0.015) * 14.0);
  color = color + vec3<f32>(0.12, 0.105, 0.075) * haze * (1.0 - blueHour * 0.35);
  let sunDot = max(dot(rd, normalize(u.sunDir.xyz)), 0.0);
  let sunEnergy = mix(1.0, 0.28, storm) * mix(1.0, 0.72, blueHour);
  color = color + vec3<f32>(1.0, 0.58, 0.27) * pow(sunDot, 720.0) * 7.0 * sunEnergy;
  color = color + vec3<f32>(1.0, 0.3, 0.09) * pow(sunDot, 190.0) * 0.045 * sunEnergy;
  return color;
}

fn microGradient(point: vec2<f32>) -> vec2<f32> {
  var gradient = vec2<f32>(0.0);
  for (var i: i32 = 0; i < 3; i = i + 1) {
    let fi = f32(i);
    let k = mix(5.0, 10.5, fi / 2.0);
    let angle = u.params0.z + (fi - 1.0) * 1.17;
    let direction = headingDirection(angle);
    let amplitude = (0.0011 + fi * 0.00045) * (0.7 + u.params0.y * 0.014);
    let phase = dot(point, direction) * k + u.params0.x * (1.6 + fi * 0.4) + fi * 2.1;
    gradient = gradient - amplitude * k * sin(phase) * direction;
  }
  return gradient;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  var normal = normalize(input.normal);
  let microEnabled = select(0.0, 1.0, u.params2.w > 0.5);
  let micro = microGradient(input.worldPosition.xz) * microEnabled;
  normal = normalize(normal + vec3<f32>(-micro.x * 0.72, 0.0, -micro.y * 0.72));
  let viewDirection = normalize(u.cameraPos.xyz - input.worldPosition);
  let reflectedDirection = reflect(-viewDirection, normal);
  let reflectedSky = skyRadiance(reflectedDirection);
  let reflectionsEnabled = select(0.0, 1.0, u.params3.x > 0.5);

  let facing = max(dot(normal, viewDirection), 0.0);
  let fresnel = 0.035 + 0.965 * pow(1.0 - facing, 5.0);
  let horizonLift = smoothstep(0.0, 0.75, 1.0 - normal.y);
  let deepWater = vec3<f32>(0.006, 0.052, 0.075);
  let bodyWater = vec3<f32>(0.012, 0.19, 0.215);
  var water = mix(deepWater, bodyWater, clamp(0.26 + horizonLift * 0.4 + fresnel * 0.7, 0.0, 1.0));
  let waterNoise = noise2(input.worldPosition.xz * 0.035 + vec2<f32>(u.params0.x * 0.006, -u.params0.x * 0.004));
  let waterDetail = noise2(input.worldPosition.xz * 0.12 + vec2<f32>(-u.params0.x * 0.02, u.params0.x * 0.014));
  water = water + vec3<f32>(0.0, 0.032, 0.026) * (waterNoise - 0.42);
  water = water + vec3<f32>(0.0, 0.012, 0.009) * (waterDetail - 0.46);
  var color = mix(water, reflectedSky, clamp(fresnel * 0.84 + 0.035, 0.0, 0.94) * reflectionsEnabled);

  let shoreDistance = distance(input.worldPosition.xz, u.environment.xy);
  let shallows = 1.0 - smoothstep(max(0.0, u.environment.z - 15.0), u.environment.z + 1.0, shoreDistance);
  let shallowColor = vec3<f32>(0.02, 0.32, 0.29);
  color = mix(color, shallowColor, shallows * 0.42);
  let causticA = abs(sin(input.worldPosition.x * 1.25 + input.worldPosition.z * 0.74 + u.params0.x * 0.55));
  let causticB = abs(sin(input.worldPosition.x * -0.62 + input.worldPosition.z * 1.46 - u.params0.x * 0.38));
  color = color + vec3<f32>(0.04, 0.18, 0.13) * pow(causticA * causticB, 2.0) * shallows * 0.5;

  // Light that enters a thin crest is scattered forward through the water.
  // It is deliberately broad and low-energy so it reads as volume, not paint.
  let subsurface = pow(max(dot(viewDirection, -normalize(u.sunDir.xyz)), 0.0), 3.0);
  let subsurfaceEnabled = select(0.0, 1.0, u.params3.z > 0.5);
  color = color + vec3<f32>(0.008, 0.085, 0.068) * subsurface * 0.35 * subsurfaceEnabled;

  let roughness = clamp(0.14 + length(normal.xz) * 0.28, 0.14, 0.46);
  let sunAlignment = max(dot(reflect(-normalize(u.sunDir.xyz), normal), viewDirection), 0.0);
  let sunSpecular = pow(sunAlignment, mix(330.0, 88.0, roughness));
  let broadSpecular = pow(sunAlignment, mix(72.0, 32.0, roughness));
  color = color + vec3<f32>(1.0, 0.67, 0.38) * sunSpecular * (2.0 - roughness * 0.65);
  color = color + vec3<f32>(0.46, 0.78, 0.71) * broadSpecular * 0.09;

  let foamNoise = smoothstep(0.28, 0.78, noise2(input.worldPosition.xz * 0.16 + vec2<f32>(u.params0.x * 0.025, 0.0)));
  let foamEnabled = select(0.0, 1.0, u.params3.y > 0.5);
  let foam = clamp(input.foam * (0.7 + foamNoise * 0.55) * u.params1.y * foamEnabled, 0.0, 1.0);
  let foamColor = mix(vec3<f32>(0.45, 0.72, 0.7), vec3<f32>(0.88, 0.98, 0.91), foam);
  color = mix(color, foamColor, foam * 0.74);

  let fog = smoothstep(102.0, 235.0, input.viewDistance);
  let horizonSky = skyRadiance(normalize(u.cameraPos.xyz - input.worldPosition + vec3<f32>(0.0, 2.0, -8.0)));
  color = mix(color, horizonSky, fog * 0.72);
  let sparkle = pow(max(dot(reflectedDirection, normalize(u.sunDir.xyz)), 0.0), 75.0);
  color = color + vec3<f32>(0.6, 0.86, 0.77) * sparkle * (1.0 - fog) * 0.12;

  let underwater = select(0.0, 1.0, u.cameraPos.y < u.environment.w);
  let underwaterDepth = clamp((u.environment.w - u.cameraPos.y) * 0.045, 0.0, 0.72);
  let underwaterColor = vec3<f32>(0.005, 0.19, 0.20);
  color = mix(color, underwaterColor, underwater * (0.58 + underwaterDepth * 0.32));
  color = color + vec3<f32>(0.02, 0.18, 0.12) * shallows * underwater * 0.22;
  return vec4<f32>(displayColor(color), 1.0);
}

@compute @workgroup_size(8, 8)
fn computeField(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= 256u || id.y >= 256u) { return; }
  let uv = (vec2<f32>(f32(id.x), f32(id.y)) + vec2<f32>(0.5)) / 256.0;
  let point = (uv - vec2<f32>(0.5)) * 260.0;
  let sample = oceanSample(point);
  textureStore(
    fieldOutput,
    vec2<i32>(i32(id.x), i32(id.y)),
    vec4<f32>(sample.height, sample.lateral.x, sample.lateral.y, sample.foam),
  );
}
`;

const landShader = /* wgsl */ `
struct LandUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  timeFlags: vec4<f32>, // time, underwater, reserved
};

@group(0) @binding(0) var<uniform> u: LandUniforms;

struct LandVertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) distanceToCamera: f32,
};

@vertex
fn landVertex(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
) -> LandVertexOutput {
  var output: LandVertexOutput;
  output.position = u.viewProj * vec4<f32>(position, 1.0);
  output.worldPosition = position;
  output.normal = normal;
  output.color = color;
  output.distanceToCamera = distance(u.cameraPos.xyz, position);
  return output;
}

fn displayColor(color: vec3<f32>) -> vec3<f32> {
  let mapped = color / (color + vec3<f32>(1.0));
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(0.454545));
}

@fragment
fn landFragment(input: LandVertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(input.normal);
  let sun = max(dot(n, normalize(u.sunDir.xyz)), 0.0);
  var color = input.color * (0.44 + sun * 0.72);
  let underwater = select(0.0, 1.0, u.cameraPos.y < 0.0);
  let causticA = abs(sin(input.worldPosition.x * 0.72 + input.worldPosition.z * 1.13 + u.timeFlags.x * 0.34));
  let causticB = abs(sin(input.worldPosition.x * -1.08 + input.worldPosition.z * 0.46 - u.timeFlags.x * 0.27));
  let caustics = pow(causticA * causticB, 2.0);
  color = color + vec3<f32>(0.025, 0.18, 0.14) * caustics * underwater * smoothstep(-11.0, -1.0, -input.worldPosition.y);
  color = mix(color, color * vec3<f32>(0.12, 0.52, 0.56), underwater * 0.52);
  let fog = smoothstep(90.0, 220.0, input.distanceToCamera);
  color = mix(color, vec3<f32>(0.24, 0.38, 0.4), fog * 0.65);
  return vec4<f32>(displayColor(color), 1.0);
}
`;

const skyShader = /* wgsl */ `
struct SkyUniforms {
  cameraPos: vec4<f32>,
  cameraRight: vec4<f32>,
  cameraUp: vec4<f32>,
  cameraForward: vec4<f32>,
  sunDir: vec4<f32>,
  timeMood: vec4<f32>, // time, mood, tan half fov, aspect
  flags: vec4<f32>, // sky enabled + reserved slots
};

@group(0) @binding(0) var<uniform> u: SkyUniforms;

struct SkyVertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

fn hash21(point: vec2<f32>) -> f32 {
  var p = fract(point * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}

fn noise2(point: vec2<f32>) -> f32 {
  let cell = floor(point);
  var local = fract(point);
  local = local * local * (3.0 - 2.0 * local);
  return mix(
    mix(hash21(cell), hash21(cell + vec2<f32>(1.0, 0.0)), local.x),
    mix(hash21(cell + vec2<f32>(0.0, 1.0)), hash21(cell + vec2<f32>(1.0, 1.0)), local.x),
    local.y
  );
}

fn fbm(point: vec2<f32>) -> f32 {
  var p = point;
  var value = 0.0;
  var amplitude = 0.5;
  for (var i: i32 = 0; i < 4; i = i + 1) {
    value = value + noise2(p) * amplitude;
    p = p * 2.03 + 17.1;
    amplitude = amplitude * 0.5;
  }
  return value;
}

fn displayColor(color: vec3<f32>) -> vec3<f32> {
  let mapped = color / (color + vec3<f32>(1.0));
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(0.454545));
}

fn skyRadiance(direction: vec3<f32>) -> vec3<f32> {
  let rd = normalize(direction);
  let horizon = smoothstep(-0.16, 0.62, rd.y);
  let mood = u.timeMood.y;
  let storm = clamp(mood, 0.0, 1.0);
  let blueHour = clamp(-mood, 0.0, 1.0);
  var horizonColor = vec3<f32>(0.34, 0.49, 0.54);
  var zenithColor = vec3<f32>(0.014, 0.034, 0.078);
  horizonColor = mix(horizonColor, vec3<f32>(0.15, 0.23, 0.27), storm);
  horizonColor = mix(horizonColor, vec3<f32>(0.27, 0.43, 0.56), blueHour);
  zenithColor = mix(zenithColor, vec3<f32>(0.004, 0.009, 0.02), storm);
  zenithColor = mix(zenithColor, vec3<f32>(0.012, 0.037, 0.095), blueHour);
  var color = mix(horizonColor, zenithColor, horizon);
  let haze = exp(-abs(rd.y + 0.015) * 14.0);
  color = color + vec3<f32>(0.12, 0.105, 0.075) * haze * (1.0 - blueHour * 0.35);
  let cloudUv = rd.xz / max(0.12, rd.y + 0.38);
  let cloudBand = smoothstep(0.57, 0.82, fbm(cloudUv * 0.42 + vec2<f32>(u.timeMood.x * 0.0015, 0.0))) * smoothstep(0.04, 0.52, rd.y);
  color = mix(color, color + vec3<f32>(0.09, 0.095, 0.085), cloudBand * mix(0.18, 0.68, storm));
  let sunDot = max(dot(rd, normalize(u.sunDir.xyz)), 0.0);
  let sunEnergy = mix(1.0, 0.28, storm) * mix(1.0, 0.72, blueHour);
  color = color + vec3<f32>(1.0, 0.58, 0.27) * pow(sunDot, 720.0) * 7.0 * sunEnergy;
  color = color + vec3<f32>(1.0, 0.3, 0.09) * pow(sunDot, 190.0) * 0.045 * sunEnergy;
  return color;
}

@vertex
fn skyVertex(@builtin(vertex_index) vertexIndex: u32) -> SkyVertexOutput {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  var output: SkyVertexOutput;
  output.position = vec4<f32>(positions[vertexIndex], 1.0, 1.0);
  output.ndc = positions[vertexIndex];
  return output;
}

@fragment
fn skyFragment(input: SkyVertexOutput) -> @location(0) vec4<f32> {
  if (u.flags.x < 0.5) { return vec4<f32>(0.004, 0.012, 0.018, 1.0); }
  let tanHalfFov = u.timeMood.z;
  let aspect = u.timeMood.w;
  let ray = normalize(
    u.cameraForward.xyz
      + u.cameraRight.xyz * input.ndc.x * tanHalfFov * aspect
      + u.cameraUp.xyz * input.ndc.y * tanHalfFov
  );
  if (u.flags.y > 0.5) {
    // Underwater rays above the horizon form the bright Snell window; rays
    // below it dissolve into blue-green volume instead of showing a flat sky.
    let surfaceWindow = smoothstep(-0.16, 0.42, ray.y);
    let depth = clamp(-u.cameraPos.y, 0.0, 30.0);
    let absorption = exp(-depth * 0.028);
    let deepVolume = vec3<f32>(0.0015, 0.026, 0.043);
    let windowVolume = vec3<f32>(0.012, 0.18, 0.22);
    var underwaterColor = mix(deepVolume, windowVolume, surfaceWindow * (0.66 + absorption * 0.34));
    let sunVector = normalize(vec3<f32>(u.sunDir.x * 0.32, max(u.sunDir.y, 0.16), u.sunDir.z * 0.32));
    let shafts = pow(max(dot(ray, sunVector), 0.0), 8.0);
    let animatedRays = 0.72 + 0.28 * sin(input.ndc.x * 9.0 + input.ndc.y * 4.0 + u.timeMood.x * 0.18);
    underwaterColor = underwaterColor + vec3<f32>(0.012, 0.15, 0.12) * shafts * animatedRays * surfaceWindow;
    let suspended = 0.5 + 0.5 * sin(input.ndc.x * 43.0 + input.ndc.y * 31.0 + u.timeMood.x * 0.4);
    underwaterColor = underwaterColor + vec3<f32>(0.002, 0.014, 0.015) * suspended * (1.0 - surfaceWindow * 0.5);
    return vec4<f32>(displayColor(underwaterColor), 1.0);
  }
  return vec4<f32>(displayColor(skyRadiance(ray)), 1.0);
}
`;

const state = {
  windSpeed: 13,
  direction: 315,
  swell: 1,
  choppiness: 0.72,
  foamAmount: 0.78,
  mood: 0,
  running: true,
  physics: true,
  displacement: true,
  chop: true,
  reflections: true,
  micro: true,
  foam: true,
  subsurface: true,
  sky: true,
  grain: true,
  quality: 'auto',
  renderScale: 1,
  adaptiveScale: 1,
  cameraFov: 48,
  cameraHeight: 10.5,
  moveSpeed: 8,
  cameraX: 0,
  cameraZ: 28,
  yaw: 0,
  pitch: 0.10,
  focusMode: false,
  simulationTime: 0,
};

const sunDirection = new Vector3(-0.28, 0.26, -0.925).normalize();
const ISLAND = { x: 0, z: -55, radius: 25, waterline: 0 };
const impulses = Array.from({ length: 4 }, () => new Vector4(0, 0, -100, 0));
const camera = new PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 600);
camera.position.set(0, 10.5, 28);
camera.rotation.order = 'YXZ';
camera.rotation.set(0.10, 0, 0);
const viewProjection = new Matrix4();
const raycaster = new Raycaster();
const pointer = new Vector2();
const waterPlane = new Plane(new Vector3(0, 1, 0), 0);
const impactPoint = new Vector3();
const desiredCamera = new Vector3();
const lookTarget = new Vector3();
let impulseIndex = 0;
let webgpu = null;
let depthTexture = null;
let oceanUniformBuffer = null;
let skyUniformBuffer = null;
let fieldTexture = null;
let fieldSampler = null;
let oceanBindGroup = null;
let computeBindGroup = null;
let skyBindGroup = null;
let oceanPipeline = null;
let computePipeline = null;
let skyPipeline = null;
let landPipeline = null;
let landUniformBuffer = null;
let landBindGroup = null;
let landVertexBuffer = null;
let landVertexCount = 0;
let vertexBuffer = null;
let indexBuffer = null;
let indexCount = 0;
let device = null;
let context = null;
let canvasFormat = null;
const FIELD_SIZE = 256;
const QUALITY_PROFILES = {
  auto: { label: 'ADAPTIVE', segments: window.innerWidth < 700 ? 190 : 340, pixelRatio: window.innerWidth < 700 ? 1.35 : 1.8 },
  low: { label: 'DRAFT', segments: 160, pixelRatio: 0.8 },
  medium: { label: 'BALANCED', segments: 240, pixelRatio: 1.0 },
  high: { label: 'HIGH', segments: 340, pixelRatio: 1.35 },
  ultra: { label: 'ULTRA', segments: 480, pixelRatio: 1.7 },
};
let gridSegments = 0;
let fieldInitialized = false;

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
  ui.directionValue.innerHTML = `${cardinalDirection(degree)} <small>${Math.round(degree)}°</small>`;
  ui.needle.style.transform = `rotate(${degree}deg)`;
}

function syncUI() {
  ui.windSpeed.value = state.windSpeed;
  ui.swell.value = state.swell;
  ui.choppiness.value = state.choppiness;
  setRangeFill(ui.windSpeed);
  setRangeFill(ui.swell);
  setRangeFill(ui.choppiness);
  ui.windSpeedValue.innerHTML = `${state.windSpeed.toFixed(1)} <small>m/s</small>`;
  ui.swellValue.innerHTML = `${state.swell.toFixed(2)} <small>×</small>`;
  ui.choppinessValue.innerHTML = `${state.choppiness.toFixed(2)} <small>κ</small>`;
  ui.renderScale.value = state.renderScale;
  ui.renderScaleValue.innerHTML = `${state.renderScale.toFixed(2)} <small>×</small>`;
  ui.cameraFov.value = state.cameraFov;
  ui.cameraFovValue.innerHTML = `${state.cameraFov.toFixed(0)} <small>°</small>`;
  ui.cameraHeight.value = state.cameraHeight;
  ui.cameraHeightValue.innerHTML = `${state.cameraHeight.toFixed(1)} <small>m</small>`;
  ui.cameraSpeed.value = state.moveSpeed;
  ui.cameraSpeedValue.innerHTML = `${state.moveSpeed.toFixed(1)} <small>m/s</small>`;
  ui.cameraPresets.forEach((button) => button.classList.toggle('active', Math.abs(Number(button.dataset.cameraHeight) - state.cameraHeight) < 0.1));
  setRangeFill(ui.renderScale);
  setRangeFill(ui.cameraFov);
  setRangeFill(ui.cameraHeight);
  setRangeFill(ui.cameraSpeed);
  const profile = QUALITY_PROFILES[state.quality];
  ui.qualityOptions.forEach((button) => button.classList.toggle('active', button.dataset.quality === state.quality));
  ui.qualityReadout.textContent = `${profile.label} / ${profile.segments} GRID`;
  ui.seaHeight.textContent = (0.22 + state.windSpeed * 0.075 * state.swell).toFixed(2);
  updateDirectionUI();
}

function setPreset(name) {
  const presets = {
    open: { windSpeed: 13, direction: 315, swell: 1, choppiness: 0.72, foamAmount: 0.78, mood: 0 },
    storm: { windSpeed: 22.4, direction: 28, swell: 1.5, choppiness: 1.04, foamAmount: 1.0, mood: 1 },
    calm: { windSpeed: 5.6, direction: 248, swell: 0.68, choppiness: 0.3, foamAmount: 0.25, mood: -1 },
  };
  Object.assign(state, presets[name]);
  document.querySelectorAll('.preset').forEach((button) => button.classList.toggle('active', button.dataset.preset === name));
  syncUI();
}

function setPaused(paused) {
  state.running = !paused;
  ui.pauseButton.classList.toggle('is-playing', paused);
  ui.pauseLabel.textContent = paused ? 'RESUME' : 'PAUSE';
  ui.surfaceState.textContent = paused ? 'PAUSED' : (state.physics ? 'ACTIVE' : 'FROZEN');
  ui.surfaceSubstate.textContent = paused ? 'clock frozen' : (state.physics ? 'WGSL compute field' : 'compute suspended');
}

function resetView() {
  state.cameraX = 0;
  state.cameraZ = 28;
  state.yaw = 0;
  state.pitch = 0.10;
  state.cameraFov = 48;
  state.cameraHeight = 10.5;
  state.moveSpeed = 8;
  updateCameraSettings();
  setPreset('open');
  syncUI();
}

function setControlsOpen(open) {
  ui.controlPanel.classList.toggle('is-open', open);
  ui.controlPanel.setAttribute('aria-hidden', String(!open));
  ui.controlsToggle.classList.toggle('is-active', open);
  ui.controlsToggle.setAttribute('aria-expanded', String(open));
}
ui.controlsToggle.addEventListener('click', () => setControlsOpen(!ui.controlPanel.classList.contains('is-open')));
ui.panelClose.addEventListener('click', () => setControlsOpen(false));

ui.panelTabs.forEach((tab) => tab.addEventListener('click', () => {
  const view = tab.dataset.view;
  ui.panelTabs.forEach((item) => item.classList.toggle('active', item === tab));
  ui.controlViews.forEach((section) => section.classList.toggle('active', section.dataset.view === view));
}));

function setFocusMode(active) {
  state.focusMode = active;
  document.querySelector('#app').classList.toggle('focus-mode', active);
  ui.focusButton.classList.toggle('is-active', active);
  ui.focusButton.setAttribute('aria-pressed', String(active));
  if (active) setControlsOpen(false);
}
ui.focusButton.addEventListener('click', () => setFocusMode(!state.focusMode));
const pressedKeys = new Set();

document.querySelectorAll('[data-module]').forEach((input) => input.addEventListener('change', () => {
  state[input.dataset.module] = input.checked;
  if (input.dataset.module === 'grain') document.querySelector('.grain').classList.toggle('disabled', !input.checked);
  if (input.dataset.module === 'physics') {
    ui.surfaceState.textContent = input.checked ? (state.running ? 'ACTIVE' : 'PAUSED') : 'FROZEN';
    ui.surfaceSubstate.textContent = input.checked ? 'WGSL compute field' : 'compute suspended';
  }
}));

function currentQuality() { return QUALITY_PROFILES[state.quality]; }
function rebuildGrid() {
  if (!device) return;
  const profile = currentQuality();
  if (gridSegments === profile.segments) return;
  const grid = createGrid(260, profile.segments);
  const nextVertexBuffer = device.createBuffer({ size: grid.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const nextIndexBuffer = device.createBuffer({ size: grid.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(nextVertexBuffer, 0, grid.vertices);
  device.queue.writeBuffer(nextIndexBuffer, 0, grid.indices);
  vertexBuffer?.destroy();
  indexBuffer?.destroy();
  vertexBuffer = nextVertexBuffer;
  indexBuffer = nextIndexBuffer;
  indexCount = grid.indices.length;
  gridSegments = profile.segments;
}

function setQuality(name) {
  state.quality = name;
  state.adaptiveScale = 1;
  document.querySelectorAll('.quality-option').forEach((button) => button.classList.toggle('active', button.dataset.quality === name));
  rebuildGrid();
  resize();
  syncUI();
}
ui.qualityOptions.forEach((button) => button.addEventListener('click', () => setQuality(button.dataset.quality)));
ui.renderScale.addEventListener('input', () => {
  state.renderScale = Number(ui.renderScale.value);
  resize();
  syncUI();
});

function updateCameraSettings() {
  camera.fov = state.cameraFov;
  camera.updateProjectionMatrix();
}
ui.cameraFov.addEventListener('input', () => { state.cameraFov = Number(ui.cameraFov.value); updateCameraSettings(); syncUI(); });
ui.cameraHeight.addEventListener('input', () => { state.cameraHeight = Number(ui.cameraHeight.value); syncUI(); });
ui.cameraSpeed.addEventListener('input', () => { state.moveSpeed = Number(ui.cameraSpeed.value); syncUI(); });
ui.cameraPresets.forEach((button) => button.addEventListener('click', () => {
  state.cameraHeight = Number(button.dataset.cameraHeight);
  state.pitch = Number(button.dataset.cameraPitch || state.pitch);
  ui.cameraPresets.forEach((item) => item.classList.toggle('active', item === button));
  syncUI();
}));

ui.windSpeed.addEventListener('input', () => {
  state.windSpeed = Number(ui.windSpeed.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
ui.swell.addEventListener('input', () => {
  state.swell = Number(ui.swell.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
ui.choppiness.addEventListener('input', () => {
  state.choppiness = Number(ui.choppiness.value);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  syncUI();
});
document.querySelectorAll('.preset').forEach((button) => button.addEventListener('click', () => setPreset(button.dataset.preset)));
ui.pauseButton.addEventListener('click', () => setPaused(state.running));
document.querySelector('#reset-view').addEventListener('click', resetView);
window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
  if (event.key.toLowerCase() === 'r') resetView();
  if (event.key.toLowerCase() === 'f') setFocusMode(!state.focusMode);
  if (event.key.toLowerCase() === 'c') setControlsOpen(!ui.controlPanel.classList.contains('is-open'));
  pressedKeys.add(event.code);
  if (event.code === 'Space') {
    event.preventDefault();
    setPaused(state.running);
  }
  if (event.code.startsWith('Key') || event.code.startsWith('Arrow') || event.code === 'ShiftLeft' || event.code === 'ShiftRight' || event.code === 'PageUp' || event.code === 'PageDown') event.preventDefault();
});
window.addEventListener('keyup', (event) => pressedKeys.delete(event.code));
window.addEventListener('blur', () => pressedKeys.clear());

let compassDragging = false;
function updateCompassFromPointer(event) {
  const rect = ui.compass.getBoundingClientRect();
  const x = event.clientX - (rect.left + rect.width / 2);
  const y = event.clientY - (rect.top + rect.height / 2);
  if (Math.hypot(x, y) < 8) return;
  state.direction = Math.round((Math.atan2(x, -y) * 180 / Math.PI + 360) % 360);
  document.querySelectorAll('.preset').forEach((button) => button.classList.remove('active'));
  updateDirectionUI();
}
ui.compass.addEventListener('pointerdown', (event) => {
  compassDragging = true;
  ui.compass.setPointerCapture(event.pointerId);
  updateCompassFromPointer(event);
});
ui.compass.addEventListener('pointermove', (event) => { if (compassDragging) updateCompassFromPointer(event); });
ui.compass.addEventListener('pointerup', () => { compassDragging = false; });
ui.compass.addEventListener('pointercancel', () => { compassDragging = false; });

let pointerDown = false;
let pointerMoved = false;
let pointerMode = 'look';
let lastPointer = { x: 0, y: 0 };
canvas.addEventListener('contextmenu', (event) => event.preventDefault());
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 2) return;
  pointerDown = true;
  pointerMoved = false;
  pointerMode = event.button === 2 || event.shiftKey ? 'strafe' : 'look';
  lastPointer = { x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (!pointerDown) return;
  const dx = event.clientX - lastPointer.x;
  const dy = event.clientY - lastPointer.y;
  if (Math.abs(dx) + Math.abs(dy) > 2) pointerMoved = true;
  if (pointerMode === 'strafe') {
    const rightX = Math.cos(state.yaw);
    const rightZ = Math.sin(state.yaw);
    state.cameraX -= rightX * dx * 0.024;
    state.cameraZ -= rightZ * dx * 0.024;
    state.cameraHeight += dy * 0.024;
  } else {
    state.yaw -= dx * 0.003;
    state.pitch = MathUtils.clamp(state.pitch - dy * 0.003, -Math.PI * 0.5 + 0.02, Math.PI * 0.5 - 0.02);
  }
  lastPointer = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener('pointerup', (event) => {
  if (pointerDown && pointerMode === 'look' && event.button === 0 && !pointerMoved && state.physics) {
    pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    if (raycaster.ray.intersectPlane(waterPlane, impactPoint) && Math.abs(impactPoint.x) < 122 && Math.abs(impactPoint.z) < 122) {
      impulses[impulseIndex].set(impactPoint.x, impactPoint.z, state.simulationTime, 1.0);
      impulseIndex = (impulseIndex + 1) % impulses.length;
    }
  }
  pointerDown = false;
  pointerMoved = false;
});
canvas.addEventListener('pointercancel', () => { pointerDown = false; pointerMoved = false; });
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const forward = getForwardDirection();
  const distance = -event.deltaY * 0.035;
  state.cameraX += forward.x * distance;
  state.cameraHeight += forward.y * distance;
  state.cameraZ += forward.z * distance;
  syncUI();
}, { passive: false });

function getForwardDirection() {
  const cosine = Math.cos(state.pitch);
  return new Vector3(Math.sin(state.yaw) * cosine, -Math.sin(state.pitch), -Math.cos(state.yaw) * cosine);
}

function updateFreeFlight(delta) {
  if (pressedKeys.size === 0) return;
  const forward = getForwardDirection();
  const right = new Vector3(Math.cos(state.yaw), 0, Math.sin(state.yaw));
  const speed = state.moveSpeed * (pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight') ? 3 : 1) * delta;
  let moved = false;
  if (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp')) { state.cameraX += forward.x * speed; state.cameraHeight += forward.y * speed; state.cameraZ += forward.z * speed; moved = true; }
  if (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown')) { state.cameraX -= forward.x * speed; state.cameraHeight -= forward.y * speed; state.cameraZ -= forward.z * speed; moved = true; }
  if (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft')) { state.cameraX -= right.x * speed; state.cameraZ -= right.z * speed; moved = true; }
  if (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight')) { state.cameraX += right.x * speed; state.cameraZ += right.z * speed; moved = true; }
  if (pressedKeys.has('KeyQ') || pressedKeys.has('PageDown')) { state.cameraHeight -= speed; moved = true; }
  if (pressedKeys.has('KeyE') || pressedKeys.has('PageUp')) { state.cameraHeight += speed; moved = true; }
  if (moved) syncUI();
}

function applyCamera() {
  camera.fov = state.cameraFov;
  camera.updateProjectionMatrix();
  camera.position.set(state.cameraX, state.cameraHeight, state.cameraZ);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(state.pitch, state.yaw, 0);
  camera.updateMatrixWorld();
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

function islandHeight(radius) {
  if (radius < 14) return 0.22 + 3.15 * Math.pow(Math.max(0, 1 - radius / 16), 0.62);
  if (radius < 18) return 0.22 * (1 - (radius - 14) / 4);
  return -0.95 * Math.min(1, (radius - 18) / 7);
}

function islandColor(radius) {
  if (radius < 10.5) return [0.16, 0.34, 0.14];
  if (radius < 13.5) return [0.3, 0.43, 0.18];
  if (radius < 18) return [0.68, 0.58, 0.34];
  return [0.82, 0.76, 0.48];
}

function pushLandVertex(target, position, normal, color) {
  target.push(position[0], position[1], position[2], normal[0], normal[1], normal[2], color[0], color[1], color[2]);
}

function pushLandTriangle(target, a, b, c, normal, color) {
  pushLandVertex(target, a, normal, color);
  pushLandVertex(target, b, normal, color);
  pushLandVertex(target, c, normal, color);
}

function createIslandGeometry() {
  const vertices = [];
  const segments = 64;
  const rings = [1.5, 4.5, 8.5, 12, 15, 18, 21.5, 25];
  const center = [ISLAND.x, islandHeight(0), ISLAND.z];
  for (let i = 0; i < segments; i += 1) {
    const a0 = i / segments * Math.PI * 2;
    const a1 = (i + 1) / segments * Math.PI * 2;
    const p0 = [ISLAND.x + Math.cos(a0) * rings[0], islandHeight(rings[0]), ISLAND.z + Math.sin(a0) * rings[0]];
    const p1 = [ISLAND.x + Math.cos(a1) * rings[0], islandHeight(rings[0]), ISLAND.z + Math.sin(a1) * rings[0]];
    pushLandTriangle(vertices, center, p0, p1, [0, 1, 0], islandColor(0));
  }
  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    const inner = rings[ring];
    const outer = rings[ring + 1];
    for (let i = 0; i < segments; i += 1) {
      const a0 = i / segments * Math.PI * 2;
      const a1 = (i + 1) / segments * Math.PI * 2;
      const p00 = [ISLAND.x + Math.cos(a0) * inner, islandHeight(inner), ISLAND.z + Math.sin(a0) * inner];
      const p01 = [ISLAND.x + Math.cos(a1) * inner, islandHeight(inner), ISLAND.z + Math.sin(a1) * inner];
      const p10 = [ISLAND.x + Math.cos(a0) * outer, islandHeight(outer), ISLAND.z + Math.sin(a0) * outer];
      const p11 = [ISLAND.x + Math.cos(a1) * outer, islandHeight(outer), ISLAND.z + Math.sin(a1) * outer];
      const slope = (islandHeight(Math.min(25, outer + 0.1)) - islandHeight(Math.max(0, outer - 0.1))) / 0.2;
      const normal0 = new Vector3(-slope * Math.cos(a0), 1, -slope * Math.sin(a0)).normalize().toArray();
      const normal1 = new Vector3(-slope * Math.cos(a1), 1, -slope * Math.sin(a1)).normalize().toArray();
      const color = islandColor((inner + outer) * 0.5);
      pushLandTriangle(vertices, p00, p10, p01, normal0, color);
      pushLandTriangle(vertices, p01, p10, p11, normal1, color);
    }
  }

  // A broad, low-poly seabed gives the underwater view a real depth cue.
  const floorSegments = 18;
  const floorSize = 260;
  const floorY = -12;
  for (let z = 0; z < floorSegments; z += 1) {
    for (let x = 0; x < floorSegments; x += 1) {
      const x0 = -floorSize * 0.5 + x / floorSegments * floorSize;
      const x1 = -floorSize * 0.5 + (x + 1) / floorSegments * floorSize;
      const z0 = -floorSize * 0.5 + z / floorSegments * floorSize;
      const z1 = -floorSize * 0.5 + (z + 1) / floorSegments * floorSize;
      const variation = 0.82 + 0.18 * Math.sin(x * 1.71 + z * 0.83);
      const floorColor = [0.018 * variation, 0.095 * variation, 0.11 * variation];
      pushLandTriangle(vertices, [x0, floorY, z0], [x1, floorY, z0], [x0, floorY, z1], [0, 1, 0], floorColor);
      pushLandTriangle(vertices, [x0, floorY, z1], [x1, floorY, z0], [x1, floorY, z1], [0, 1, 0], floorColor);
    }
  }

  function addCylinder(x, z, baseY, height, radius, color) {
    const sides = 8;
    for (let i = 0; i < sides; i += 1) {
      const a0 = i / sides * Math.PI * 2;
      const a1 = (i + 1) / sides * Math.PI * 2;
      const p00 = [x + Math.cos(a0) * radius, baseY, z + Math.sin(a0) * radius];
      const p01 = [x + Math.cos(a1) * radius, baseY, z + Math.sin(a1) * radius];
      const p10 = [x + Math.cos(a0) * radius * 0.72, baseY + height, z + Math.sin(a0) * radius * 0.72];
      const p11 = [x + Math.cos(a1) * radius * 0.72, baseY + height, z + Math.sin(a1) * radius * 0.72];
      const normal0 = [Math.cos(a0), 0.15, Math.sin(a0)];
      const normal1 = [Math.cos(a1), 0.15, Math.sin(a1)];
      pushLandTriangle(vertices, p00, p10, p01, normal0, color);
      pushLandTriangle(vertices, p01, p10, p11, normal1, color);
    }
    return [x, baseY + height, z];
  }

  function addPalm(x, z, height, spread) {
    const radius = Math.hypot(x - ISLAND.x, z - ISLAND.z);
    const top = addCylinder(x, z, islandHeight(radius) + 0.06, height, 0.22, [0.25, 0.17, 0.08]);
    const leafColor = [0.08, 0.3, 0.13];
    for (let i = 0; i < 7; i += 1) {
      const angle = i / 7 * Math.PI * 2 + 0.28;
      const direction = new Vector3(Math.cos(angle), 0.18 + (i % 2) * 0.05, Math.sin(angle)).normalize();
      const tip = [top[0] + direction.x * spread, top[1] + direction.y * spread * 0.45, top[2] + direction.z * spread];
      const side = new Vector3(-direction.z, 0, direction.x).normalize();
      const left = [top[0] + side.x * 0.18, top[1], top[2] + side.z * 0.18];
      const right = [top[0] - side.x * 0.18, top[1], top[2] - side.z * 0.18];
      const normal = new Vector3(0, 1, 0.25).normalize().toArray();
      pushLandTriangle(vertices, left, tip, right, normal, leafColor);
      pushLandTriangle(vertices, right, tip, left, normal, leafColor);
    }
  }

  addPalm(-4.5, ISLAND.z - 1, 6.1, 3.2);
  addPalm(4.5, ISLAND.z + 1, 5.4, 2.8);
  addPalm(1.5, ISLAND.z - 6, 4.1, 2.3);
  return new Float32Array(vertices);
}

function createGrid(size = 260, segments = window.innerWidth < 700 ? 190 : 340) {
  const vertices = new Float32Array((segments + 1) * (segments + 1) * 2);
  let vertexOffset = 0;
  for (let z = 0; z <= segments; z += 1) {
    for (let x = 0; x <= segments; x += 1) {
      vertices[vertexOffset++] = (x / segments - 0.5) * size;
      vertices[vertexOffset++] = (z / segments - 0.5) * size;
    }
  }
  const indices = new Uint32Array(segments * segments * 6);
  let indexOffset = 0;
  const row = segments + 1;
  for (let z = 0; z < segments; z += 1) {
    for (let x = 0; x < segments; x += 1) {
      const topLeft = z * row + x;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + row;
      const bottomRight = bottomLeft + 1;
      indices[indexOffset++] = topLeft;
      indices[indexOffset++] = bottomLeft;
      indices[indexOffset++] = topRight;
      indices[indexOffset++] = topRight;
      indices[indexOffset++] = bottomLeft;
      indices[indexOffset++] = bottomRight;
    }
  }
  return { vertices, indices };
}

function writeOceanUniforms() {
  const data = new Float32Array(60);
  data.set(viewProjection.elements, 0);
  data.set([camera.position.x, camera.position.y, camera.position.z, 1], 16);
  data.set([sunDirection.x, sunDirection.y, sunDirection.z, 1], 20);
  data.set([state.simulationTime, state.windSpeed, MathUtils.degToRad(state.direction), state.swell], 24);
  data.set([state.choppiness, state.foamAmount, state.mood, 0], 28);
  data.set([state.physics, state.displacement, state.chop, state.micro].map((value) => value ? 1 : 0), 32);
  data.set([state.reflections, state.foam, state.subsurface, state.sky].map((value) => value ? 1 : 0), 36);
  data.set([ISLAND.x, ISLAND.z, ISLAND.radius, ISLAND.waterline], 40);
  for (let i = 0; i < impulses.length; i += 1) data.set(impulses[i].toArray(), 44 + i * 4);
  device.queue.writeBuffer(oceanUniformBuffer, 0, data);

  const skyData = new Float32Array(28);
  const cameraElements = camera.matrixWorld.elements;
  skyData.set([camera.position.x, camera.position.y, camera.position.z, 1], 0);
  skyData.set([cameraElements[0], cameraElements[1], cameraElements[2], 0], 4);
  skyData.set([cameraElements[4], cameraElements[5], cameraElements[6], 0], 8);
  skyData.set([-cameraElements[8], -cameraElements[9], -cameraElements[10], 0], 12);
  skyData.set([sunDirection.x, sunDirection.y, sunDirection.z, 1], 16);
  skyData.set([state.simulationTime, state.mood, Math.tan(MathUtils.degToRad(camera.fov * 0.5)), camera.aspect], 20);
  skyData.set([state.sky ? 1 : 0, camera.position.y < 0 ? 1 : 0, 0, 0], 24);
  device.queue.writeBuffer(skyUniformBuffer, 0, skyData);

  const landData = new Float32Array(28);
  landData.set(viewProjection.elements, 0);
  landData.set([camera.position.x, camera.position.y, camera.position.z, 1], 16);
  landData.set([sunDirection.x, sunDirection.y, sunDirection.z, 1], 20);
  landData.set([state.simulationTime, camera.position.y < 0 ? 1 : 0, 0, 0], 24);
  device.queue.writeBuffer(landUniformBuffer, 0, landData);
}

function resize() {
  if (!webgpu) return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  const profile = currentQuality();
  if (gridSegments !== profile.segments) rebuildGrid();
  const targetScale = state.renderScale * state.adaptiveScale;
  const pixelRatio = Math.min(2.0, profile.pixelRatio * targetScale, window.devicePixelRatio * targetScale);
  const pixelWidth = Math.max(1, Math.floor(width * pixelRatio));
  const pixelHeight = Math.max(1, Math.floor(height * pixelRatio));
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  context.configure({ device, format: canvasFormat, alphaMode: 'opaque' });
  if (depthTexture) depthTexture.destroy();
  depthTexture = device.createTexture({ size: [pixelWidth, pixelHeight, 1], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

async function initWebGPU() {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
  // Chrome currently ignores powerPreference on Windows; request the adapter
  // without the noisy-but-harmless option instead.
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No compatible WebGPU adapter was found.');
  device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (event) => {
    console.error('WebGPU validation error:', event.error);
  });
  device.lost.then((info) => {
    if (info.reason !== 'destroyed') {
      showWebGPUError(new Error(`WebGPU device lost: ${info.message || info.reason}`));
    }
  });
  context = canvas.getContext('webgpu');
  canvasFormat = navigator.gpu.getPreferredCanvasFormat();

  const profile = currentQuality();
  const grid = createGrid(260, profile.segments);
  gridSegments = profile.segments;
  vertexBuffer = device.createBuffer({ size: grid.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  indexBuffer = device.createBuffer({ size: grid.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vertexBuffer, 0, grid.vertices);
  device.queue.writeBuffer(indexBuffer, 0, grid.indices);
  indexCount = grid.indices.length;

  const islandVertices = createIslandGeometry();
  landVertexBuffer = device.createBuffer({ size: islandVertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(landVertexBuffer, 0, islandVertices);
  landVertexCount = islandVertices.length / 9;

  oceanUniformBuffer = device.createBuffer({ size: 60 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  landUniformBuffer = device.createBuffer({ size: 28 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  skyUniformBuffer = device.createBuffer({ size: 28 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  fieldTexture = device.createTexture({
    size: [FIELD_SIZE, FIELD_SIZE, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
  fieldSampler = device.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });

  const oceanModule = device.createShaderModule({ code: oceanShader });
  const landModule = device.createShaderModule({ code: landShader });
  const skyModule = device.createShaderModule({ code: skyShader });
  oceanPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: oceanModule,
      entryPoint: 'vertexMain',
      buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }],
    },
    fragment: { module: oceanModule, entryPoint: 'fragmentMain', targets: [{ format: canvasFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });
  computePipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: oceanModule, entryPoint: 'computeField' },
  });
  landPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: landModule,
      entryPoint: 'landVertex',
      buffers: [{
        arrayStride: 36,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x3' },
        ],
      }],
    },
    fragment: { module: landModule, entryPoint: 'landFragment', targets: [{ format: canvasFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });
  skyPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: skyModule, entryPoint: 'skyVertex' },
    fragment: { module: skyModule, entryPoint: 'skyFragment', targets: [{ format: canvasFormat }] },
    primitive: { topology: 'triangle-list' },
    // The sky and ocean share one render pass, so both pipelines must declare
    // the same depth attachment state. Sky never writes depth.
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
  });
  oceanBindGroup = device.createBindGroup({
    layout: oceanPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: oceanUniformBuffer } },
      { binding: 1, resource: fieldTexture.createView() },
      { binding: 2, resource: fieldSampler },
    ],
  });
  computeBindGroup = device.createBindGroup({
    layout: computePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: oceanUniformBuffer } },
      { binding: 3, resource: fieldTexture.createView() },
    ],
  });
  landBindGroup = device.createBindGroup({ layout: landPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: landUniformBuffer } }] });
  skyBindGroup = device.createBindGroup({ layout: skyPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: skyUniformBuffer } }] });
  webgpu = true;
  resize();
  window.addEventListener('resize', resize);
  ui.surfaceSubstate.textContent = 'WGSL compute field';
}

function showWebGPUError(error) {
  console.error(error);
  const message = document.createElement('div');
  message.className = 'gpu-error';
  message.innerHTML = '<strong>WebGPU required</strong><span>Enable WebGPU in a current Chromium, Edge or Safari browser to run this ocean field.</span>';
  document.querySelector('#app').appendChild(message);
  ui.surfaceState.textContent = 'NO GPU';
  ui.surfaceSubstate.textContent = 'WebGPU unavailable';
}

function render() {
  const encoder = device.createCommandEncoder();
  if (state.physics || !fieldInitialized) {
    const computePass = encoder.beginComputePass();
    computePass.setPipeline(computePipeline);
    computePass.setBindGroup(0, computeBindGroup);
    computePass.dispatchWorkgroups(Math.ceil(FIELD_SIZE / 8), Math.ceil(FIELD_SIZE / 8));
    computePass.end();
    fieldInitialized = true;
  }

  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0.004, g: 0.012, b: 0.018, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    depthStencilAttachment: { view: depthTexture.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  });
  pass.setPipeline(skyPipeline);
  pass.setBindGroup(0, skyBindGroup);
  pass.draw(3);
  pass.setPipeline(landPipeline);
  pass.setBindGroup(0, landBindGroup);
  pass.setVertexBuffer(0, landVertexBuffer);
  pass.draw(landVertexCount);
  pass.setPipeline(oceanPipeline);
  pass.setBindGroup(0, oceanBindGroup);
  pass.setVertexBuffer(0, vertexBuffer);
  pass.setIndexBuffer(indexBuffer, 'uint32');
  pass.drawIndexed(indexCount);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

syncUI();
setPaused(false);
let lastFrame = performance.now();
let frameAccumulator = 0;
let frameCount = 0;
const startedAt = performance.now();

function animate(now) {
  requestAnimationFrame(animate);
  if (!webgpu) return;
  const delta = Math.min((now - lastFrame) / 1000, 0.08);
  lastFrame = now;
  if (state.running && state.physics) state.simulationTime += delta;
  updateFreeFlight(delta);
  applyCamera();
  writeOceanUniforms();
  render();

  frameAccumulator += delta;
  frameCount += 1;
  if (frameAccumulator > 0.5) {
    const fps = Math.round(frameCount / frameAccumulator);
    ui.fpsValue.textContent = String(Math.min(99, fps));
    if (state.quality === 'auto') {
      if (fps < 48 && state.adaptiveScale > 0.78) {
        state.adaptiveScale = Math.max(0.78, state.adaptiveScale - 0.05);
        resize();
      } else if (fps > 58 && state.adaptiveScale < 1) {
        state.adaptiveScale = Math.min(1, state.adaptiveScale + 0.025);
        resize();
      }
    }
    frameAccumulator = 0;
    frameCount = 0;
  }
  const elapsed = Math.floor((now - startedAt) / 1000);
  const hours = String(Math.floor(elapsed / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0');
  const seconds = String(elapsed % 60).padStart(2, '0');
  ui.clock.textContent = `${hours}:${minutes}:${seconds}`;
}

initWebGPU().then(() => requestAnimationFrame(animate)).catch(showWebGPUError);
