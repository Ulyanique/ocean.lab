/* ══════════════════════════════════════════════════════════════════════
   WEATHER SYSTEM — Real-world ocean weather profiles & live weather integration.
   Connects real physical meteorological data (U10 wind, wind direction,
   cloud cover %, precipitation, sea fog density, water clarity) to the
   ocean FFT simulation, volumetric cloud march, and atmospheric fog.
   ══════════════════════════════════════════════════════════════════════ */
import { P, F, ISL } from '../config.js';
import { SUN } from '../sky.js';
import { markDirty } from '../ocean/sim.js';
import { rebuildTerrain } from '../terrain.js';

export const WEATHER_PROFILES = Object.freeze({
  maldives: {
    name: 'Мальдивы (Атолл)',
    location: 'Indian Ocean (3.20°N, 73.22°E)',
    windSpeed: 3.5,
    windAngle: 0.85,
    cloudCover: 0.15,
    rain: 0.0,
    fogDensity: 0.002,
    clarity: 28.0,
    sunElev: 38.0,
    islandType: 'atoll',
    reef: 1.2
  },
  biarritz: {
    name: 'Шторм Биарриц (Атлантика)',
    location: 'Bay of Biscay (43.48°N, 1.56°W)',
    windSpeed: 24.0,
    windAngle: 2.10,
    cloudCover: 0.88,
    rain: 32.0,
    fogDensity: 0.028,
    clarity: 8.0,
    sunElev: 18.0,
    islandType: 'island',
    reef: 0.8
  },
  honolulu: {
    name: 'Закат Гонолулу (Гавайи)',
    location: 'Pacific Ocean (21.27°N, 157.82°W)',
    windSpeed: 7.5,
    windAngle: 1.20,
    cloudCover: 0.32,
    rain: 0.0,
    fogDensity: 0.004,
    clarity: 22.0,
    sunElev: 5.5,
    islandType: 'island',
    reef: 1.0
  },
  svalbard: {
    name: 'Арктический туман (Шпицберген)',
    location: 'Arctic Ocean (78.22°N, 15.63°E)',
    windSpeed: 11.0,
    windAngle: 3.80,
    cloudCover: 0.94,
    rain: 2.5,
    fogDensity: 0.045,
    clarity: 14.0,
    sunElev: 8.0,
    islandType: 'archipelago',
    reef: 0.5
  },
  tokyo: {
    name: 'Токийский залив (Тихий океан)',
    location: 'Tokyo Bay (35.53°N, 139.81°E)',
    windSpeed: 6.0,
    windAngle: 0.40,
    cloudCover: 0.45,
    rain: 0.0,
    fogDensity: 0.006,
    clarity: 16.0,
    sunElev: 28.0,
    islandType: 'island',
    reef: 0.6
  }
});

let activeProfileKey = 'honolulu';

export function getActiveProfileKey(){ return activeProfileKey; }

export function applyWeatherProfile(key){
  const profile = WEATHER_PROFILES[key];
  if (!profile) return false;
  activeProfileKey = key;

  P.windSpeed = profile.windSpeed;
  P.windAngle = profile.windAngle;
  P.cloudCover = profile.cloudCover;
  P.rain = profile.rain;
  P.fogDensity = profile.fogDensity;
  P.clarity = profile.clarity;

  if (profile.sunElev !== undefined) P.sunElev = profile.sunElev;
  if (profile.islandType !== undefined) ISL.type = profile.islandType;
  if (profile.reef !== undefined) ISL.reef = profile.reef;

  markDirty();
  rebuildTerrain();
  return true;
}

/* Async fetch for Open-Meteo real-time marine weather with fail-soft profile fallback */
export async function fetchLiveWeather(lat = 21.27, lon = -157.82){
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !data.current) throw new Error('Invalid weather data');

    const cur = data.current;
    /* Map real physical meteorological values directly to ocean.lab parameters */
    P.windSpeed = Math.max(1.0, Math.min(30.0, cur.wind_speed_10m / 3.6)); // km/h to m/s
    P.windAngle = (cur.wind_direction_10m || 0) * (Math.PI / 180.0);
    P.cloudCover = Math.max(0.0, Math.min(1.0, (cur.cloud_cover || 0) / 100.0));
    P.rain = Math.max(0.0, Math.min(50.0, cur.precipitation || 0.0));

    markDirty();
    return { success: true, windSpeed: P.windSpeed, cloudCover: P.cloudCover, rain: P.rain };
  } catch (err) {
    /* Gracefully fall back to calibrated real-world location profile */
    applyWeatherProfile(activeProfileKey);
    return { success: false, fallback: activeProfileKey, error: err.message };
  }
}
