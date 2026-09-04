import { readFileSync as readFileSyncNode, existsSync as fsExistsSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

let crcTable = null;
function crc32(buf){
  if (!crcTable){
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++){
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data){
  const t = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  t.copy(out, 4); data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
  return out;
}

/* Minimal deterministic PNG writer: RGBA8, filter 0, no metadata. Input from
   WebGL is bottom-left by default; flipY produces conventional top-left PNG. */
export function encodePngRgba(rgba, width, height, flipY = true){
  if (rgba.length !== width*height*4) throw new Error('RGBA byte count does not match dimensions');
  const rows = Buffer.alloc((width*4 + 1)*height);
  for (let y = 0; y < height; y++){
    const sy = flipY ? height - 1 - y : y;
    const dst = y*(width*4 + 1);
    rows[dst] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + sy*width*4, width*4).copy(rows, dst + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level:9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const srgbToLinear = x => {
  x /= 255;
  return x <= 0.04045 ? x/12.92 : Math.pow((x + 0.055)/1.055, 2.4);
};
function rgbToLab(r, g, b){
  r = srgbToLinear(r); g = srgbToLinear(g); b = srgbToLinear(b);
  const x = (0.4124564*r + 0.3575761*g + 0.1804375*b)/0.95047;
  const y = (0.2126729*r + 0.7151522*g + 0.0721750*b);
  const z = (0.0193339*r + 0.1191920*g + 0.9503041*b)/1.08883;
  const f = t => t > 216/24389 ? Math.cbrt(t) : (24389/27*t + 16)/116;
  return [116*f(y)-16, 500*(f(x)-f(y)), 200*(f(y)-f(z))];
}
const deg = x => x*180/Math.PI;
const rad = x => x*Math.PI/180;

/* CIEDE2000, Sharma et al. 2005. */
export function deltaE2000(lab1, lab2){
  const [L1,a1,b1] = lab1, [L2,a2,b2] = lab2;
  const C1 = Math.hypot(a1,b1), C2 = Math.hypot(a2,b2), Cb = (C1+C2)/2;
  const G = 0.5*(1-Math.sqrt(Math.pow(Cb,7)/(Math.pow(Cb,7)+Math.pow(25,7))));
  const ap1=(1+G)*a1, ap2=(1+G)*a2;
  const cp1=Math.hypot(ap1,b1), cp2=Math.hypot(ap2,b2);
  const hp = (a,b) => { let h=deg(Math.atan2(b,a)); return h<0?h+360:h; };
  const h1=hp(ap1,b1), h2=hp(ap2,b2);
  const dL=L2-L1, dC=cp2-cp1;
  let dh;
  if (cp1*cp2 === 0) dh=0;
  else if (Math.abs(h2-h1)<=180) dh=h2-h1;
  else dh=h2-h1>180 ? h2-h1-360 : h2-h1+360;
  const dH=2*Math.sqrt(cp1*cp2)*Math.sin(rad(dh/2));
  const Lb=(L1+L2)/2, cpb=(cp1+cp2)/2;
  let hb;
  if (cp1*cp2===0) hb=h1+h2;
  else if (Math.abs(h1-h2)<=180) hb=(h1+h2)/2;
  else hb=(h1+h2<360) ? (h1+h2+360)/2 : (h1+h2-360)/2;
  const T=1-0.17*Math.cos(rad(hb-30))+0.24*Math.cos(rad(2*hb))
    +0.32*Math.cos(rad(3*hb+6))-0.20*Math.cos(rad(4*hb-63));
  const Sl=1+0.015*(Lb-50)*(Lb-50)/Math.sqrt(20+(Lb-50)*(Lb-50));
  const Sc=1+0.045*cpb, Sh=1+0.015*cpb*T;
  const Rt=-2*Math.sqrt(Math.pow(cpb,7)/(Math.pow(cpb,7)+Math.pow(25,7)))
    *Math.sin(rad(60*Math.exp(-Math.pow((hb-275)/25,2))));
  const x=dL/Sl, y=dC/Sc, z=dH/Sh;
  return Math.sqrt(x*x+y*y+z*z+Rt*y*z);
}
const percentile = (a,p) => {
  const s=[...a].sort((x,y)=>x-y);
  return s[Math.min(s.length-1,Math.floor((s.length-1)*p))];
};

function blockSsim(a,b,width,height){
  const C1=Math.pow(0.01*255,2), C2=Math.pow(0.03*255,2);
  let sum=0, blocks=0;
  for(let y0=0;y0<height;y0+=8) for(let x0=0;x0<width;x0+=8){
    let ma=0,mb=0,n=0;
    const vals=[];
    for(let y=y0;y<Math.min(height,y0+8);y++) for(let x=x0;x<Math.min(width,x0+8);x++){
      const i=(y*width+x)*4;
      const ya=.2126*a[i]+.7152*a[i+1]+.0722*a[i+2];
      const yb=.2126*b[i]+.7152*b[i+1]+.0722*b[i+2];
      vals.push([ya,yb]);ma+=ya;mb+=yb;n++;
    }
    ma/=n;mb/=n;
    let va=0,vb=0,cov=0;
    for(const [x,y] of vals){va+=(x-ma)*(x-ma);vb+=(y-mb)*(y-mb);cov+=(x-ma)*(y-mb);}
    const den=Math.max(1,n-1);va/=den;vb/=den;cov/=den;
    sum+=((2*ma*mb+C1)*(2*cov+C2))/((ma*ma+mb*mb+C1)*(va+vb+C2));blocks++;
  }
  return sum/blocks;
}

export function compareRgba(a,b,width,height){
  if(a.length!==b.length||a.length!==width*height*4) throw new Error('Image dimensions differ');
  let sq=0,maxAbs=0;
  const de=[], diff=new Uint8Array(a.length);
  for(let i=0;i<a.length;i+=4){
    let md=0;
    for(let c=0;c<3;c++){
      const d=Math.abs(a[i+c]-b[i+c]);sq+=d*d;maxAbs=Math.max(maxAbs,d);md=Math.max(md,d);
      diff[i+c]=Math.min(255,d*4);
    }
    diff[i+3]=255;
    de.push(deltaE2000(rgbToLab(a[i],a[i+1],a[i+2]),rgbToLab(b[i],b[i+1],b[i+2])));
  }
  return {
    width,height,
    rmse:Math.sqrt(sq/(width*height*3))/255,
    maxAbs:maxAbs/255,
    meanDeltaE:de.reduce((x,y)=>x+y,0)/de.length,
    p95DeltaE:percentile(de,.95), p99DeltaE:percentile(de,.99),
    ssim:blockSsim(a,b,width,height),
    diff
  };
}

/* Minimal PNG reader, the exact inverse of encodePngRgba above.

   Golden baselines are stored as PNG rather than raw .rgba because a raw
   640x360 RGBA buffer is 921,600 bytes that git cannot delta-compress —
   four scenes cost ~4.8 MB of permanently incompressible history, and every
   re-promotion adds another full copy. The PNG of the same frame is ~275 kB
   and is what a reviewer can actually look at in the diff.  (Adopted from
   arena/01a068a8 df69e5b.)

   Only the subset this project writes is supported: 8-bit RGBA, no
   interlace, filter type 0 on every row. Anything else throws rather than
   silently returning wrong pixels. */
export function decodePngRgba(buf){
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47)
    throw new Error('not a PNG');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length){
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR'){
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6)
    throw new Error(`unsupported PNG (bitDepth ${bitDepth}, colorType ${colorType}); expected 8-bit RGBA`);
  if (interlace !== 0) throw new Error('interlaced PNG is not supported');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width*4;
  const out = new Uint8Array(width*height*4);
  for (let y = 0; y < height; y++){
    const filter = raw[y*(stride + 1)];
    if (filter !== 0)
      throw new Error(`unsupported PNG row filter ${filter}; encodePngRgba only writes 0`);
    const src = y*(stride + 1) + 1;
    out.set(raw.subarray(src, src + stride), y*stride);
  }
  return { data: out, width, height };
}

/* Read a golden baseline, accepting either the compressed PNG (preferred,
   committed) or a legacy raw .rgba dump. Returns bottom-left order to match
   what pxprobe captures straight from WebGL. */
export function readGoldenRgba(pathNoExt){
  const png = pathNoExt + '.ldr.png';
  const rgba = pathNoExt + '.ldr.rgba';
  if (fsExistsSync(png)){
    const { data, width, height } = decodePngRgba(readFileSyncNode(png));
    /* encodePngRgba flipped bottom-left -> top-left; undo that so the
       comparison happens in capture order. */
    const out = new Uint8Array(data.length);
    const stride = width*4;
    for (let y = 0; y < height; y++)
      out.set(data.subarray(y*stride, y*stride + stride), (height - 1 - y)*stride);
    return { data: out, width, height };
  }
  const b = readFileSyncNode(rgba);
  return { data: new Uint8Array(b.buffer, b.byteOffset, b.byteLength), width: 0, height: 0 };
}
