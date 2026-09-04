#!/usr/bin/env node
/* crop + integer upscale a pxprobe .ldr.rgba (bottom-up rows) to PNG
   usage: node tools/crop.mjs <scene.ldr.rgba> x0 y0 w h scale out.png [W H] */
import fs from 'node:fs';
import { encodePngRgba } from './lib/image.mjs';
const [,, src, x0, y0, cw, ch, scale, out, w, h] = process.argv;
const W = +(w || 640), H = +(h || 360); const buf = fs.readFileSync(src);
const X0 = +x0, Y0 = +y0, CW = +cw, CH = +ch, S = +scale;
const o = new Uint8Array(CW*S*CH*S*4);
for (let y = 0; y < CH*S; y++) for (let x = 0; x < CW*S; x++){
  const sx = X0 + Math.floor(x/S), sy = Y0 + Math.floor(y/S);
  const si = ((H - 1 - sy)*W + sx)*4, di = (y*CW*S + x)*4;
  o[di] = buf[si]; o[di+1] = buf[si+1]; o[di+2] = buf[si+2]; o[di+3] = 255;
}
fs.writeFileSync(out, encodePngRgba(o, CW*S, CH*S, false));
