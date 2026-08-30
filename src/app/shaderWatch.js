/* ── shader error watchdog ──────────────────────────────────────────────
   three r180 fires `renderer.debug.onShaderError(gl, program, vs, fs)`
   when a program fails to compile/link. The default behaviour is a
   console.error and — silently — a black screen, which is exactly the
   failure mode that once cost an evening (rays: uTint = NaN).

   The watchdog:
     • collects the GLSL info logs (which stage, which line, why),
     • shows a dismissible red strip in the HUD,
     • keeps a ring buffer so the latest events survive scroll-away.
   Wired in gfx.js right after renderer creation. Frame counter is
   bumped from the main loop so each event can be located in time. */

const MAX_EVENTS = 8;
const MAX_LOG = 1200;

function firstErrorLine(log){
  const m = /ERROR:\s*\d+:(\d+)/m.exec(log);
  const line = m ? m[1] : null;
  const head = (log.split('\n').find(l => /ERROR/i.test(l)) || log.split('\n')[0] || '').trim();
  return { line, head: head.slice(0, 140) };
}

export const shaderWatch = {
  events: [],        // { n, frame, line, head, detail }
  count: 0,
  frame: 0,
  dismissed: false,

  /** called from the main loop, once per frame */
  tick(){ this.frame++; },

  /** renderer.debug.onShaderError handler (three r180 signature) */
  onShaderError(gl, program, vs, fs){
    this.count++;
    const linkLog = String(gl.getProgramInfoLog(program) || '').trim();
    const vsLog   = String(gl.getShaderInfoLog(vs) || '').trim();
    const fsLog   = String(gl.getShaderInfoLog(fs) || '').trim();
    const full = fsLog || vsLog || linkLog || 'no info log';
    const { line, head } = firstErrorLine(full);
    const stage = fsLog ? 'fragment' : (vsLog ? 'vertex' : 'link');
    const ev = {
      n: this.count,
      frame: this.frame,
      stage,
      line,
      head,
      detail: full.slice(0, MAX_LOG),
    };
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.dismissed = false;
    console.error('[shader-error #' + ev.n + ' @frame ' + ev.frame + ' ' + stage + ']' +
      (line ? ' line ' + line : ''), '\n' + ev.detail);
  },

  /** one-line HUD text, or '' when healthy/dismissed */
  hudText(){
    if (this.dismissed || this.events.length === 0) return '';
    const e = this.events[this.events.length - 1];
    let s = '⚠ шейдер #' + e.n + ' (' + e.stage +
      (e.line ? ':' + e.line : '') + '): ' + e.head;
    if (this.events.length > 1) s += ' · всего ' + this.count;
    return s;
  },

  dismiss(){ this.dismissed = true; },
};
