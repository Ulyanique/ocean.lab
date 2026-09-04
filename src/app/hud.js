/* ── HUD: fps, GPU time, status line, shader errors, auto-quality hook ─ */
import { N } from '../config.js';
import { gpuFrameMs, gpuTimerSupported } from './gpuTimer.js';
import { shaderWatch } from './shaderWatch.js';

const fpsEl  = document.getElementById('fps');
const statEl = document.getElementById('stat');
const errEl  = document.getElementById('sherr');

let acc = 0, frames = 0;

/* shader-error strip: click (or the ×) to dismiss */
if (errEl) errEl.addEventListener('click', () => { shaderWatch.dismiss(); errEl.hidden = true; });

/* call once per frame; fires cb(fps) every 0.4 s with fresh numbers */
const RU_CLASS = { none: '', drizzle: 'морось', light: 'слабый дождь', moderate: 'умеренный дождь',
                   heavy: 'сильный дождь', violent: 'ливень' };
function wxText(wx){
  let t = ' · Бофорт ' + wx.beaufort;
  if (wx.rain > 0.05){
    let c = RU_CLASS[wx.rainClass] || wx.rainClass;
    if (wx.snow > 0.5) c = c.replace('дождь', 'снег').replace('морось', 'снежная крупа').replace('ливень', 'снежный шквал');
    else if (wx.snow > 0.1) c += ' с мокрым снегом';
    t += ' · ' + c + ' ' + wx.rain.toFixed(wx.rain < 2.5 ? 1 : 0) + ' мм/ч';
    const v = wx.visibilityM;
    t += ' · вид. ' + (v >= 1000 ? (v/1000).toFixed(1) + ' км' : v.toFixed(0) + ' м');
  }
  return t;
}

export function hudTick(dt, info, cb){
  acc += dt; frames++;
  if (acc <= 0.4) return;
  const fps = frames / acc;
  fpsEl.textContent = fps.toFixed(0);
  const gpu = gpuTimerSupported ? gpuFrameMs() : -1;
  statEl.textContent = N + '² fft · ' + info.casc + ' casc · '
    + info.rw + '×' + info.rh
    + (gpu > 0 ? ' · gpu ' + gpu.toFixed(1) + ' мс' : '')
    + (info.paused ? ' · пауза' : '')
    + (info.under ? ' · под водой' : '')
    + ' · η ' + info.waterY.toFixed(2) + ' м'
    /* weather line: WMO class, Koschmieder visibility, Beaufort — the
       numbers a mariner would log, so a screenshot is self-describing */
    + (info.wx ? wxText(info.wx) : '');
  const errText = shaderWatch.hudText();   // '' when healthy or dismissed
  errEl.textContent = errText;
  errEl.hidden = !errText;
  cb(fps);
  acc = 0; frames = 0;
}
