/* ══════════════════════════════════════════════════════════════════════
   DEMO MODE — cinematic autopilot over every feature.
   A timeline of scenes; each scene sets P/F for the look it showcases
   and drives the camera along a smooth eased path (or tracks the boat).
   Any user input exits instantly and restores the previous settings.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { P, F, C, ASTRO } from '../config.js';
import { camera, ctl } from '../gfx.js';
import { boatState } from '../boat.js';
import { SUN } from '../sky.js';
import { terrainHeightAt, terrainSafeBoatRadius } from '../terrain.js';

/* smootherstep: zero velocity AND zero acceleration at both ends */
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

const _pos = new THREE.Vector3(), _look = new THREE.Vector3();

/* ── the timeline ─────────────────────────────────────────────────────
   set  — parameter overrides applied at scene entry
   cam(e, out) — fills out.pos / out.look for eased progress e ∈ [0,1] */
const SCENES = [
  {
    title: 'Рассвет над океаном', dur: 14, fov: 52,
    set: { P: { windSpeed: 10.5, fetch: 230, swellHs: 1.1, swellPeriod: 11, choppiness: 1.3,
                sunElev: 4.5, sunAzim: 118, turbidity: 3.4, cloudCover: 0.42,
                exposure: 0.90, rain: 0, nightAmount: 1.0 } },
    cam(e, o){
      o.pos.set(lerp(1500, 720, e), lerp(22, 11, e), lerp(950, 430, e));
      o.look.set(0, lerp(30, 14, e), 0);
    }
  },
  {
    title: 'Остров, прибой и птицы', dur: 14, fov: 55,
    set: { P: { windSpeed: 6.5, fetch: 120, swellHs: 0.6, swellPeriod: 13, choppiness: 1.05,
                sunElev: 48, sunAzim: 150, turbidity: 2.2, cloudCover: 0.18,
                exposure: 0.82, surf: 1.3 },
           F: { island: true, birds: true } },
    cam(e, o){
      const a = lerp(-0.5, 0.75, e);              // sweep along the shore
      const r = lerp(360, 240, e);
      o.pos.set(Math.cos(a) * r, lerp(26, 9, e), Math.sin(a) * r);
      o.look.set(0, 4, 0);
    }
  },
  {
    title: 'Катер и след Кельвина', dur: 16, fov: 48,
    set: { P: { windSpeed: 9, sunElev: 38, sunAzim: 140, cloudCover: 0.3,
                boatSpeed: 13, wakeAmp: 1.4, sprayAmount: 1.3, exposure: 0.84 },
           F: { boat: true, spray: true } },
    cam(e, o){
      /* track the moving boat: swing from high astern to a low side chase */
      const bx = boatState.x, bz = boatState.z, fx = boatState.fx, fz = boatState.fz;
      const back = lerp(70, 26, e), side = lerp(6, 30, e), h = lerp(26, 5, e);
      o.pos.set(bx - fx * back - fz * side, h, bz - fz * back + fx * side);
      o.look.set(bx + fx * 10, 1.5, bz + fz * 10);
    }
  },
  {
    title: 'Муссон и радуга', dur: 14, fov: 60,
    set: { P: { windSpeed: 15, fetch: 320, choppiness: 1.5, swellHs: 1.4, swellPeriod: 10,
                rain: 8, airTemp: 27, rainbowGain: 1.3, sunElev: 35, sunAzim: 140, /* 8 mm/h moderate shower: where real bows are brightest */
                turbidity: 5.0, cloudCover: 0.55, exposure: 0.78 } },
    cam(e, o){
      o.pos.set(lerp(420, 380, e), lerp(14, 20, e), lerp(-160, -60, e));
      /* look at the anti-solar point — where the bow lives */
      o.look.copy(o.pos).addScaledVector(
        _tmp.set(-SUN.trueDir.x, 0.28 - SUN.trueDir.y * 0.5, -SUN.trueDir.z).normalize(), 300);
    }
  },
  {
    title: 'Погружение', dur: 12, fov: 62, underwater: true,
    set: { P: { windSpeed: 6.5, rain: 0, sunElev: 50, sunAzim: 150, cloudCover: 0.15,
                exposure: 0.84, clarity: 1.6 },
           F: { godRays: true } },
    cam(e, o){
      /* Dive outside the outermost computed reef for every island seed/type. */
      const r = terrainSafeBoatRadius() + 170;
      o.pos.set(lerp(r + 70, r, e), lerp(6, -7, e), lerp(90, 150, e));
      o.look.copy(o.pos).add(_tmp.set(-150, lerp(-2, -4, e), -35));
    }
  },
  {
    title: 'Всплытие', dur: 9, fov: 58, underwater: true,
    set: {},
    cam(e, o){
      const r = terrainSafeBoatRadius() + 170;
      o.pos.set(lerp(r, r + 30, e), lerp(-6, 7, e), lerp(150, 190, e));
      o.look.copy(o.pos).addScaledVector(
        _tmp.set(SUN.trueDir.x, lerp(0.25, -0.03, e), SUN.trueDir.z).normalize(), 300);
    }
  },
  {
    title: 'Закат: Пояс Венеры', dur: 13, fov: 52,
    set: { P: { windSpeed: 8, sunElev: -3.5, sunAzim: 128, turbidity: 3.0, rayleigh: 2.4,
                cloudCover: 0.22, exposure: 0.92 } },
    cam(e, o){
      o.pos.set(lerp(500, 430, e), lerp(10, 16, e), lerp(500, 380, e));
      /* pan from the sunset across to the rising Earth-shadow side */
      const d = _tmp.set(SUN.trueDir.x, 0.06, SUN.trueDir.z).normalize();
      const k = lerp(1.0, -0.85, e);                 // solar → anti-solar
      o.look.copy(o.pos).addScaledVector(_tmp2.set(d.x * k - d.z * (1 - Math.abs(k)) * 0.6,
        0.05 + 0.10 * Math.sin(e * Math.PI), d.z * k + d.x * (1 - Math.abs(k)) * 0.6).normalize(), 300);
    }
  },
  {
    title: 'Лунная ночь', dur: 16, fov: 58,
    set: { P: { windSpeed: 7.5, sunElev: -12, sunAzim: 128, moonPhase: 1.0, nightAmount: 1.0,
                cloudCover: 0.30, exposure: 0.95, glitter: 1.4, rain: 0 },
           F: { starsCat: true } },
    cam(e, o){
      o.pos.set(lerp(430, 300, e), lerp(9, 14, e), lerp(380, 520, e));
      /* slow tilt from the moon glitter path up into the stars */
      const d = _tmp.set(SUN.dir.x, lerp(0.02, 0.55, e), SUN.dir.z).normalize();
      o.look.copy(o.pos).addScaledVector(d, 300);
    }
  }
];
const _tmp = new THREE.Vector3(), _tmp2 = new THREE.Vector3();
const _camEuler = new THREE.Euler();

/* ── state ────────────────────────────────────────────────────────────── */
let active = false, sceneIdx = 0, sceneT = 0, snapshot = null, hooks = null;
let cap = null, capTimer = 0;

export function demoActive(){ return active; }

/* Exported for the harness and for any future preview spline. */
export function enforceDemoTerrainClearance(pos, look, underwater = false){
  if (F.island){
    const floor = terrainHeightAt(pos.x, pos.z);
    const minY = underwater ? floor + 2.5 : Math.max(1.2, floor + 4.0);
    if (pos.y < minY) pos.y = minY;
    const lookFloor = terrainHeightAt(look.x, look.z);
    look.y = Math.max(look.y, lookFloor + (underwater ? 1.0 : 1.8));
  } else if (!underwater){
    pos.y = Math.max(pos.y, 1.2);
  }
  return pos;
}

function caption(text){
  if (!cap){
    cap = document.createElement('div');
    cap.style.cssText = 'position:fixed;left:50%;bottom:9%;transform:translateX(-50%);' +
      'font:300 22px/1.4 system-ui,sans-serif;color:#fff;text-shadow:0 1px 12px rgba(0,0,0,0.8);' +
      'letter-spacing:0.12em;pointer-events:none;z-index:40;opacity:0;transition:opacity 1.2s';
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:11px;opacity:0.55;text-align:center;letter-spacing:0.2em;margin-top:6px';
    sub.textContent = 'ДВИЖЕНИЕ ИЛИ МЫШЬ — ВЫХОД';
    cap.appendChild(document.createTextNode(''));
    cap.appendChild(sub);
    document.body.appendChild(cap);
  }
  cap.firstChild.textContent = text;
  cap.style.opacity = '1';
  capTimer = 4;
}

function applyScene(s){
  if (s.set.P) Object.assign(P, s.set.P);
  if (s.set.F) Object.assign(F, s.set.F);
  if (hooks){ hooks.markDirty(); hooks.syncScene(); hooks.refreshUI(); }
  caption(s.title);
}

export function startDemo(h){
  if (active) return;
  hooks = h;
  snapshot = {
    P: JSON.parse(JSON.stringify(P)), F: { ...F },
    astro: ASTRO.enabled, mode: C.mode, fov: C.fov,
    pos: camera.position.clone(), yaw: ctl.yaw, pitch: ctl.pitch,
    orbitTarget: ctl.orbitTarget.clone()
  };
  ASTRO.enabled = false;              // the demo drives the sun itself
  C.mode = 'fly';
  active = true; sceneIdx = 0; sceneT = 0;
  applyScene(SCENES[0]);
}

export function stopDemo(){
  if (!active) return;
  active = false;
  if (cap) cap.style.opacity = '0';
  /* restore everything the demo touched */
  Object.assign(P, snapshot.P); Object.assign(F, snapshot.F);
  ASTRO.enabled = snapshot.astro; C.mode = snapshot.mode; C.fov = snapshot.fov;
  camera.position.copy(snapshot.pos);
  ctl.orbitTarget.copy(snapshot.orbitTarget);
  ctl.yaw = ctl.sYaw = snapshot.yaw; ctl.pitch = ctl.sPitch = snapshot.pitch;
  ctl.vel.set(0, 0, 0);
  if (hooks){ hooks.markDirty(); hooks.syncScene(); hooks.refreshUI(); }
}

/* drive the camera; call AFTER updateCamera so the override wins */
export function updateDemo(dt){
  if (!active) return;
  const s = SCENES[sceneIdx];
  sceneT += dt;
  if (capTimer > 0 && (capTimer -= dt) <= 0 && cap) cap.style.opacity = '0';
  if (sceneT >= s.dur){
    sceneIdx = (sceneIdx + 1) % SCENES.length;
    sceneT = 0;
    applyScene(SCENES[sceneIdx]);
  }
  const sc = SCENES[sceneIdx];
  const e = ease(Math.min(sceneT / sc.dur, 1));
  sc.cam(e, { pos: _pos, look: _look });
  /* Procedural terrain changes by seed/type, so fixed cinematic splines
     cannot assume a particular hill.  Clamp against the actual CPU
     heightfield.  Underwater shots keep water crossing but still stay at
     least 2.5 m above the seabed. */
  enforceDemoTerrainClearance(_pos, _look, !!sc.underwater);
  /* gentle FOV glide toward the scene's lens */
  C.fov += (sc.fov - C.fov) * Math.min(1, dt * 1.2);
  camera.fov = C.fov; camera.updateProjectionMatrix();
  camera.position.copy(_pos);
  camera.lookAt(_look);
  camera.updateMatrixWorld(true);
  /* keep ctl in sync so exiting never snaps the view */
  _camEuler.setFromQuaternion(camera.quaternion, 'YXZ');
  ctl.yaw = ctl.sYaw = _camEuler.y; ctl.pitch = ctl.sPitch = _camEuler.x;
}
