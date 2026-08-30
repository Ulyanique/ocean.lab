/* ══════════════════════════════════════════════════════════════════════
   HARNESS DOM — minimal window/document/element stubs so the real app
   modules (which expect a browser) import and run under plain node.
   The canvas element returns the fake WebGL2 context from gl2.js.
   ══════════════════════════════════════════════════════════════════════ */
export const W = 1600, H = 900;

export class ClassList {
  constructor(el){ this.el = el; this.set = new Set(); }
  add(...c){ c.forEach(x => this.set.add(x)); this.el._classes = [...this.set]; }
  remove(...c){ c.forEach(x => this.set.delete(x)); this.el._classes = [...this.set]; }
  toggle(c, f){ const on = f === undefined ? !this.set.has(c) : !!f; on ? this.set.add(c) : this.set.delete(c); this.el._classes = [...this.set]; return on; }
  contains(c){ return this.set.has(c); }
}

export class Element {
  constructor(tag){
    this.tagName = (tag || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = { set cssText(v){ this._css = v; }, get cssText(){ return this._css || ''; }, _css: '' };
    this.classList = new ClassList(this);
    this.dataset = {};
    this._listeners = {};
    this._attrs = {};
    this.textContent = '';
    this._innerHTML = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.type = '';
    this.min = ''; this.max = ''; this.step = '';
    this.id = '';
    this.title = '';
    this.className = '';
    this.options = [];
    this.selectedIndex = -1;
    this.width = 0; this.height = 0;
    this.href = '';
    this.target = '';
    this.download = '';
  }
  get innerHTML(){ return this._innerHTML; }
  set innerHTML(v){ this._innerHTML = String(v); this.children = []; }
  set className(v){ this._cn = v; this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className(){ return this._cn || ''; }
  appendChild(c){ c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref){ c.parentNode = this; const i = this.children.indexOf(ref); i < 0 ? this.children.push(c) : this.children.splice(i, 0, c); return c; }
  removeChild(c){ const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove(){ if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(t, fn){ (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn){ const a = this._listeners[t]; if (a){ const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  dispatch(t, ev){ (ev = ev || { type: t, preventDefault(){}, stopPropagation(){} }); (this._listeners[t] || []).slice().forEach(fn => fn(ev)); }
  setAttribute(k, v){ this._attrs[k] = v; if (k === 'id') this.id = v; }
  getAttribute(k){ return this._attrs[k] !== undefined ? this._attrs[k] : null; }
  removeAttribute(k){ delete this._attrs[k]; }
  focus(){} blur(){}
  click(){ this.dispatch('click'); }
  contains(el){ while (el){ if (el === this) return true; el = el.parentNode; } return false; }
  getBoundingClientRect(){ return { left: 0, top: 0, right: W, bottom: H, width: W, height: H }; }
  setPointerCapture(){}
  releasePointerCapture(){}
  closest(){ return null; }
  _descendants(){
    const out = [];
    const walk = el => { for (const c of el.children){ out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelectorAll(sel){
    const tag = String(sel).toLowerCase().split(/[\s.,#:[]/)[0];
    return this._descendants().filter(e => !tag || e.tagName === tag.toUpperCase());
  }
  querySelector(sel){ return this.querySelectorAll(sel)[0] || null; }
  add(opt){ this.options.push(opt); return opt; }
  remove(opt){ const i = this.options.indexOf(opt); if (i >= 0) this.options.splice(i, 1); }
  toBlob(cb){ cb && cb(null); }
  toDataURL(){ return 'data:image/png;base64,'; }
  get firstChild(){ return this.children[0] || null; }
  get lastChild(){ return this.children[this.children.length - 1] || null; }
  get parentElement(){ return this.parentNode; }
  getContext(type){
    if (this._gl && (type === 'webgl2' || type === 'experimental-webgl2')) return this._gl;
    return null;
  }
}

export function installGlobals(gl){
  const byId = {};
  const known = ['boot', 'bootmsg', 'err', 'c', 'chip-menu', 'fps', 'pads', 'sherr', 'stat', 'ui', 'hud', 'panel'];
  for (const id of known){
    const el = new Element(id === 'c' ? 'canvas' : 'div');
    el.id = id;
    if (id === 'c') el._gl = gl;
    byId[id] = el;
  }
  const body = new Element('body');
  body.appendChild(byId['c']);

  const doc = {
    getElementById: id => byId[id] || null,
    createElement: tag => new Element(tag),
    createTextNode: t => { const e = new Element('#text'); e.textContent = t; return e; },
    createComment: t => { const e = new Element('#comment'); e.textContent = t; return e; },
    body,
    documentElement: new Element('html'),
    head: new Element('head'),
    hidden: false,
    addEventListener(){}, removeEventListener(){},
    querySelector: () => null,
    querySelectorAll: () => [],
    byId,
  };

  const listeners = {};
  const win = {
    innerWidth: W, innerHeight: H, devicePixelRatio: 1,
    visualViewport: {
      width: W, height: H, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener(t, fn){ (listeners['vv:' + t] = listeners['vv:' + t] || []).push(fn); },
      removeEventListener(t, fn){ const a = listeners['vv:' + t]; if (a){ const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    },
    addEventListener(t, fn){ (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener(t, fn){ const a = listeners[t]; if (a){ const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
    dispatch(t, ev){ const a = listeners[t] || []; const e = ev || { type: t, preventDefault(){} }; a.slice().forEach(fn => fn(e)); },
    matchMedia: q => ({ matches: false, media: q, addEventListener(){}, removeEventListener(){}, onchange: null }),
    focus(){}, blur(){},
    open(){}, close(){},
    resizeTo(){},
  };

  /* event loop: manual pump (no real rAF under node) */
  const rafQ = [];
  let rafId = 1;
  win.requestAnimationFrame = cb => { rafQ.push({ id: rafId++, cb }); return rafId - 1; };
  win.cancelAnimationFrame = id => { const i = rafQ.findIndex(x => x.id === id); if (i >= 0) rafQ.splice(i, 1); };
  win.__t = 1000;
  win.__pumpFrame = dtMs => {
    win.__t += dtMs;
    rafQ.splice(0, rafQ.length).forEach(x => x.cb(win.__t));
  };

  class StubAudioParam {
    constructor(v){ this.value = v; }
    setTargetAtTime(v){ this.value = v; }
    setValueAtTime(v){ this.value = v; }
    linearRampToValueAtTime(v){ this.value = v; }
  }
  class StubAudioContext {
    constructor(){ this.sampleRate = 22050; this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    createGain(){ return { gain: new StubAudioParam(1), connect(){}, disconnect(){} }; }
    createBiquadFilter(){ return { type: 'lowpass', frequency: new StubAudioParam(440), Q: new StubAudioParam(1), connect(){}, disconnect(){} }; }
    createBuffer(ch, n){ return { getChannelData: () => new Float32Array(n) }; }
    createBufferSource(){ return { buffer: null, loop: false, playbackRate: new StubAudioParam(1), connect(){}, start(){}, stop(){}, onended: null }; }
    createDynamicsCompressor(){ return { threshold: new StubAudioParam(-24), connect(){}, disconnect(){} }; }
    createAnalyser(){ return { fftSize: 0, getFloatTimeDomainData(a){ for (let i = 0; i < a.length; i++) a[i] = 0; } }; }
    resume(){ this.state = 'running'; return Promise.resolve(); }
    close(){ return Promise.resolve(); }
  }
  win.AudioContext = StubAudioContext;
  win.webkitAudioContext = StubAudioContext;

  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    clear: () => store.clear(),
  };

  const g = globalThis;
  Object.defineProperty(g, 'window', { value: win, configurable: true });
  Object.defineProperty(g, 'document', { value: doc, configurable: true });
  Object.defineProperty(g, 'localStorage', { value: localStorage, configurable: true });
  const loc = { href: 'http://ocean.lab/', origin: 'http://ocean.lab/', protocol: 'http:', search: '', hash: '', reload(){} };
  Object.defineProperty(g, 'location', { value: loc, configurable: true });
  Object.defineProperty(g, 'navigator', {
    value: {
      userAgent: 'harness/1.0', maxTouchPoints: 0, platform: 'harness', language: 'en-US',
      userAgentData: { mobile: false, platform: 'Linux' },
      gpu: undefined,
    },
    configurable: true,
  });
  g.innerWidth = W; g.innerHeight = H; g.devicePixelRatio = 1;
  g.outerWidth = W; g.outerHeight = H;
  g.matchMedia = win.matchMedia;
  g.visualViewport = win.visualViewport;
  g.requestAnimationFrame = win.requestAnimationFrame;
  g.cancelAnimationFrame = win.cancelAnimationFrame;
  g.addEventListener = win.addEventListener;
  g.removeEventListener = win.removeEventListener;
  g.AudioContext = StubAudioContext;
  g.Image = class { set src(v){} getBoundingClientRect(){ return { width: 0, height: 0 }; } };
  if (typeof g.URL.createObjectURL !== 'function')
    g.URL.createObjectURL = () => 'blob:harness';
  if (typeof g.URL.revokeObjectURL !== 'function')
    g.URL.revokeObjectURL = () => {};
  g.fetch = () => Promise.reject(new Error('network disabled in harness'));
  return { win, doc, byId, listeners };
}
