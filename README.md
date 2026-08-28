# Ocean / Lab

Realtime океан на native WebGPU + WGSL с Three.js math utilities и без внешних ассетов. Поверхность собрана как гибридный спектральный compute-проход: 20 волн из Phillips/JONSWAP-inspired energy distribution, четыре капиллярные гармоники и короткоживущие радиальные gravity-wave impulses от клика по воде.

## Что внутри

- **Spectral displacement** — длина волн зависит от скорости ветра и swell, направление и энергия распределены относительно wind vector.
- **Gerstner chop** — горизонтальное смещение гребней добавляет нелинейную резкость поверхности.
- **Analytical normals** — нормаль вычисляется из градиента поля в vertex shader, поэтому specular и Fresnel следуют за каждой волной.
- **Crest foam** — пена появляется по локальному уклону и по compression/Jacobian Gerstner displacement, затем разбивается процедурным noise breakup.
- **Subsurface light** — тонкие гребни получают мягкое зелёное forward-scattering свечение вместо плоского diffuse.
- **Atmospheric sky** — процедурный sky dome, haze, облачный band, солнце и reflection без текстур; пресеты меняют mood неба (open / storm / blue hour).
- **Continuous micro-normals** — отдельный fragment-level capillary pass делает солнечные блики непрерывными между вершинами.
- **Tropical environment** — процедурный остров, песчаная мелководная полоса, пальмы, shallow-water tint и каустические полосы.
- **Underwater camera** — surface / dive / deep camera modes с blue-green volume tint и underwater caustics.
- **Local interaction** — клик по поверхности запускает radial wave; drag меняет точку наблюдения.
- **GPU-first** — native WebGPU compute + render passes, WGSL pipelines, одна батченная сетка и никаких CPU heightfield updates на каждом кадре.

## Запуск

```bash
npm install
npm run dev
```

Production build:

```bash
npm run build
```

## Управление

- `F` / `FOCUS` — чистый режим без overlay-элементов.
- `C` / `CONTROLS` — открыть или закрыть единственную панель настроек.
- Left drag — свободный look камеры.
- Right drag или `Shift` + drag — strafe / pan без orbit cage.
- `W A S D` — полёт вперёд, назад и в стороны; `Q / E` — вертикальный набор высоты.
- Wheel — move forward/back along the view direction.
- `Shift` во время полёта — ускорение; `PageUp / PageDown` — вертикальное движение.
- Click по поверхности — disturbance, когда physics field включён.
- Drag по компасу — направление ветра.
- Вкладка `MODULES` — независимо отключает physics, displacement, chop, reflections, micro normals, foam, subsurface, sky и grain.
- Вкладка `QUALITY` — runtime render scale и Adaptive / Draft / Balanced / High / Ultra grid budgets. Adaptive плавно уменьшает только render target при просадке FPS и восстанавливает его обратно; simulation field не меняется.
- Вкладка `CAMERA` — FOV, высота и flight speed.
- `R` — reset view; `Space` ставит simulation clock на паузу.

## Архитектурное решение

Сейчас simulation field вычисляется отдельным WebGPU compute pass в `rgba16float` texture: на каждом кадре он обновляет height, Gerstner lateral displacement и foam/Jacobian field, после чего ocean vertex pass читает его с linear filtering. Это сохраняет интерактивные локальные импульсы и отделяет физический слой от render shading. Внутри compute используется аналитический spectral field вместо полного 2D IFFT; его можно заменить на ping-pong IFFT backend, не меняя fragment shading, UI и camera layer.

## Что можно взять из референсов

- `abyssal-ocean` — цельный production-подход к освещению воды, Fresnel/reflection balance и ощущению глубины.
- `fft-ocean` — классический Phillips spectrum + Hermitian/IFFT pipeline для следующего физического backend.
- `Threejs-WebGPU-IFFT-Ocean` — WebGPU compute orchestration, storage textures и JONSWAP-настройки для масштабируемого спектра.
- `Poseidon` и `SeedOcean` — удобная декомпозиция на независимые слои и возможность быстро переключать sea states.
- `WaterThreeJS` — Gerstner waves, underwater scattering и caustics как опциональные render modules.

В текущей версии эти идеи разложены на независимые passes и runtime flags: сначала можно выбрать стабильный analytical field, а затем подключить IFFT/underwater/caustics backend без изменения пользовательского интерфейса.
