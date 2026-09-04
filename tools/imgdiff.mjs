#!/usr/bin/env node
/* Perceptual comparison for pxprobe RGBA outputs.
   node tools/imgdiff.mjs before.ldr.rgba after.ldr.rgba --check
*/
import fs from 'node:fs/promises';
import path from 'node:path';
import { compareRgba, encodePngRgba, deltaE2000 } from './lib/image.mjs';

const argv=process.argv.slice(2);
const flags={};const pos=[];
for(let i=0;i<argv.length;i++){
  if(argv[i].startsWith('--')){
    const k=argv[i].slice(2);
    if(i+1<argv.length&&!argv[i+1].startsWith('--'))flags[k]=argv[++i];else flags[k]=true;
  }else pos.push(argv[i]);
}
if(flags['self-test']){
  const w=16,h=16,a=new Uint8Array(w*h*4),b=new Uint8Array(w*h*4);
  for(let i=0;i<a.length;i+=4){a[i]=b[i]=80;a[i+1]=b[i+1]=130;a[i+2]=b[i+2]=190;a[i+3]=b[i+3]=255;}
  const same=compareRgba(a,b,w,h);
  b[0]+=20;const changed=compareRgba(a,b,w,h);
  const deRef=deltaE2000([50,2.6772,-79.7751],[50,0,-82.7485]);
  if(same.rmse!==0||same.ssim<0.999999||changed.rmse<=0||Math.abs(deRef-2.0425)>0.001)
    throw new Error(`imgdiff self-test failed: ${JSON.stringify({same,changed,deRef})}`);
  console.log('imgdiff self-test: pass');
  process.exit(0);
}
if(pos.length<2){
  console.log('imgdiff <before.rgba> <after.rgba> [--width N --height N] [--diff file.png] [--check --rmse .02 --de 2 --ssim .99]');
  process.exit(pos.length?1:0);
}
async function dimensions(file){
  if(flags.width&&flags.height)return {width:+flags.width,height:+flags.height};
  const meta=file.replace(/\.ldr\.rgba$/,'')+'.json';
  const j=JSON.parse(await fs.readFile(meta,'utf8'));
  return {width:j.status.width,height:j.status.height};
}
const dims=await dimensions(pos[0]);
const [aa,bb]=await Promise.all(pos.map(f=>fs.readFile(f)));
const a=new Uint8Array(aa.buffer,aa.byteOffset,aa.byteLength);
const b=new Uint8Array(bb.buffer,bb.byteOffset,bb.byteLength);
const result=compareRgba(a,b,dims.width,dims.height);
const printable={...result};delete printable.diff;
console.log(JSON.stringify(printable,null,2));
const diffPath=flags.diff||path.join(path.dirname(pos[1]),path.basename(pos[1]).replace(/\.rgba$/,'.diff.png'));
await fs.writeFile(diffPath,encodePngRgba(result.diff,dims.width,dims.height,true));
console.log('difference map:',diffPath);
if(flags.check){
  const maxRmse=+(flags.rmse||0.02),maxDe=+(flags.de||2.0),minSsim=+(flags.ssim||0.99);
  if(result.rmse>maxRmse||result.p95DeltaE>maxDe||result.ssim<minSsim){
    console.error(`regression threshold exceeded (RMSE≤${maxRmse}, p95 ΔE≤${maxDe}, SSIM≥${minSsim})`);
    process.exitCode=1;
  }
}
