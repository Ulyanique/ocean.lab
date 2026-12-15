/* ══════════════════════════════════════════════════════════════════════
   RENDERER, FLEXIBLE CAMERA CONTROLLER, PASS HELPERS, RT FACTORIES
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { C, REPRO_MODE } from './config.js';
import { shaderWatch } from './app/shaderWatch.js';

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
/* Extensions are *advertised* by nearly every WebGL2 driver, but on a
   subset of hardware (software renderers, VMs, remote/headless GL, some
   integrated GPUs and buggy drivers) float color attachments silently
   fail: the framebuffer reports complete-ish, yet every draw/clear into a
   RGBA16F/32F texture is discarded and reads back black — the whole HDR
   pipeline then renders a black screen. The presence of the extension is
   therefore NOT sufficient; we verify that a float target actually holds
   a rendered value, and fall back to an LDR (UNSIGNED_BYTE) pipeline if
   neither half- nor full-float attachments are usable. */
gl.getExtension('EXT_color_buffer_float');
gl.getExtension('EXT_color_buffer_half_float');
gl.getExtension('OES_texture_float_linear');
gl.getExtension('EXT_float_blend');

/* Capability probe, run on an ISOLATED throwaway WebGL context (its own
   detached canvas + renderer). Probing on the live renderer desyncs
   three's internal GL state (program/VAO/FBO caches) and black-screens
   the first frame; a separate context cannot touch the main renderer, and
   reports the same answer because the GL backend is identical. We render a
   bright clear colour into a float target, blit it with a fullscreen quad
   into an RGBA8 target, then read THAT back as UBYTE (reading UBYTE out of
   a float attachment is an INVALID format/type combination in WebGL2 and
   would error even on good GPUs). If the float path silently discards
   draws, the RGBA8 copy is black and the probe fails. */
function probeFloatRenderable(rtType){
  let probe = null;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    probe = new THREE.WebGLRenderer({ canvas: c, antialias: false, alpha: false,
      powerPreference: 'high-performance', stencil: false });
    if (!probe.capabilities.isWebGL2) return false;
    const pgl = probe.getContext();
    pgl.getExtension('EXT_color_buffer_float');
    pgl.getExtension('EXT_color_buffer_half_float');

    const fRT = new THREE.WebGLRenderTarget(4, 4, {
      type: rtType, format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false
    });
    const uRT = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false
    });
    probe.setRenderTarget(fRT);
    probe.setClearColor(new THREE.Color(0.75, 0.25, 0.5), 1);
    probe.clear(true, false, false);

    const blitMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
      vertexShader:
        'in vec3 position; out vec2 vUv;\n' +
        'void main(){ vUv = position.xy*0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader:
        'precision highp float;\n' +
        'in vec2 vUv; uniform sampler2D s; out vec4 o;\n' +
        'void main(){ o = texture(s, vUv); }',
      uniforms: { s: { value: fRT.texture } }
    });
    const blitGeo = new THREE.PlaneGeometry(2, 2);
    const blitScn = new THREE.Scene();
    blitScn.add(new THREE.Mesh(blitGeo, blitMat));
    probe.setRenderTarget(uRT);
    probe.render(blitScn, new THREE.Camera());

    const buf = new Uint8Array(4 * 4 * 4);
    probe.readRenderTargetPixels(uRT, 0, 0, 4, 4, buf);
    blitGeo.dispose(); blitMat.dispose(); fRT.dispose(); uRT.dispose();
    /* expect ~(191, 64, 128); a silently-discarded float path reads black */
    return buf[0] > 120 && buf[0] < 230 && buf[1] > 20 && buf[1] < 110 &&
           buf[2] > 80 && buf[2] < 180;
  } catch (_) {
    return false;
  } finally {
    if (probe) probe.dispose();
  }
}

/* CAPS: which renderable texture precision the GL backend truly supports */
export const CAPS = {
  f32: probeFloatRenderable(THREE.FloatType),
  f16: probeFloatRenderable(THREE.HalfFloatType)
};
/* HDR pipeline needs at least one working float color attachment */
export const HDR = CAPS.f16 || CAPS.f32;
/* texture type chosen per use */
export const COLOR_RT_TYPE = CAPS.f16 ? THREE.HalfFloatType
                          : CAPS.f32 ? THREE.FloatType
                          : THREE.UnsignedByteType;       // LDR fallback
export const SIM_RT_TYPE  = CAPS.f32 ? THREE.FloatType
                          : CAPS.f16 ? THREE.HalfFloatType
                          : THREE.UnsignedByteType;
if (!HDR) console.warn('[ocean.lab] float render targets are not functional on this ' +
  'GL backend (' + gl.getParameter(gl.RENDERER) + '); falling back to an LDR pipeline.');

/* WebGL context loss: GPU resets (driver update, OOM, tab backgrounding
   on mobile) silently kill the canvas. Show a banner and auto-reload
   when the context returns — all state lives in localStorage anyway. */
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  const d = document.createElement('div');
  d.id = 'ctxlost';
  d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;' +
    'justify-content:center;background:#04070c;color:#9fb6c8;z-index:99;' +
    'font:15px/1.6 system-ui,sans-serif;text-align:center';
  d.innerHTML = REPRO_MODE
    ? 'Графический контекст потерян (GPU-сброс).'
    : 'Графический контекст потерян (GPU-сброс).<br>Перезапуск…';
  document.body.appendChild(d);
  /* Reference mode must NOT reload: the measurement harness drives the page
     over CDP, and a navigation destroys its execution context — the tool
     then dies with an opaque "Execution context was destroyed" instead of
     reporting the real cause (a lost GPU context, e.g. SwiftShader OOM).
     Record the loss so status() can surface it as a normal error. */
  if (REPRO_MODE) window.__OCEAN_CONTEXT_LOST__ = 'WebGL context lost (GPU reset)';
  else setTimeout(() => location.reload(), 1200);
});
canvas.addEventListener('webglcontextrestored', () => { if (!REPRO_MODE) location.reload(); });

/* a failing shader program would otherwise cost a silent black screen —
   funnel the GLSL info log into the HUD watchdog instead */
renderer.debug.onShaderError = (gl, program, vs, fs) => shaderWatch.onShaderError(gl, program, vs, fs);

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

export const camera = new THREE.PerspectiveCamera(C.fov, viewSize().w / viewSize().h, 0.25, 40000);
camera.position.set(-95, 16.0, 585);

/* ══════════════════════════════════════════════════════════════════════
   CAMERA CONTROLLER — fly / orbit, inertia, boost, collision, touch
   ══════════════════════════════════════════════════════════════════════ */
export const ctl = {
  yaw: Math.PI + 0.16, pitch: -0.055,
  // smoothed values actually applied to the camera (inertia)
  sYaw: Math.PI + 0.16, sPitch: -0.055,
  vel: new THREE.Vector3(),           // smoothed velocity for fly inertia
  keys: Object.create(null),
  drag: false, lx: 0, ly: 0, lookYaw: 0, lookPitch: 0, moved: 0,
  orbitTarget: new THREE.Vector3(0, 0, 500),
  paused: false
};

/* callbacks installed by main */
export let onSplash = null;
export function setSplashHandler(fn){ onSplash = fn; }
let lastTap = 0;

/* pinch state for touch orbit-zoom / fly-speed */
const touches = new Map();
let pinchD0 = 0;

canvas.addEventListener('pointerdown', e => {
  ctl.drag = true; ctl.lx = e.clientX; ctl.ly = e.clientY; ctl.moved = 0;
  canvas.setPointerCapture(e.pointerId);
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2){
    const [a, b] = [...touches.values()];
    pinchD0 = Math.hypot(a.x - b.x, a.y - b.y);
  }
});
canvas.addEventListener('pointerup', e => {
  ctl.drag = false;
  touches.delete(e.pointerId);
  try{ canvas.releasePointerCapture(e.pointerId); }catch(_){}
  if (ctl.moved < 6){
    const now = performance.now();
    if (now - lastTap < 340 && onSplash) onSplash(e.clientX, e.clientY);
    lastTap = now;
  }
});
canvas.addEventListener('pointercancel', e => { touches.delete(e.pointerId); ctl.drag = false; });
canvas.addEventListener('pointermove', e => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2){
    const [a, b] = [...touches.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchD0 > 0){
      const r = d / pinchD0;
      if (C.mode === 'orbit') C.orbitDist = Math.max(C.orbitMinD, Math.min(C.orbitMaxD, C.orbitDist / r));
      else C.speed = Math.max(1.5, Math.min(900, C.speed * r));
      pinchD0 = d;
    }
    return;
  }
  if (!ctl.drag) return;
  const sx = 0.0026 * C.sensitivity, sy = 0.0026 * C.sensitivity * (C.invertY ? -1 : 1);
  ctl.moved += Math.abs(e.clientX - ctl.lx) + Math.abs(e.clientY - ctl.ly);
  ctl.yaw   -= (e.clientX - ctl.lx) * sx;
  ctl.pitch -= (e.clientY - ctl.ly) * sy;
  ctl.pitch  = Math.max(-1.5533, Math.min(1.5533, ctl.pitch));
  ctl.lx = e.clientX; ctl.ly = e.clientY;
});
canvas.addEventListener('wheel', e => {
  if (C.mode === 'orbit'){
    C.orbitDist = Math.max(C.orbitMinD, Math.min(C.orbitMaxD, C.orbitDist * Math.exp(e.deltaY * 0.0011)));
  } else {
    C.speed = Math.max(1.5, Math.min(900, C.speed * Math.exp(-e.deltaY * 0.0011)));
  }
  e.preventDefault();
}, { passive: false });

export const hotkeys = {};          // code → fn, installed by main/ui
addEventListener('keydown', e => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  ctl.keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
  if (hotkeys[e.code]) hotkeys[e.code]();
});
addEventListener('keyup',   e => { ctl.keys[e.code] = false; });
addEventListener('blur',    () => { ctl.keys = Object.create(null); ctl.drag = false; ctl.lookYaw = 0; ctl.lookPitch = 0; });

/* panel chip */
{
  const menuBtn = document.getElementById('chip-menu');
  menuBtn.addEventListener('click', () => {
    const open = !document.body.classList.contains('panel-open');
    document.body.classList.toggle('panel-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  });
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
const _e = new THREE.Euler(0, 0, 0, 'YXZ');

/* exponential smoothing factor for time-constant tau */
const smooth = (tau, dt) => tau <= 0.0001 ? 1 : 1 - Math.exp(-dt / tau);

export function updateCamera(dt, waterY){
  if (ctl.lookYaw) ctl.yaw += ctl.lookYaw * dt * 1.55 * C.sensitivity;
  if (ctl.lookPitch){
    ctl.pitch += ctl.lookPitch * dt * 1.25 * C.sensitivity;
    ctl.pitch = Math.max(-1.5533, Math.min(1.5533, ctl.pitch));
  }

  /* inertial look smoothing */
  const kLook = smooth(C.inertia, dt);
  ctl.sYaw   += (ctl.yaw   - ctl.sYaw)   * kLook;
  ctl.sPitch += (ctl.pitch - ctl.sPitch) * kLook;

  if (camera.fov !== C.fov){ camera.fov = C.fov; camera.updateProjectionMatrix(); }

  if (C.mode === 'orbit'){
    /* orbit: camera circles orbitTarget at orbitDist */
    const cy = Math.cos(ctl.sPitch), sy = Math.sin(ctl.sPitch);
    camera.position.set(
      ctl.orbitTarget.x + C.orbitDist * cy * Math.sin(ctl.sYaw),
      ctl.orbitTarget.y + C.orbitDist * -sy,
      ctl.orbitTarget.z + C.orbitDist * cy * Math.cos(ctl.sYaw)
    );
    if (waterY != null){
      /* soft near-surface band: crossing the waterline while orbiting used
         to flicker the under/over state every wave; hold the camera just
         outside the band unless it is clearly diving (target underwater) */
      if (C.collide && ctl.orbitTarget.y > waterY - 0.5){
        const minY = waterY + 0.55;
        if (camera.position.y < minY && camera.position.y > waterY - 3.0)
          camera.position.y += (minY - camera.position.y) * Math.min(1, dt * 8);
      }
      camera.position.y = Math.max(camera.position.y, waterY - 200);
    }
    camera.lookAt(ctl.orbitTarget);
    /* WASD pans the orbit target on the horizontal plane */
    const k = ctl.keys;
    _fwd.set(Math.sin(ctl.sYaw), 0, Math.cos(ctl.sYaw)).multiplyScalar(-1);
    _rgt.set(_fwd.z, 0, -_fwd.x).multiplyScalar(-1);
    _mv.set(0, 0, 0);
    if (k.KeyW || k.KeyZ || k.ArrowUp)    _mv.add(_fwd);
    if (k.KeyS || k.ArrowDown)            _mv.sub(_fwd);
    if (k.KeyD || k.ArrowRight)           _mv.add(_rgt);
    if (k.KeyA || k.KeyQ || k.ArrowLeft)  _mv.sub(_rgt);
    if (k.Space)                          _mv.y += 1;
    if (k.ControlLeft || k.KeyC)          _mv.y -= 1;
    if (_mv.lengthSq() > 0)
      ctl.orbitTarget.addScaledVector(_mv.normalize(), C.speed * dt * (ctl.keys.ShiftLeft ? C.boost : 1));
  } else {
    /* fly: quaternion from smoothed yaw/pitch, velocity with inertia */
    _e.set(ctl.sPitch, ctl.sYaw, 0);
    camera.quaternion.setFromEuler(_e);
    const k = ctl.keys;
    _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    _rgt.set(1, 0,  0).applyQuaternion(camera.quaternion);
    _mv.set(0, 0, 0);
    if (k.KeyW || k.KeyZ || k.ArrowUp)    _mv.add(_fwd);
    if (k.KeyS || k.ArrowDown)            _mv.sub(_fwd);
    if (k.KeyD || k.ArrowRight)           _mv.add(_rgt);
    if (k.KeyA || k.KeyQ || k.ArrowLeft)  _mv.sub(_rgt);
    if (k.Space)                          _mv.y += 1;
    if (k.ControlLeft || k.KeyC)          _mv.y -= 1;
    const target = _mv.lengthSq() > 0
      ? _mv.normalize().multiplyScalar(C.speed * (k.ShiftLeft ? C.boost : 1))
      : _mv.set(0, 0, 0);
    const kv = smooth(Math.max(C.inertia, 0.001) * 1.6, dt);
    ctl.vel.lerp(target, kv);
    camera.position.addScaledVector(ctl.vel, dt);

    /* soft water-surface collision: hold the camera just above the waves
       unless the user is actively diving (holding descend) */
    if (C.collide && waterY != null){
      const diving = k.ControlLeft || k.KeyC;
      const minY = waterY + 0.55;
      if (!diving && camera.position.y < minY && camera.position.y > waterY - 3.0)
        camera.position.y += (minY - camera.position.y) * Math.min(1, dt * 8);
    }
  }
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
    to(target, activeCubeFace = 0, activeMipmapLevel = 0){
      renderer.setRenderTarget(target, activeCubeFace, activeMipmapLevel);
      renderer.render(scn, quadCam);
    }
  };
}

/* ── render target factories ─────────────────────────────────────────── */
export function rtRaw(w, h, count){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: SIM_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: false, stencilBuffer: false, count: count || 1, generateMipmaps: false
  });
  rt.textures.forEach(t => { t.generateMipmaps = false;
    t.minFilter = THREE.NearestFilter; t.magFilter = THREE.NearestFilter; });
  return rt;
}
export function rtSmooth(w, h, count){
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: COLOR_RT_TYPE, format: THREE.RGBAFormat,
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
    type: COLOR_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: !!withDepth, stencilBuffer: false, generateMipmaps: false
  };
  if (withDepth) o.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  const rt = new THREE.WebGLRenderTarget(w, h, o);
  rt.texture.generateMipmaps = false;
  return rt;
}
