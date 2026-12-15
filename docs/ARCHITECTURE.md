# OCEAN.LAB — архитектура

Дата: 2026-12-15. Все пути относительно `src/engine/`.

## Точка входа

`index.html` → `main.js`. При `?repro=1` `main.js` динамически (top-level await)
подключает `app/repro.js`, который до загрузки сохранённых настроек фиксирует
сцену/камеру/RNG (`initRepro()`); в интерактивном режиме этот модуль не
загружается, а его по-кадровые хуки заменены заглушками.

## Порядок проходов кадра (`main.js → loop`)

1. **Время.** `rawDt` (wall-clock) → `hudTick` (FPS, авто-качество); `dt =
   reproFixedDt(clamp(rawDt, 0.5 ms, 50 ms))` → физика. `simTime += dt·timeScale`.
2. **Камера и состояние.** `updateCamera`, демо-автопилот (любой ввод выходит),
   `updateAstro` (если включены реальные эфемериды), `eyeAdaptation`,
   `updateWeather` (заполняет `WX`: осадки, видимость, затемнение солнца, молнии),
   `syncUniforms` (параметры → юниформы), `taaJitter`.
3. **Симуляция воды** (`ocean/sim.js`): FFT или Gerstner по каскадам, пена
   (`ocean/foam.js`), WebGPU-бэкенд при выборе; рябь (`ocean/ripples.js`), прибой
   (`ocean/shore.js`), буи, яхта, брызги, птицы.
4. **Атмосфера.** Облака (`clouds.js`: raymarch + shadow/env-буферы), зенит
   (`app/zenith.js`), IBL (`app/ibl.js`).
5. **Opaque-scene.** `sceneA` (небо + остров/буи/яхта) → `T.sceneRT`.
6. **Вода.** Блит цвета+глубины в `T.mainRT`, затем `sceneO` (поверхность).
7. **Пост.** TAA-resolve → `T.rainRT` (осадки после TAA, глубина из `mainRT`) →
   god rays (`app/rays.js`) → туман (`app/fog.js`) → экспозиция (`app/exposure.js`,
   лог-средняя яркость на GPU) → bloom (`app/bloom.js`) → `finalPass` (`post.js`:
   дымка, тональная компрессия, Пуркинье, виньетка, зерно) → экран.
8. **HUD** (`app/hud.js`): FPS по `rawDt`, статистика, строка `#sherr`; колбэк
   раз в ~0.4 с — авто-качество (`app/autoQuality.js`, реаллокация не чаще 1 Гц) и
   погодная строка панели (только при открытой панели).

Рендертаргеты (`app/targets.js`): `sceneRT`, `mainRT` (+depthTexture), `raysRTA/B`,
`fogRT` обязательны; `rainRT` и пирамида `bloomRT` создаются лениво
(`syncOptionalTargets`) и освобождаются, когда не нужны. Типы текстур —
`COLOR_RT_TYPE`/`SIM_RT_TYPE` из `gfx.js` (зонд float-таргетов → LDR-фолбэк).

## Загрузка и ядро

- `gfx.js` сам создаёт WebGL2-контекст; при его отсутствии показывает `#err`
  (`fatal`), затем проверяет рендер в float-таргеты на отдельном контексте и
  экспортирует `CAPS/HDR/COLOR_RT_TYPE/SIM_RT_TYPE`, `renderer`, камеру, `ctl`,
  `hotkeys`, фабрики RT и `makePass`.
- `config.js` — `QS`, `N`, `CASC`, `F`, `B`, `Q`, `P`, `ASTRO`, `C`, `ISL`,
  `PRESETS`, `QUALITY_PRESETS`.
- `app/backends.js` — реестр сменяемых компонентов (`water`, `clouds`, `tonemap`,
  `fog`, `sky`); переключение сохраняется и перестраивает потребителей.
- `app/persist.js` — `localStorage` (`ocean.lab.settings.v1`, rev 2) с проверкой
  типов/конечности значений при загрузке.
- `webgpu/` — `fftWater.js` (ленивые DataTexture и импорт `device.js`/`wgsl.js`)
  только при `B.water === 'webgpu'`.

## Документация

`docs/REVIEW-2026-12-15.md` — разбор и план; этот файл — карта кода.
