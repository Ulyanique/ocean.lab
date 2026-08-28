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

- Drag по сцене — orbit камеры.
- Click по поверхности — disturbance.
- Drag по компасу — направление ветра.
- Панель справа — wind velocity, swell length и wave sharpness.
- `R` — в интерфейсе reset view; кнопка `PAUSE` ставит simulation clock на паузу.

## Архитектурное решение

Сейчас simulation field вычисляется отдельным WebGPU compute pass в `rgba16float` texture: на каждом кадре он обновляет height, Gerstner lateral displacement и foam/Jacobian field, после чего ocean vertex pass читает его с linear filtering. Это сохраняет интерактивные локальные импульсы и отделяет физический слой от render shading. Внутри compute используется аналитический spectral field вместо полного 2D IFFT; его можно заменить на ping-pong IFFT backend, не меняя fragment shading, UI и camera layer.
