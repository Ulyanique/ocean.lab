/* ══════════════════════════════════════════════════════════════════════
   RENDERER, CAMERA CONTROLLER, PASS HELPERS, RT FACTORIES
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';

const boot    = document.getElementById('boot');
const bootmsg = document.getElementById('bootmsg');
const errBox  = document.getElementById('err');

export function fatal(msg){
  errBox.style.display = 'flex'; errBox.innerHTML = msg;
  boot.classList.add('gone');
  throw new Error(msg);
}
export const step = (m) => { bootmsg.textContent = m; };
export function bootDone(){
  boot.classList.add('gone');
  setTimeout(() => boot.remove(), 800);
}

export const canvas = document.getElementById('c');
export const renderer = new THREE.WebGLRenderer({
  canvas, antialias: false, alpha: false,
  powerPreference: 'high-performance', stencil: false
});
if (!renderer.capabilities.isWebGL2) fatal('WebGL2 is required.<br>Please use a recent desktop browser.');
const gl = renderer.getContext();
if (!gl.getExtension('EXT_color_buffer_float'))
  fatal('EXT_color_buffer_float is unavailable.<br>Floating-point render targets are required for the FFT simulation.');
gl.getExtension('OES_texture_float_linear');
gl.getExtension('EXT_float_blend');

export function viewSize(){
  const vv = window.visualViewport;
  if (vv) return { w: Math.max(2, Math.round(vv.width)), h: Math.max(2, Math.round(vv.height)) };
  return { w: innerWidth, h: innerHeight };
}

renderer.setPixelRatio(1);
renderer.autoClear = false;
{
  const { w, h } = viewSize();
  renderer.setSize(w, h, false);
}
renderer.setClearColor(0x000000, 1);

export const camera = new THREE.PerspectiveCamera(50, viewSize().w / viewSize().h, 0.25, 40000);
camera.position.set(-95, 16.0, 585);

/* ── free-look camera controller ─────────────────────────────────────── */
export const ctl = { yaw: Math.PI + 0.16, pitch: -0.055, speed: 26, keys: Object.create(null),
                     drag: false, lx: 0, ly: 0, lookYaw: 0, lookPitch: 0, moved: 0 };

/* double-click / double-tap → splash callback, installed by main */
export let onSplash = null;
export function setSplashHandler(fn){ onSplash = fn; }
let lastTap = 0;

canvas.addEventListener('pointerdown', e => {
  ctl.drag = true; ctl.lx = e.clientX; ctl.ly = e.clientY; ctl.moved = 0;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', e => {
  ctl.drag = false;
  try{ canvas.releasePointerCapture(e.pointerId); }catch(_){}
  if (ctl.moved < 6){
    const now = performance.now();
    if (now - lastTap < 340 && onSplash) onSplash(e.clientX, e.clientY);
    lastTap = now;
  }
});
canvas.addEventListener('pointermove', e => {
  if (!ctl.drag) return;
  ctl.moved += Math.abs(e.clientX - ctl.lx) + Math.abs(e.clientY - ctl.ly);
  ctl.yaw   -= (e.clientX - ctl.lx) * 0.0026;
  ctl.pitch -= (e.clientY - ctl.ly) * 0.0026;
  ctl.pitch  = Math.max(-1.5533, Math.min(1.5533, ctl.pitch));
  ctl.lx = e.clientX; ctl.ly = e.clientY;
});
canvas.addEventListener('wheel', e => {
  ctl.speed = Math.max(1.5, Math.min(900, ctl.speed * Math.exp(-e.deltaY * 0.0011)));
  e.preventDefault();
}, { passive: false });
addEventListener('keydown', e => { ctl.keys[e.code] = true;  if (e.code === 'Space') e.preventDefault(); });
addEventListener('keyup',   e => { ctl.keys[e.code] = false; });
addEventListener('blur',    () => { ctl.keys = Object.create(null); ctl.drag = false; ctl.lookYaw = 0; ctl.lookPitch = 0; });

{
  const hideBtn = document.getElementById('tools-hide');
  const showBtn = document.getElementById('tools-show');
  const setTools = (open) => {
    document.body.classList.toggle('tools-hidden', !open);
    hideBtn.setAttribute('aria-expanded', String(open));
    showBtn.setAttribute('aria-expanded', String(open));
  };
  hideBtn.addEventListener('click', e => { e.preventDefault(); setTools(false); });
  showBtn.addEventListener('click', e => { e.preventDefault(); setTools(true); });
}

document.getElementById('pads').querySelectorAll('button').forEach(btn => {
  const key = btn.dataset.key;
  const look = btn.dataset.look;
  const press = (e) => {
    e.preventDefault(); e.stopPropagation();
    btn.classList.add('held');
    try{ btn.setPointerCapture(e.pointerId); }catch(_){}
    if (key) ctl.keys[key] = true;
    if (look){
      const [axis, raw] = look.split(':');
      const v = parseFloat(raw);
      if (axis === 'yaw') ctl.lookYaw = v;
      if (axis === 'pitch') ctl.lookPitch = v;
    }
  };
  const release = (e) => {
    if (e) e.preventDefault();
    btn.classList.remove('held');
    if (key) ctl.keys[key] = false;
    if (look){
      const [axis] = look.split(':');
      if (axis === 'yaw') ctl.lookYaw = 0;
      if (axis === 'pitch') ctl.lookPitch = 0;
    }
  };
  btn.addEventListener('pointerdown', press);
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
});
document.addEventListener('touchmove', e => {
  if (!e.target.closest('#panel')) e.preventDefault();
}, { passive: false });

const _fwd = new THREE.Vector3(), _rgt = new THREE.Vector3(), _mv = new THREE.Vector3();
export function updateCamera(dt){
  if (ctl.lookYaw) ctl.yaw += ctl.lookYaw * dt * 1.55;
  if (ctl.lookPitch){
    ctl.pitch += ctl.lookPitch * dt * 1.25;
    ctl.pitch = Math.max(-1.5533, Math.min(1.5533, ctl.pitch));
  }
  const k = ctl.keys;
  camera.quaternion.setFromEuler(new THREE.Euler(ctl.pitch, ctl.yaw, 0, 'YXZ'));
  _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
  _rgt.set(1, 0,  0).applyQuaternion(camera.quaternion);
  _mv.set(0, 0, 0);
  if (k.KeyW || k.KeyZ || k.ArrowUp)    _mv.add(_fwd);
  if (k.KeyS || k.ArrowDown)            _mv.sub(_fwd);
  if (k.KeyD || k.ArrowRight)           _mv.add(_rgt);
  if (k.KeyA || k.KeyQ || k.ArrowLeft)  _mv.sub(_rgt);
  if (k.Space)                          _mv.y += 1;
  if (k.ControlLeft || k.ShiftLeft || k.KeyC) _mv.y -= 1;
  if (_mv.lengthSq() > 0) camera.position.addScaledVector(_mv.normalize(), ctl.speed * dt);
  camera.updateMatrixWorld(true);
}

/* ══════════════════════════════════════════════════════════════════════
   FULLSCREEN PASS HELPER
   ══════════════════════════════════════════════════════════════════════ */
import { GL_HEAD } from './shaders/chunks.js';

const QUAD_VS = `${GL_HEAD}
in vec3 position;
out vec2 vUv;
void main(){ vUv = position.xy*0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const quadGeom = new THREE.PlaneGeometry(2, 2);
const quadCam  = new THREE.Camera();

export function makePass(fs, uniforms, opts){
  opts = opts || {};
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: QUAD_VS, fragmentShader: fs,
    uniforms, depthTest: !!opts.depthTest, depthWrite: !!opts.depthWrite
  });
  if (opts.depthFunc) mat.depthFunc = opts.depthFunc;
  const mesh = new THREE.Mesh(quadGeom, mat);
  mesh.frustumCulled = false;
  const scn = new THREE.Scene(); scn.add(mesh);
  return {
    mat, u: uniforms,
    to(target){ renderer.setRenderTarget(target); renderer.render(scn, quadCam); }
  };
}

/* ── render target factories ─────────────────────────────────────────── */
export function rtRaw(w, h, count){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.FloatType, format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: false, stencilBuffer: false, count: count || 1, generateMipmaps: false
  });
  rt.textures.forEach(t => { t.generateMipmaps = false;
    t.minFilter = THREE.NearestFilter; t.magFilter = THREE.NearestFilter; });
  return rt;
}
export function rtSmooth(w, h, count){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    depthBuffer: false, stencilBuffer: false, count: count || 1, generateMipmaps: false
  });
  rt.textures.forEach(t => { t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
    t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; });
  return rt;
}
export function colorRT(w, h, withDepth){
  const o = {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: !!withDepth, stencilBuffer: false, generateMipmaps: false
  };
  if (withDepth) o.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  const rt = new THREE.WebGLRenderTarget(w, h, o);
  rt.texture.generateMipmaps = false;
  return rt;
}
