/* ══════════════════════════════════════════════════════════════════════
   UI — parameter panel
   ══════════════════════════════════════════════════════════════════════ */
import { P, PRESETS, N, IS_PHONE } from './config.js';
import { markDirty } from './ocean/sim.js';

const uiRoot = document.getElementById('ui');
const REFRESH = [];

function group(title, build, closed){
  const g = document.createElement('div'); g.className = 'grp' + (closed ? ' closed' : '');
  const b = document.createElement('b'); b.textContent = title;
  const body = document.createElement('div'); body.className = 'body';
  b.addEventListener('click', () => g.classList.toggle('closed'));
  g.appendChild(b); g.appendChild(body); uiRoot.appendChild(g); build(body);
}
function slider(par, key, label, min, max, stp, unit, dirty, dig){
  const w = document.createElement('div'); w.className = 'rowfull';
  const hd = document.createElement('div'); hd.className = 'hd';
  const l = document.createElement('span'); l.textContent = label;
  const v = document.createElement('span');
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = min; inp.max = max; inp.step = stp; inp.value = P[key];
  const fmt = () => { v.textContent = (+P[key]).toFixed(dig == null ? 2 : dig) + (unit || ''); };
  fmt();
  inp.addEventListener('input', () => { P[key] = parseFloat(inp.value); fmt(); if (dirty) markDirty(); });
  REFRESH.push(() => { inp.value = P[key]; fmt(); });
  hd.appendChild(l); hd.appendChild(v); w.appendChild(hd); w.appendChild(inp); par.appendChild(w);
}
function check(par, key, label, onchange){
  const w = document.createElement('label'); w.className = 'chk';
  const i = document.createElement('input'); i.type = 'checkbox'; i.checked = !!P[key];
  const s = document.createElement('span'); s.textContent = label;
  i.addEventListener('change', () => { P[key] = i.checked; if (onchange) onchange(); });
  REFRESH.push(() => { i.checked = !!P[key]; });
  w.appendChild(i); w.appendChild(s); par.appendChild(w);
}
function colorRow(par, key, label){
  const w = document.createElement('div'); w.className = 'row';
  const l = document.createElement('label'); l.textContent = label;
  const i = document.createElement('input'); i.type = 'color'; i.value = P[key];
  i.addEventListener('input', () => { P[key] = i.value; });
  REFRESH.push(() => { i.value = P[key]; });
  w.appendChild(l); w.appendChild(i); par.appendChild(w);
}

export function buildUI(onScaleChange){
  group('Spectrum', b => {
    slider(b, 'windSpeed', 'Wind speed', 0.5, 32, 0.1, ' m/s', true, 1);
    slider(b, 'windDir', 'Wind direction', 0, 360, 1, '°', true, 0);
    slider(b, 'fetch', 'Fetch', 5, 900, 1, ' km', true, 0);
    slider(b, 'depth', 'Sea depth', 3, 3000, 1, ' m', true, 0);
    slider(b, 'swell', 'Swell', 0, 1, 0.01, '', true);
    slider(b, 'spread', 'Directionality', 0, 1, 0.01, '', true);
    slider(b, 'shortWaves', 'Short-wave cutoff', 0, 0.05, 0.0005, '', true, 4);
    slider(b, 'amplitude', 'Amplitude', 0, 3, 0.01, '', true);
    slider(b, 'choppiness', 'Choppiness', 0, 2.5, 0.01, '', false);
    slider(b, 'timeScale', 'Time scale', 0, 3, 0.01, '×', false);
  });
  group('Secondary swell', b => {
    slider(b, 'swellHs', 'Height Hs', 0, 4, 0.05, ' m', true);
    slider(b, 'swellPeriod', 'Period', 4, 25, 0.1, ' s', true, 1);
    slider(b, 'swellDir', 'Direction', 0, 360, 1, '°', true, 0);
    slider(b, 'swellSpread', 'Spread', 0.03, 0.6, 0.01, '', true);
  }, true);
  group('Interaction', b => {
    slider(b, 'rain', 'Rain rate', 0, 200, 1, ' /s', false, 0);
    slider(b, 'splashStrength', 'Splash strength', 0.2, 4, 0.05, '', false);
    slider(b, 'rippleAmp', 'Ripple visibility', 0, 3, 0.05, '', false);
    const tip = document.createElement('div');
    tip.className = 'chk'; tip.style.cursor = 'default';
    tip.innerHTML = '<span style="color:var(--dim)">double-click the water → splash</span>';
    b.appendChild(tip);
  }, true);
  group('Foam', b => {
    slider(b, 'foamThreshold', 'Break threshold', -0.5, 1.5, 0.01, '', false);
    slider(b, 'foamStrength', 'Injection', 0, 4, 0.01, '', false);
    slider(b, 'foamDecay', 'Decay', 0.02, 2, 0.01, '', false);
    slider(b, 'foamAmount', 'Coverage', 0, 2, 0.01, '', false);
    slider(b, 'foamDrift', 'Wind drift', 0, 3, 0.05, '×', false);
    slider(b, 'shoreWidth', 'Shoreline width', 0.2, 12, 0.1, ' m', false, 1);
    check(b, 'showFoam', 'Enable foam');
  }, true);
  group('Sun & sky', b => {
    slider(b, 'sunElev', 'Sun elevation', -4, 89, 0.1, '°', false, 1);
    slider(b, 'sunAzim', 'Sun azimuth', 0, 360, 1, '°', false, 0);
    slider(b, 'turbidity', 'Turbidity', 1, 12, 0.05, '', false);
    slider(b, 'rayleigh', 'Rayleigh', 0, 4, 0.01, '', false);
    slider(b, 'mie', 'Mie', 0, 0.05, 0.0005, '', false, 4);
    slider(b, 'mieG', 'Mie G', 0, 0.99, 0.005, '', false, 3);
    slider(b, 'sunPower', 'Sun intensity', 0, 8, 0.05, '', false);
    slider(b, 'skyGain', 'Sky gain', 0.1, 3, 0.01, '', false);
  }, IS_PHONE);
  group('Water optics', b => {
    slider(b, 'clarity', 'Clarity', 0.2, 4, 0.01, '×', false);
    slider(b, 'absorbR', 'Absorption R', 0, 1.2, 0.005, '', false, 3);
    slider(b, 'absorbG', 'Absorption G', 0, 1.2, 0.005, '', false, 3);
    slider(b, 'absorbB', 'Absorption B', 0, 1.2, 0.005, '', false, 3);
    colorRow(b, 'scatter', 'Scatter colour');
    colorRow(b, 'sss', 'Subsurface colour');
    slider(b, 'sssStrength', 'Subsurface', 0, 5, 0.01, '', false);
    slider(b, 'refract', 'Refraction', 0, 2, 0.01, '', false);
  }, true);
  group('Render', b => {
    slider(b, 'exposure', 'Exposure', 0.05, 4, 0.01, '', false);
    slider(b, 'bloom', 'Bloom', 0, 1.5, 0.01, '', false);
    slider(b, 'godRays', 'God rays', 0, 2, 0.01, '', false);
    slider(b, 'glitter', 'Sun glitter', 0, 3, 0.01, '', false);
    check(b, 'ssr', 'Screen-space reflections');
    check(b, 'wire', 'Wireframe');
    const r = document.createElement('div'); r.className = 'row';
    const l = document.createElement('label'); l.textContent = 'Supersample';
    const s = document.createElement('select');
    [['1.0', '1.0×'], ['1.25', '1.25×'], ['1.5', '1.5×'], ['1.75', '1.75×'], ['2.0', '2.0×']].forEach(([v, t]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = t;
      if (Math.abs(parseFloat(v) - P.scale) < 0.01) o.selected = true; s.appendChild(o);
    });
    s.addEventListener('change', () => { P.scale = parseFloat(s.value); onScaleChange(); });
    r.appendChild(l); r.appendChild(s); b.appendChild(r);

    const r2 = document.createElement('div'); r2.className = 'row';
    const l2 = document.createElement('label'); l2.textContent = 'FFT size';
    const s2 = document.createElement('select');
    [128, 256, 512, 1024].forEach(v => {
      const o = document.createElement('option'); o.value = v; o.textContent = v + '²';
      if (v === N) o.selected = true; s2.appendChild(o);
    });
    s2.addEventListener('change', () => { location.search = '?n=' + s2.value; });
    r2.appendChild(l2); r2.appendChild(s2); b.appendChild(r2);
  }, IS_PHONE);

  group('Presets', b => {
    Object.keys(PRESETS).forEach(name => {
      const btn = document.createElement('div');
      btn.className = 'chk'; btn.style.cursor = 'pointer';
      btn.innerHTML = '<span style="color:var(--acc)">▸</span><span>' + name + '</span>';
      btn.addEventListener('click', () => {
        Object.assign(P, PRESETS[name]);
        markDirty();
        REFRESH.forEach(f => f());
      });
      b.appendChild(btn);
    });
  }, true);
}
