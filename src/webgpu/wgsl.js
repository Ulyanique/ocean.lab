/* ── WGSL compute sources for the water IFFT (line-by-line port of the
   WebGL2 fragment passes in ocean/fft.js + ocean/spectrum.js) ──────────
   8 floats per pixel = 4 complex channels, EXACTLY the packing of the
   GLSL [ o0=(c0,c1) | o1=(c2,c3) ]  →  [f0..f7]. The butterfly FFTs each
   complex channel independently, so the port is mechanical. */

const PROLOGUE = `
fn cmul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x);
}
const G_ACC: f32 = 9.81;
const SIG_RHO: f32 = 7.4e-5;
fn dispW(k: f32, depth: f32) -> f32 {
  let t = tanh(min(k*depth, 20.0));
  return sqrt((G_ACC*k + SIG_RHO*k*k*k)*t);
}
`;

/* spec: h0(k) → 4 packed complex fields after time evolution (specPass) */
export const WGSL_SPEC = PROLOGUE + `
struct U { n: f32, l: f32, time: f32, depth: f32, h2: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> h0: array<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nx = i32(gid.x);
  let nz = i32(gid.y);
  let N = i32(u.n);
  if (nx >= N || nz >= N) { return; }
  let i = gid.x * u32(N) + gid.y;
  let k = vec2<f32>(f32(nx - N/2), f32(nz - N/2)) * (2.0*PI/u.l);
  let kl = length(k);
  let o = i*8u;
  if (kl < 1e-6) {
    out[o+0u]=0.0; out[o+1u]=0.0; out[o+2u]=0.0; out[o+3u]=0.0;
    out[o+4u]=0.0; out[o+5u]=0.0; out[o+6u]=0.0; out[o+7u]=0.0;
    return;
  }
  let h0c = vec4<f32>(h0[i*4u+0u], h0[i*4u+1u], h0[i*4u+2u], h0[i*4u+3u]);
  let w  = dispW(kl, u.depth);
  let c  = cos(w*u.time);
  let s  = sin(w*u.time);
  let h  = cmul(h0c.xy, vec2<f32>(c, s)) + cmul(h0c.zw, vec2<f32>(c, -s));
  /* Second-order (Stokes) height harmonic h2(k) = (k/2)·h1(k/2)² — line-by-line
     port of the WebGL2 specPass. Only the height + derivatives get it. */
  var h2 = vec2<f32>(0.0);
  if (u.h2 > 0.0) {
    let hid = vec2<i32>(nx/2 + N/4, nz/2 + N/4);
    let hi = (u32(hid.x) * u32(N) + u32(hid.y)) * 4u;
    let hh0 = vec4<f32>(h0[hi+0u], h0[hi+1u], h0[hi+2u], h0[hi+3u]);
    let wh  = dispW(kl*0.5, u.depth);
    let eph = vec2<f32>(cos(wh*u.time), sin(wh*u.time));
    let hh  = cmul(hh0.xy, eph) + cmul(hh0.zw, vec2<f32>(eph.x, -eph.y));
    let fade = smoothstep(0.5, 2.0, kl*0.5*u.depth);
    h2 = u.h2*(kl*0.5)*vec2<f32>(hh.x*hh.x - hh.y*hh.y, 2.0*hh.x*hh.y)*fade;
  }
  let ht = h + h2;
  let kn = k/kl;
  let c0 = cmul(h,  vec2<f32>(kn.y, -kn.x));
  /* Dy + i·dDx/dz — the two halves are independent fields: the height gets
     the 2nd Stokes harmonic (ht), the Jacobian term stays linear (h).
     cmul(ht, ...) would leak h2 into dDx/dz and bias the λmin whitecaps. */
  let kxz = k.x*k.y/kl;
  let c1 = vec2<f32>(ht.x - kxz*h.y, ht.y + kxz*h.x);
  let c2 = cmul(ht, vec2<f32>(-k.y, k.x));
  let c3 = cmul(h,  vec2<f32>(k.x*k.x/kl, k.y*k.y/kl));
  out[o+0u]=c0.x; out[o+1u]=c0.y;
  out[o+2u]=c1.x; out[o+3u]=c1.y;
  out[o+4u]=c2.x; out[o+5u]=c2.y;
  out[o+6u]=c3.x; out[o+7u]=c3.y;
}
`;

/* butterfly: one Cooley-Tukey stage over the 4 complex channels */
export const WGSL_BF = PROLOGUE + `
struct U { n: f32, stage: f32, dir: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read> bf: array<f32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nx = i32(gid.x);
  let nz = i32(gid.y);
  let N = i32(u.n);
  if (nx >= N || nz >= N) { return; }
  let ix = select(u32(nz), u32(nx), u.dir == 0.0);   // dir0: line index = x
  let bfo = (u32(i32(u.stage)) * u32(N) + ix) * 4u;
  let tw = vec2<f32>(bf[bfo+0u], bf[bfo+1u]);
  let z = u32(i32(bf[bfo+2u]));
  let w = u32(i32(bf[bfo+3u]));
  let pa = (u.dir == 0.0) ? (z * u32(N) + u32(nz)) : (u32(nx) * u32(N) + z);
  let pb = (u.dir == 0.0) ? (w * u32(N) + u32(nz)) : (u32(nx) * u32(N) + w);
  let o = gid.x * u32(N) + gid.y;
  for (var cc: u32 = 0u; cc < 4u; cc = cc + 1u) {
    let a0 = vec2<f32>(src[pa*8u + cc*2u],     src[pa*8u + cc*2u + 1u]);
    let b0 = vec2<f32>(src[pb*8u + cc*2u],     src[pb*8u + cc*2u + 1u]);
    let r  = a0 + cmul(tw, b0);
    out[o*8u + cc*2u]     = r.x;
    out[o*8u + cc*2u + 1u] = r.y;
  }
}
`;

/* asm: unpack, normalise (the butterfly IS the unnormalised centred IDFT),
   build the Jacobian → [disp(4) | deriv(4)] (asmPass) */
export const WGSL_ASM = `
struct U { n: f32, chop: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nx = i32(gid.x);
  let nz = i32(gid.y);
  let N = i32(u.n);
  if (nx >= N || nz >= N) { return; }
  let i = gid.x * u32(N) + gid.y;
  let perm = select(-1.0, 1.0, f32(mod(u32(nx+nz), 2u)) < 0.5);
  let lam = u.chop;
  let A0 = src[i*8u+0u]*perm;
  let A1 = src[i*8u+1u]*perm;
  let A2 = src[i*8u+2u]*perm;
  let A3 = src[i*8u+3u]*perm;
  let B0 = src[i*8u+4u]*perm;
  let B1 = src[i*8u+5u]*perm;
  let B2 = src[i*8u+6u]*perm;
  let B3 = src[i*8u+7u]*perm;
  let dxdx = B2*lam;
  let dzdz = B3*lam;
  let dxdz = A3*lam;
  let a = 1.0+dxdx;
  let c = 1.0+dzdz;
  let b = dxdz;
  let lambdaMin = 0.5*(a+c) - sqrt(max(0.25*(a-c)*(a-c) + b*b, 0.0));
  let o = i*8u;
  out[o+0u] = A0*lam;   // Dx
  out[o+1u] = A2;       // height (Dz)
  out[o+2u] = A1*lam;   // Dy
  out[o+3u] = lambdaMin; // min eigenvalue of the displacement Jacobian
  out[o+4u] = B0;       // dDy/dx
  out[o+5u] = B1;       // dDy/dz
  out[o+6u] = dxdx;     // dDx/dx
  out[o+7u] = dzdz;     // dDz/dz
}
`;
