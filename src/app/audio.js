/* ══════════════════════════════════════════════════════════════════════
   PROCEDURAL AUDIO — no samples, pure WebAudio synthesis.
   Layers, all driven by the live simulation state each frame:
     wind    — filtered noise, cutoff/gain follow windSpeed
     sea     — deep noise rumble + slow amplitude wander (swell breathing)
     surf    — noise bursts gated by a breathing envelope (island only)
     rain    — bright dense noise, level follows the rain knob
     under   — everything lowpassed hard + bubbly resonance underwater
   One shared noise buffer, one context, lazily created on first user
   gesture (browser autoplay policy). F.audio master-gates everything.
   ══════════════════════════════════════════════════════════════════════ */

import { SKY_U } from '../sky.js';

let ctx = null, master = null, ready = false;
const L = {};                    // layers: {src, filt, gain}

function noiseBuffer(c, seconds){
  const n = c.sampleRate * seconds;
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  /* pink-ish: integrate white noise lightly for a natural sea slope */
  let b = 0;
  for (let i = 0; i < n; i++){
    b = b * 0.98 + (Math.random() * 2 - 1) * 0.09;
    d[i] = b * 3.2 + (Math.random() * 2 - 1) * 0.16;
  }
  return buf;
}

function layer(buf, type, freq, q){
  const src = ctx.createBufferSource();
  src.buffer = buf; src.loop = true;
  src.playbackRate.value = 0.85 + Math.random() * 0.3;   // decorrelate layers
  const filt = ctx.createBiquadFilter();
  filt.type = type; filt.frequency.value = freq; filt.Q.value = q || 0.8;
  const gain = ctx.createGain(); gain.gain.value = 0;
  src.connect(filt); filt.connect(gain); gain.connect(master);
  src.start();
  return { src, filt, gain };
}

/* Synthesizes a realistic procedural thunder crack and rolling sub-bass echo */
export function triggerThunder(){
<<<<<<< HEAD
  if (!ready || !ctx) return;
  const now = ctx.currentTime;
  /* Visual lightning flash in sky & clouds */
  SKY_U.uLightningFlash.value = 1.0;
=======
  /* Visual lightning flash in sky & clouds (always active, independent of audio context) */
  SKY_U.uLightningFlash.value = 1.0;
  if (!ready || !ctx) return;
  const now = ctx.currentTime;
>>>>>>> 0348be0 (test(harness): add automated test coverage for fauna, thunder lightning & Langmuir foam)

  /* Stage 1: Sharp high-frequency lightning crack transient */
  const crackSrc = ctx.createBufferSource();
  crackSrc.buffer = noiseBuffer(ctx, 0.4);
  const crackFilt = ctx.createBiquadFilter();
  crackFilt.type = 'bandpass'; crackFilt.frequency.value = 1800; crackFilt.Q.value = 1.5;
  const crackGain = ctx.createGain();
  crackGain.gain.setValueAtTime(0.01, now);
  crackGain.gain.exponentialRampToValueAtTime(0.45, now + 0.04);
  crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
  crackSrc.connect(crackFilt); crackFilt.connect(crackGain); crackGain.connect(master);
  crackSrc.start(now);

  /* Stage 2: Deep rolling sub-bass thunder rumble with reverberation */
  const rumbleSrc = ctx.createBufferSource();
  rumbleSrc.buffer = noiseBuffer(ctx, 4.5);
  const rumbleFilt = ctx.createBiquadFilter();
  rumbleFilt.type = 'lowpass'; rumbleFilt.frequency.value = 65; rumbleFilt.Q.value = 3.0;
  const rumbleGain = ctx.createGain();
  const rumbleDelay = now + 0.15;
  rumbleGain.gain.setValueAtTime(0.001, rumbleDelay);
  rumbleGain.gain.linearRampToValueAtTime(0.55, rumbleDelay + 0.25);
  rumbleGain.gain.exponentialRampToValueAtTime(0.18, rumbleDelay + 1.2);
  rumbleGain.gain.exponentialRampToValueAtTime(0.001, rumbleDelay + 3.8);
  rumbleSrc.connect(rumbleFilt); rumbleFilt.connect(rumbleGain); rumbleGain.connect(master);
  rumbleSrc.start(rumbleDelay);
}

export function initAudio(){
  if (ready) return;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    const buf = noiseBuffer(ctx, 4);
    L.wind = layer(buf, 'bandpass', 480, 0.55);
    L.sea  = layer(buf, 'lowpass', 220, 0.6);
    L.surf = layer(buf, 'bandpass', 950, 0.7);
    L.rain = layer(buf, 'highpass', 2400, 0.5);
    L.rainPatter = layer(buf, 'bandpass', 1100, 1.2);
    ready = true;
  } catch (e) { /* no audio available — stay silent */ }
}

/* smooth-set an AudioParam without zipper noise */
function set(p, v, t){ p.setTargetAtTime(v, ctx.currentTime, t || 0.25); }

let surfPhase = 0;
let thunderTimer = 0;

/* called every frame with live state */
export function updateAudio(dt, s){
  /* Decay lightning flash if active */
  if (SKY_U.uLightningFlash.value > 0.001){
    SKY_U.uLightningFlash.value *= Math.exp(-dt * 8.0);
  }

  /* s = { on, volume, wind, rain, island, under, night, camH, boatDist } */
  if (!ready){ return; }
  if (ctx.state === 'suspended' && s.on) ctx.resume();
  set(master.gain, s.on ? s.volume * 0.9 : 0, 0.4);
  if (!s.on) return;

  const w = Math.min(s.wind / 24, 1);

  if (s.under){
    /* underwater: muffle everything — sea rumble only, darker and louder */
    set(L.wind.gain.gain, 0.02);
    set(L.surf.gain.gain, 0.0);
    set(L.rain.gain.gain, 0.0);
    if (L.rainPatter) set(L.rainPatter.gain.gain, 0.0);
    set(L.sea.gain.gain, 0.34);
    set(L.sea.filt.frequency, 140);
    return;
  }
  set(L.sea.filt.frequency, 220);

  /* wind: level ~ w^1.7, brighter cutoff as it strengthens; quieter high up */
  const hFade = 1 / (1 + Math.max(s.camH - 20, 0) * 0.02);
  set(L.wind.gain.gain, Math.pow(w, 1.7) * 0.34 * hFade);
  set(L.wind.filt.frequency, 300 + w * 900);

  /* sea body: swell breathing via slow phase wander */
  surfPhase += dt * (0.55 + w * 0.5);
  const breathe = 0.75 + 0.25 * Math.sin(surfPhase) * Math.sin(surfPhase * 0.37 + 1.3);
  set(L.sea.gain.gain, (0.10 + w * 0.20) * breathe, 0.5);

  /* surf: rhythmic breaker wash, only near the island shore */
  if (s.island){
    const shore = 1 / (1 + Math.max(s.shoreDist - 60, 0) * 0.012);
    const burst = Math.max(0, Math.sin(surfPhase * 0.9 - 1.1));
    set(L.surf.gain.gain, shore * (0.05 + burst * burst * 0.16) * (0.4 + w), 0.35);
  } else set(L.surf.gain.gain, 0);

  /* rain: multi-layer hiss + granular droplet patter */
  const rFrac = Math.min(s.rain / 80, 1);
  set(L.rain.gain.gain, rFrac * 0.22);
  if (L.rainPatter){
    set(L.rainPatter.gain.gain, rFrac * 0.16);
    set(L.rainPatter.filt.frequency, 900 + rFrac * 600);
  }

  /* Thunderstorm / Lightning triggering during heavy rain */
  if (s.rain > 18){
    thunderTimer += dt;
    if (thunderTimer > 10.0 + Math.random() * 12.0){
      thunderTimer = 0;
      triggerThunder();
    }
  }
}
