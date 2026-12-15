/* ══════════════════════════════════════════════════════════════════════
   UI — минималистичная панель: всё скрыто за «☰», картинку не закрывает.
   Группы: пресеты, компоненты (вкл/выкл), качество, камера, физика, свет.
   ══════════════════════════════════════════════════════════════════════ */
import { P, F, Q, C, ISL, ASTRO, B, PRESETS, QUALITY_PRESETS, N } from './config.js';
import { astroNow } from './astro.js';
import { markDirty } from './ocean/sim.js';
import { listBackends, setBackend } from './app/backends.js';
import { WEATHER_PRESETS, applyWeatherPreset, WX } from './app/weather.js';

const uiRoot = document.getElementById('ui');
const REFRESH = [];
export function refreshUI(){ REFRESH.forEach(f => f()); }

/* live astro readout — bound inside buildUI, callable from the main loop */
let refreshAstroUI_impl = () => {};
/* Refreshers for controls whose value is written by the simulation rather
   than by the user, so they can be re-synced without a full refreshUI(). */
const SUN_SLIDER_REFRESH = [];
export function refreshAstroUI(){ refreshAstroUI_impl(); }

/* Live weather readout: driven from the HUD tick (~0.4 s) while the panel is
   open, instead of an unconditional 500 ms setInterval that used to update a
   hidden node forever (and never stopped). */
let liveWeather_impl = null;
export function refreshLive(){
  if (liveWeather_impl && document.body.classList.contains('panel-open')) liveWeather_impl();
}

function group(title, build, closed){
  const g = document.createElement('div'); g.className = 'grp' + (closed ? ' closed' : '');
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'grphd'; b.textContent = title;
  b.setAttribute('aria-expanded', String(!closed));
  const body = document.createElement('div'); body.className = 'body';
  b.addEventListener('click', () => {
    const closedNow = g.classList.toggle('closed');
    b.setAttribute('aria-expanded', String(!closedNow));
  });
  g.appendChild(b); g.appendChild(body); uiRoot.appendChild(g); build(body);
}
function slider(par, obj, key, label, min, max, stp, unit, opts){
  opts = opts || {};
  const w = document.createElement('div'); w.className = 'rowfull';
  const hd = document.createElement('div'); hd.className = 'hd';
  const l = document.createElement('span'); l.textContent = label;
  const v = document.createElement('span');
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = min; inp.max = max; inp.step = stp; inp.value = obj[key];
  const fmt = () => { v.textContent = (+obj[key]).toFixed(opts.dig == null ? 2 : opts.dig) + (unit || ''); };
  fmt();
  inp.addEventListener('input', () => {
    obj[key] = parseFloat(inp.value); fmt();
    if (opts.dirty) markDirty();
    if (opts.onchange) opts.onchange();
    if (anyChange) anyChange();
  });
  /* `opts.disabled` is a predicate: when it returns true the control is
     greyed out and ignores input. Used for sliders whose value is COMPUTED
     rather than authored — the solar elevation/azimuth under real
     ephemerides, which updateSun() overwrites every frame. Leaving them
     live made the panel lie: the user dragged elevation, the number moved,
     and the ephemeris silently wrote it back the next frame. */
  const applyDisabled = () => {
    if (!opts.disabled) return;
    const off = !!opts.disabled();
    inp.disabled = off;
    w.style.opacity = off ? '0.45' : '';
    inp.title = off ? 'Задаётся эфемеридами — выключите «Реальные эфемериды», чтобы менять вручную' : '';
  };
  const sync = () => { inp.value = obj[key]; fmt(); applyDisabled(); };
  applyDisabled();
  REFRESH.push(sync);
  if (opts.live) opts.live.push(sync);
  hd.appendChild(l); hd.appendChild(v); w.appendChild(hd); w.appendChild(inp); par.appendChild(w);
}
function check(par, obj, key, label, onchange){
  const w = document.createElement('label'); w.className = 'chk';
  const i = document.createElement('input'); i.type = 'checkbox'; i.checked = !!obj[key];
  const s = document.createElement('span'); s.textContent = label;
  i.addEventListener('change', () => { obj[key] = i.checked; if (onchange) onchange(i.checked); if (anyChange) anyChange(); });
  REFRESH.push(() => { i.checked = !!obj[key]; });
  w.appendChild(i); w.appendChild(s); par.appendChild(w);
}
function colorRow(par, obj, key, label){
  const w = document.createElement('div'); w.className = 'row';
  const l = document.createElement('label'); l.textContent = label;
  const i = document.createElement('input'); i.type = 'color'; i.value = obj[key];
  i.addEventListener('input', () => { obj[key] = i.value; if (anyChange) anyChange(); });
  REFRESH.push(() => { i.value = obj[key]; });
  w.appendChild(l); w.appendChild(i); par.appendChild(w);
}
function selectRow(par, label, options, getVal, setVal){
  const r = document.createElement('div'); r.className = 'row';
  const l = document.createElement('label'); l.textContent = label;
  const s = document.createElement('select');
  options.forEach(([v, t]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = t;
    s.appendChild(o);
  });
  s.value = String(getVal());
  s.addEventListener('change', () => { setVal(s.value); if (anyChange) anyChange(); });
  REFRESH.push(() => { s.value = String(getVal()); });
  r.appendChild(l); r.appendChild(s); par.appendChild(r);
  return s;
}
/* switchable-component select (registry: app/backends.js) */
function backendRow(par, comp, label){
  const opts = listBackends(comp);
  if (!opts.length) return null;
  return selectRow(par, label, opts, () => B[comp], id => setBackend(comp, id));
}
function buttonRow(par, label, fn){
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'chk btnrow';
  const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = '▸';
  const tx = document.createElement('span'); tx.textContent = label;
  btn.appendChild(ic); btn.appendChild(tx);
  /* blur only after a pointer click: keyboard activation keeps focus */
  btn.addEventListener('click', e => { fn(); if (e.detail > 0) btn.blur(); });
  par.appendChild(btn);
}

/* hooks — устанавливаются из main */
let anyChange = null;
export function buildUI(hooks){
  const { onScaleChange, onMeshChange, onIslandChange, onBloomChange,
          onTerrainRebuild, onAnyChange, onReset, onScreenshot, onDemo } = hooks;
  anyChange = onAnyChange || null;

  group('Пресеты сцены', b => {
    if (onDemo) buttonRow(b, '▶ Демо-режим (G) — кинооблёт всех фич', onDemo);
    Object.keys(PRESETS).forEach(name => buttonRow(b, name, () => {
      Object.assign(P, PRESETS[name]);
      markDirty(); refreshUI();
      if (anyChange) anyChange();
    }));
  });

  group('Качество', b => {
    Object.keys(QUALITY_PRESETS).forEach(name => buttonRow(b, name, () => {
      const qp = QUALITY_PRESETS[name];
      Object.assign(Q, qp.Q); Object.assign(F, qp.F);
      onScaleChange(); onMeshChange(); onBloomChange(); refreshUI();
      if (anyChange) anyChange();
    }));
    check(b, Q, 'auto', 'Автокачество (держать FPS)');
    slider(b, Q, 'targetFps', 'Целевой FPS', 30, 120, 5, '', { dig: 0 });
    slider(b, Q, 'scale', 'Масштаб рендера', 0.4, 2.0, 0.05, '×', { onchange: onScaleChange });
    slider(b, Q, 'cascades', 'Каскады FFT', 1, 3, 1, '', { dig: 0 });
    slider(b, Q, 'simRate', 'Частота физики', 0, 60, 5, ' Гц', { dig: 0 });
    check(b, Q, 'fftInterleave', 'Чередовать крупный каскад FFT');
    check(b, Q, 'gerstner', 'Герстнер вместо FFT (слабые GPU)');
    slider(b, Q, 'ssrSteps', 'Шаги SSR', 8, 64, 4, '', { dig: 0 });
    slider(b, Q, 'cloudSteps', 'Шаги объёмных облаков', 12, 64, 4, '', { dig: 0 });
    slider(b, Q, 'bloomLevels', 'Уровни bloom', 1, 5, 1, '', { dig: 0, onchange: onBloomChange });
    slider(b, Q, 'meshRings', 'Кольца сетки', 120, 640, 20, '', { dig: 0, onchange: onMeshChange });
    slider(b, Q, 'meshSegs', 'Сегменты сетки', 180, 960, 20, '', { dig: 0, onchange: onMeshChange });
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = '0 Гц = каждый кадр';
    b.appendChild(n);
    selectRow(b, 'Размер FFT', [[128, '128²'], [256, '256²'], [512, '512²'], [1024, '1024²']],
      () => N, v => {
        const sp = new URLSearchParams(location.search);
        sp.set('n', v);
        location.search = sp.toString();
      });
    backendRow(b, 'water', 'Вода (реализация)');
    const wn = document.createElement('div'); wn.className = 'note';
    wn.textContent = 'WebGPU compute — IFFT в вычислительном пайплайне; без WebGPU — авто-фолбэк на FFT';
    b.appendChild(wn);
  }, true);

  group('Компоненты', b => {
    check(b, F, 'waves',      'Волновая физика (FFT)');
    check(b, F, 'ripples',    'Интерактивная рябь (и дождь)');
    check(b, F, 'foam',       'Пена');
    check(b, F, 'swell2',     'Второй свелл', () => markDirty());
    check(b, F, 'island',     'Остров (выкл = открытый океан)', onIslandChange);
    check(b, F, 'buoys',      'Буи', onIslandChange);
    check(b, F, 'boat',       'Яхта 15,5 м (след Кельвина)', onIslandChange);
    check(b, F, 'birds',      'Морские птицы');
    check(b, F, 'audio',      'Звук (ветер / море / прибой)');
    slider(b, P, 'volume', '— громкость', 0, 1, 0.05, '');
    check(b, F, 'sky',        'Аналитическое небо');
    check(b, F, 'taa',        'TAA (временное сглаживание)');
    check(b, F, 'starsCat',   'Звёзды: каталог (Йель)');
    slider(b, P, 'starsCatGain', '— яркость каталога', 0, 3, 0.05, '×');
    check(b, F, 'starsProc',  'Звёзды: процедурные');
    slider(b, P, 'starsProcGain', '— яркость процедурных', 0, 3, 0.05, '×');
    check(b, F, 'ssr',        'Отражения (SSR)');
    check(b, F, 'refraction', 'Рефракция');
    check(b, F, 'sss',        'Подповерхностное рассеяние');
    check(b, F, 'glitter',    'Солнечный глиттер');
    check(b, F, 'caustics',   'Каустика');
    check(b, F, 'godRays',    'God rays (под водой)');
    check(b, F, 'bloom',      'Bloom');
    check(b, F, 'vignette',   'Виньетка и зерно');
    check(b, F, 'probe',      'Проба высоты (погружение)');
  }, true);

  group('Камера', b => {
    selectRow(b, 'Режим', [['fly', 'Полёт'], ['orbit', 'Орбита']],
      () => C.mode, v => { C.mode = v; });
    slider(b, C, 'fov', 'Поле зрения', 25, 100, 1, '°', { dig: 0 });
    slider(b, C, 'sensitivity', 'Чувствительность', 0.2, 3, 0.05, '×');
    slider(b, C, 'inertia', 'Инерция', 0, 0.6, 0.01, ' с');
    slider(b, C, 'speed', 'Скорость', 2, 300, 1, ' м/с', { dig: 0 });
    slider(b, C, 'boost', 'Ускорение (Shift)', 1, 8, 0.1, '×', { dig: 1 });
    slider(b, C, 'orbitDist', 'Дистанция орбиты', 4, 2000, 1, ' м', { dig: 0 });
    check(b, C, 'invertY', 'Инвертировать Y');
    check(b, C, 'collide', 'Не тонуть (мягкий пол)');
  }, true);

  group('Спектр волн', b => {
    slider(b, P, 'windSpeed', 'Ветер', 0.5, 32, 0.1, ' м/с', { dirty: true, dig: 1 });
    slider(b, P, 'windDir', 'Направление', 0, 360, 1, '°', { dirty: true, dig: 0 });
    slider(b, P, 'fetch', 'Разгон', 5, 900, 1, ' км', { dirty: true, dig: 0 });
    /* Coupled weather: derive the dependent quantities (foam coverage,
       spindrift, rain ripple energy) from wind + fetch + rain via the
       published relations in ocean/weather.js, instead of letting them be
       set independently. */
    check(b, P, 'weatherCoupled', 'Связная погода (физика)');
    /* Marine thermodynamics: with coupling on these three drive sea fog via
       the dew-point criterion (ocean/seafog.js) instead of the fog slider. */
    slider(b, P, 'humidity', 'Влажность',            5, 100, 1,   ' %');
    slider(b, P, 'seaTemp',  'Температура воды',    -2, 32, 0.5, ' °C');
    /* airTemp lives in the «Погода» group below — one slider, two consumers
       (sea fog dew point + precipitation phase). */
    slider(b, P, 'depth', 'Глубина', 3, 3000, 1, ' м', { dirty: true, dig: 0 });
    slider(b, P, 'swell', 'Свелл', 0, 1, 0.01, '', { dirty: true });
    slider(b, P, 'spread', 'Направленность', 0, 1, 0.01, '', { dirty: true });
    slider(b, P, 'shortWaves', 'Срез коротких', 0, 0.05, 0.0005, '', { dirty: true, dig: 4 });
    slider(b, P, 'amplitude', 'Амплитуда', 0, 3, 0.01, '', { dirty: true });
    slider(b, P, 'choppiness', 'Острота', 0, 2.5, 0.01, '');
    slider(b, P, 'h2Strength', 'Нелинейность (H2)', 0, 2, 0.05, '×');
    slider(b, P, 'timeScale', 'Скорость времени', 0, 3, 0.01, '×');
  }, true);

  group('Остров', b => {
    selectRow(b, 'Тип', [['tropical', 'Тропический кай'], ['island', 'Вулканический'], ['atoll', 'Атолл'], ['archipelago', 'Архипелаг']],
      () => ISL.type, v => { ISL.type = v; onTerrainRebuild(); });
    buttonRow(b, 'Случайный остров 🎲', () => {
      ISL.seed = (Math.random() * 0x7fffffff) | 0;
      onTerrainRebuild(); refreshUI();
      if (anyChange) anyChange();
    });
    slider(b, ISL, 'seed', 'Сид', 0, 99999, 1, '', { dig: 0, onchange: onTerrainRebuild });
    slider(b, ISL, 'size', 'Размер', 0.5, 1.6, 0.05, '×', { onchange: onTerrainRebuild });
    slider(b, ISL, 'height', 'Рельеф', 0.3, 2.0, 0.05, '×', { onchange: onTerrainRebuild });
    slider(b, ISL, 'rough', 'Изрезанность', 0, 2, 0.05, '', { onchange: onTerrainRebuild });
    slider(b, ISL, 'lagoon', 'Глубина лагуны', 2, 20, 0.5, ' м', { dig: 1, onchange: onTerrainRebuild });
    slider(b, ISL, 'reef', 'Риф / моту', 0, 1.5, 0.05, '', { onchange: onTerrainRebuild });
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = 'лагуна и моту — для типа «Атолл»';
    b.appendChild(n);
  }, true);

  group('Второй свелл', b => {
    slider(b, P, 'swellHs', 'Высота Hs', 0, 4, 0.05, ' м', { dirty: true });
    slider(b, P, 'swellPeriod', 'Период', 4, 25, 0.1, ' с', { dirty: true, dig: 1 });
    slider(b, P, 'swellDir', 'Направление', 0, 360, 1, '°', { dirty: true, dig: 0 });
    slider(b, P, 'swellSpread', 'Ширина', 0.03, 0.6, 0.01, '', { dirty: true });
  }, true);

  /* Precipitation (app/weather.js + app/precip.js): the rain slider is a
     WMO rain rate in mm/h; air temperature sets the rain/snow phase.  The
     location presets are meteorological states, not looks. */
  group('Погода', b => {
    Object.keys(WEATHER_PRESETS).forEach(name => buttonRow(b, name, () => {
      applyWeatherPreset(name); markDirty(); refreshUI();
      if (anyChange) anyChange();
    }));
    slider(b, P, 'rain', 'Осадки', 0, 100, 0.5, ' мм/ч', { dig: 1 });
    slider(b, P, 'airTemp', 'Температура воздуха', -30, 45, 0.5, ' °C', { dig: 1 });
    check(b, F, 'snow', 'Снег при отрицательной температуре');
    check(b, F, 'lightning', 'Молнии при ливне (≥10 мм/ч)');
    const wx = document.createElement('div'); wx.className = 'note';
    const fmtWx = () => {
      const v = WX.visibilityM;
      const vis = v === Infinity ? '∞' : (v >= 1000 ? (v/1000).toFixed(1) + ' км' : v.toFixed(0) + ' м');
      wx.textContent = `класс ВМО: ${WX.rainClass}${WX.snow > 0.5 ? ' (снег)' : WX.snow > 0.1 ? ' (мокрый снег)' : ''}`
        + ` · видимость ${vis} · Бофорт ${WX.beaufort}`
        + (WX.rain > 0 ? ` · капли ≥0.8 мм: ${WX.dropFluxVisible.toFixed(0)} /м²·с · v ${WX.fallSpeed.toFixed(1)} м/с` : '');
    };
    REFRESH.push(fmtWx);
    liveWeather_impl = fmtWx;
    b.appendChild(wx);
  }, true);

  group('Взаимодействие', b => {
    slider(b, P, 'splashStrength', 'Сила всплеска', 0.2, 4, 0.05, '');
    slider(b, P, 'rippleAmp', 'Видимость ряби', 0, 3, 0.05, '');
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = 'двойной клик по воде — всплеск';
    b.appendChild(n);
  }, true);

  group('Пена', b => {
    slider(b, P, 'foamThreshold', 'Порог обрушения', -0.5, 1.5, 0.01, '');
    slider(b, P, 'foamStrength', 'Инъекция', 0, 4, 0.01, '');
    slider(b, P, 'foamDecay', 'Затухание', 0.02, 2, 0.01, '×');
    slider(b, P, 'foamAmount', 'Покрытие', 0, 2, 0.01, '');
    slider(b, P, 'foamDrift', 'Дрейф ветром', 0, 3, 0.05, '×');
    slider(b, P, 'shoreWidth', 'Прибойная полоса', 0.2, 12, 0.1, ' м', { dig: 1 });
    slider(b, P, 'surf', 'Прибой (сила)', 0, 2, 0.05, '×');
    slider(b, P, 'shoreFoam', 'След пены у берега', 0, 2, 0.05, '');
    slider(b, P, 'shoreDecay', 'Скорость высыхания', 0.25, 4, 0.05, '×');
    check(b, F, 'spray', 'Брызги с гребней');
    slider(b, P, 'sprayAmount', 'Брызги (кол-во)', 0, 2, 0.05, '×');
    slider(b, P, 'marineSnow', 'Морской снег', 0, 2, 0.05, '×');
    slider(b, P, 'rainbowGain', 'Радуга (при дожде)', 0, 2, 0.05, '×');
    slider(b, P, 'wetLens', 'Мокрый объектив', 0, 2, 0.05, '×');
    slider(b, P, 'boatSpeed', 'Скорость катера', 2, 15, 0.5, ' м/с');
    slider(b, P, 'wakeAmp', 'След Кельвина', 0, 2, 0.05, '×');
  }, true);

  let astroOut = null, astroDateInp = null;
  group('Небесная механика', b => {
    check(b, ASTRO, 'enabled', 'Реальные эфемериды', () => refreshUI());
    slider(b, ASTRO, 'lat', 'Широта', -89, 89, 0.1, '°', { dig: 1 });
    slider(b, ASTRO, 'lon', 'Долгота', -180, 180, 0.1, '°', { dig: 1 });
    /* date input */
    const r = document.createElement('div'); r.className = 'row';
    const l = document.createElement('label'); l.textContent = 'Дата';
    astroDateInp = document.createElement('input');
    astroDateInp.type = 'date'; astroDateInp.value = ASTRO.dateISO;
    astroDateInp.style.cssText = 'background:#0c141b;color:var(--txt);border:1px solid var(--line);border-radius:4px;padding:2px 4px;font:inherit;font-size:11px';
    astroDateInp.addEventListener('change', () => { ASTRO.dateISO = astroDateInp.value; if (anyChange) anyChange(); });
    r.appendChild(l); r.appendChild(astroDateInp); b.appendChild(r);
    slider(b, ASTRO, 'timeH', 'Время (местное)', 0, 24, 0.05, ' ч', { dig: 2 });
    slider(b, ASTRO, 'speed', 'Ускорение времени', 0, 3600, 10, '×', { dig: 0 });
    astroOut = document.createElement('div'); astroOut.className = 'note';
    b.appendChild(astroOut);
    const n2 = document.createElement('div'); n2.className = 'note';
    n2.textContent = 'вкл → высота/азимут солнца и фаза луны считаются по Меёсу';
    b.appendChild(n2);
  }, true);

  group('Солнце и небо', b => {
    /* Elevation floor is -15°, not lower, and that bound is load-bearing.
       Below about -15° the scene enters a state that does not exist in
       nature as rendered: SUN.night saturates to 1.0 at -8.5° and the eye
       adaptation (uniformSync `day = smoothstep(-15, 12, elev)`) reaches 0
       at -15°, yet the Mie term keeps painting a lit orange sky with a
       visible disc because turbidity is independent of elevation. Sky and
       exposure then disagree — the sky says dusk, the meter says night —
       and the frame fills with orange haze that reads as a dust storm.
       A user report at -29° showed exactly that. Keep the slider inside
       the range where the two agree. */
    const astroDrives = () => ASTRO.enabled;
    slider(b, P, 'sunElev', 'Высота солнца', -15, 89, 0.1, '°',
           { dig: 1, disabled: astroDrives, live: SUN_SLIDER_REFRESH });
    slider(b, P, 'sunAzim', 'Азимут', 0, 360, 1, '°',
           { dig: 0, disabled: astroDrives, live: SUN_SLIDER_REFRESH });
    slider(b, P, 'turbidity', 'Мутность', 1, 12, 0.05, '');
    slider(b, P, 'rayleigh', 'Рэлей', 0, 4, 0.01, '');
    slider(b, P, 'mie', 'Ми', 0, 0.05, 0.0005, '', { dig: 4 });
    slider(b, P, 'mieG', 'Ми G', 0, 0.99, 0.005, '', { dig: 3 });
    slider(b, P, 'spectralSky', 'Спектр неба', 0, 1, 0.01, '');
    backendRow(b, 'sky', 'Небо (реализация)');
    slider(b, P, 'sunPower', 'Яркость солнца', 0, 8, 0.05, '');
    slider(b, P, 'skyGain', 'Яркость неба', 0.1, 3, 0.01, '');
    slider(b, P, 'cloudCover', 'Облачность', 0, 1, 0.01, '');
    backendRow(b, 'clouds', 'Облака (реализация)');
    slider(b, P, 'moonPhase', 'Фаза луны', 0, 1, 0.01, '');
    slider(b, P, 'nightAmount', 'Глубина ночи', 0, 1, 0.01, '');
    check(b, P, 'eyeAdapt', 'Адаптация глаза');
    check(b, P, 'autoExposure', 'Автоэкспозиция (замер кадра)');
    slider(b, P, 'autoExposureKey', 'Ключ экспозиции', 0.4, 2.5, 0.05, '×');
    slider(b, P, 'purkinje', 'Эффект Пуркинье', 0, 1, 0.05, '');
  }, true);

  group('Атмосфера', b => {
    slider(b, P, 'fog', 'Низкий туман', 0, 2, 0.01, '×');
    slider(b, P, 'fogFalloff', 'Высота тумана', 2, 20, 0.1, ' м', { dig: 1 });
    slider(b, P, 'haze', 'Дымка', 0, 4, 0.01, '×');
    backendRow(b, 'fog', 'Туман (реализация)');
    slider(b, Q, 'fogSteps', 'Шаги тумана', 16, 96, 4, '', { dig: 0 });
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = 'туман — низкая банка у воды; дымка — морская аэрозоль до горизонта';
    b.appendChild(n);
  }, true);

  group('Оптика воды', b => {
    slider(b, P, 'clarity', 'Прозрачность', 0.2, 4, 0.01, '×');
    slider(b, P, 'absorbR', 'Поглощение R', 0, 1.2, 0.005, '', { dig: 3 });
    slider(b, P, 'absorbG', 'Поглощение G', 0, 1.2, 0.005, '', { dig: 3 });
    slider(b, P, 'absorbB', 'Поглощение B', 0, 1.2, 0.005, '', { dig: 3 });
    colorRow(b, P, 'scatter', 'Цвет рассеяния');
    slider(b, P, 'sssStrength', 'Сила SSS', 0, 5, 0.01, '');
    slider(b, P, 'refract', 'Рефракция', 0, 2, 0.01, '');
    slider(b, P, 'dispersion', 'Хроматика', 0, 1.5, 0.005, '');
  }, true);

  group('Рендер', b => {
    backendRow(b, 'tonemap', 'Тонмаппинг');
    slider(b, P, 'exposure', 'Экспозиция', 0.05, 4, 0.01, '');
    slider(b, P, 'bloom', 'Bloom', 0, 1.5, 0.01, '');
    slider(b, P, 'godRays', 'God rays', 0, 2, 0.01, '');
    slider(b, P, 'glitter', 'Глиттер', 0, 3, 0.01, '');
    check(b, P, 'wire', 'Каркас');
  }, true);

  /* live readout for the astro group (called from main each frame) */
  let astroTick = 0;
  refreshAstroUI_impl = () => {
    if (!astroOut || (astroTick++ % 30) !== 0) return;
    const d = astroNow.date;
    const hh = String(Math.floor(ASTRO.timeH)).padStart(2, '0');
    const mm = String(Math.floor((ASTRO.timeH % 1) * 60)).padStart(2, '0');
    astroOut.textContent =
      `${d.toISOString().slice(0, 10)} ${hh}:${mm} · ` +
      `солнце ${astroNow.sunEl.toFixed(1)}°/${astroNow.sunAz.toFixed(0)}° · ` +
      `луна ${astroNow.moonEl.toFixed(1)}°/${astroNow.moonAz.toFixed(0)}° · ` +
      `фаза ${(astroNow.moonPhase * 100).toFixed(0)}%`;
    if (ASTRO.speed > 0 && astroDateInp) astroDateInp.value = ASTRO.dateISO;
    /* The sun sliders are COMPUTED under real ephemerides — updateSun()
       overwrites P.sunElev/sunAzim every frame. Without this the panel
       showed whatever the user last dragged (a stale -29 in one report)
       while the scene was lit from the ephemeris direction entirely, so
       the readout contradicted both the render and the line above it.
       Push the live values back into the DOM as they change. */
    if (ASTRO.enabled) SUN_SLIDER_REFRESH.forEach(f => f());
  };

  group('Сервис', b => {
    buttonRow(b, 'Скриншот (F2)', onScreenshot);
    buttonRow(b, 'Сбросить настройки', onReset);
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = 'настройки сохраняются автоматически';
    b.appendChild(n);
  }, true);
}
