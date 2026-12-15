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

let ctx = null, master = null, ready = false, lastOn = false;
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
    L.buf = buf;
    ready = true;
    /* background tab: suspend the graph so a hidden page makes no sound
       and burns no CPU; updateAudio() resumes it on the next audible frame */
    document.addEventListener('visibilitychange', () => {
      if (document.hidden){
        if (ctx && ctx.state === 'running') ctx.suspend();
      } else if (ctx && ctx.state === 'suspended' && lastOn){
        ctx.resume();
      }
    });
  } catch (e) { /* no audio available — stay silent */ }
}

/* smooth-set an AudioParam without zipper noise */
function set(p, v, t){ p.setTargetAtTime(v, ctx.currentTime, t || 0.25); }

let surfPhase = 0;

/* called every frame with live state */
export function updateAudio(dt, s){
  /* s = { on, volume, wind, rain, island, under, night, camH, boatDist } */
  if (!ready){ return; }
  lastOn = !!s.on;
  if (ctx.state === 'suspended' && s.on && !document.hidden) ctx.resume();
  set(master.gain, s.on ? s.volume * 0.9 : 0, 0.4);
  if (!s.on) return;

  const w = Math.min(s.wind / 24, 1);

  if (s.under){
    /* underwater: muffle everything — sea rumble only, darker and louder */
    set(L.wind.gain.gain, 0.02);
    set(L.surf.gain.gain, 0.0);
    set(L.rain.gain.gain, 0.0);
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

  /* rain: the sound of rain on water is the sum of individual impact
     "pings" — Nystuen (1986, JASA 79:972) showed the underwater noise
     level tracks the NUMBER of drops (dominated by 0.8–1.2 mm drops, each
     ringing a bubble at 13–16 kHz), so the level follows the drop FLUX,
     not the rain rate.  4 780 drops m⁻² s⁻¹ (50 mm/h) is a wall of hiss;
     284 (1 mm/h) a patter.  Snow is silent (Nystuen: snowfall noise is
     30 dB below rain). */
  const flux = s.rainFlux ?? (s.rain * 100);
  set(L.rain.gain.gain, Math.min(flux / 5000, 1) * 0.24 * (1 - (s.snow || 0)));

  /* thunder cues queued by app/weather.js (arrival delayed by d/343 s) */
  if (s.thunder && s.thunder.length) for (const t of s.thunder) triggerThunder(t.loud);
}

/* One thunder clap.  A close strike is a broadband crack followed by a
   rumble; with distance the high frequencies are absorbed first (ISO
   9613-1: ~1 dB/100 m at 4 kHz vs 0.1 at 500 Hz) and the 1–2 s of
   channel-length delay spread smears the crack into a 3–6 s roll.
   `loud` (0..1, 1 = 1 km) sets the low-pass corner and the envelope. */
export function triggerThunder(loud = 0.5){
  if (!ready || !L.buf) return;
  const src = ctx.createBufferSource();
  src.buffer = L.buf; src.playbackRate.value = 0.35 + 0.15 * Math.random();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 120 + 900 * loud * loud; lp.Q.value = 0.7;
  const g = ctx.createGain();
  const t0 = ctx.currentTime, dur = 2.5 + 3.5 * (1 - loud);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(0.5 * loud + 0.08, t0 + 0.05 + 0.3 * (1 - loud));
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(lp); lp.connect(g); g.connect(master);
  src.start(t0); src.stop(t0 + dur + 0.1);
}
