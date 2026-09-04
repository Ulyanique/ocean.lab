#!/usr/bin/env node
/* Deterministic browser reference capture.
   Examples:
     node tools/pxprobe.mjs --scene overcast
     node tools/pxprobe.mjs --all --out tools/probe-out/reference
     node tools/pxprobe.mjs --url http://127.0.0.1:5173 --scene sun-gaze
*/
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import sparticuz, { inflate as inflateChromiumAsset } from '@sparticuz/chromium';
import { REPRO_SCENES, DEFAULT_REPRO_SCENE, DEFAULT_REPRO_FRAME } from '../src/app/reproScenes.js';
import { encodePngRgba } from './lib/image.mjs';

function argsOf(argv){
  const out={};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(!a.startsWith('--')) continue;
    const k=a.slice(2);
    if(i+1<argv.length&&!argv[i+1].startsWith('--')) out[k]=argv[++i]; else out[k]=true;
  }
  return out;
}
const args=argsOf(process.argv.slice(2));
if(args.help){
  console.log('pxprobe [--scene id|--all] [--frame 48] [--seed 1337] [--width 640] [--height 360] [--out dir] [--url base]');
  process.exit(0);
}
const ids=args.all?Object.keys(REPRO_SCENES):[args.scene||DEFAULT_REPRO_SCENE];
for(const id of ids) if(!REPRO_SCENES[id]) throw new Error(`Unknown scene "${id}". Available: ${Object.keys(REPRO_SCENES).join(', ')}`);
const width=Math.max(320,parseInt(args.width||'640',10));
const height=Math.max(180,parseInt(args.height||'360',10));
const frame=Math.max(12,parseInt(args.frame||String(DEFAULT_REPRO_FRAME),10));
const seed=(parseInt(args.seed||'1337',10)>>>0)||1337;
const outDir=path.resolve(args.out||'tools/probe-out/reference');
await fs.mkdir(outDir,{recursive:true});

let server=null;
let base=args.url||'http://127.0.0.1:4174';
async function waitServer(url){
  const until=Date.now()+60_000;
  while(Date.now()<until){
    try{const r=await fetch(url);if(r.ok)return;}catch{}
    await new Promise(r=>setTimeout(r,150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}
if(!args.url){
  const vite=path.resolve('node_modules/vite/bin/vite.js');
  server=spawn(process.execPath,[vite,'--host','127.0.0.1','--port','4174','--strictPort'],{
    cwd:process.cwd(),stdio:['ignore','pipe','pipe']
  });
  let serverErr='';server.stderr.on('data',d=>serverErr+=d);
  server.on('exit',code=>{if(code&&Date.now())console.error(serverErr.trim());});
  await waitServer(base);
}

async function launchBrowser(){
  try{
    return await chromium.launch({headless:true,args:['--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader'],timeout:30_000});
  }catch(first){
    const exe=await sparticuz.executablePath();
    /* Arena/Ubuntu is not detected as AWS Linux, so Sparticuz does not
       automatically unpack its bundled NSS/NSPR libraries. Inflate them
       explicitly when the host lacks a system Chromium. */
    if(!fss.existsSync('/tmp/al2023/lib/libnspr4.so'))
      await inflateChromiumAsset(path.resolve('node_modules/@sparticuz/chromium/bin/al2023.tar.br'));
    const libCandidates=['/tmp/al2023/lib','/tmp/al2023-inspect/lib','/tmp'];
    const env={...process.env,
      LD_LIBRARY_PATH:libCandidates.filter(x=>fss.existsSync(x)).concat(process.env.LD_LIBRARY_PATH||[]).join(':'),
      FONTCONFIG_PATH:process.env.FONTCONFIG_PATH||'/tmp/fonts'};
    const launchArgs=sparticuz.args
      .filter(a=>!a.startsWith('--single-process')&&!a.startsWith('--headless')&&!a.startsWith('--in-process-gpu'))
      .concat(['--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']);
    try{return await chromium.launch({headless:true,executablePath:exe,args:launchArgs,env,timeout:60_000});}
    catch(second){throw new Error(`No Chromium available. Playwright: ${first.message}; Sparticuz: ${second.message}`);}
  }
}

function rawToVisual(kind,buf,w,h){
  const out=new Uint8Array(w*h*4);
  if(kind==='ldr')return new Uint8Array(buf.buffer,buf.byteOffset,buf.byteLength);
  for(let i=0;i<w*h;i++){
    const j=i*4;
    let r=buf[j],g=buf[j+1],b=buf[j+2],a=1;
    if(kind==='depth'){r=g=b=Math.max(0,Math.min(1,buf[j+2]));}
    else if(kind==='hdr'||kind==='cloud'){
      r=r/(1+Math.max(0,r));g=g/(1+Math.max(0,g));b=b/(1+Math.max(0,b));
      if(kind==='cloud')a=Math.max(0,Math.min(1,buf[j+3]));
    }else if(kind==='normalFoam'){a=1;}
    else if(kind==='fog'){a=1;}
    out[j]=Math.round(Math.max(0,Math.min(1,r))*255);
    out[j+1]=Math.round(Math.max(0,Math.min(1,g))*255);
    out[j+2]=Math.round(Math.max(0,Math.min(1,b))*255);
    out[j+3]=Math.round(a*255);
  }
  return out;
}

let browser=null;
let failed=false;
try{
  browser=await launchBrowser();
  for(const id of ids){
    try{
    const page=await browser.newPage({viewport:{width,height}});
    const errors=[];
    page.on('pageerror',e=>errors.push('pageerror: '+e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push('console: '+m.text());});
    const url=new URL(base);
    url.searchParams.set('repro','1');url.searchParams.set('scene',id);
    url.searchParams.set('frame',String(frame));url.searchParams.set('seed',String(seed));
    if(args.tonemap) url.searchParams.set('tonemap',args.tonemap);
    if(args.fov) url.searchParams.set('fov',args.fov);
    if(args.fog !== undefined) url.searchParams.set('fog',String(args.fog));
    if(args.foamThresh !== undefined) url.searchParams.set('foamThresh',String(args.foamThresh));
    if(args.foamStrength !== undefined) url.searchParams.set('foamStrength',String(args.foamStrength));
    if(args.h2 !== undefined) url.searchParams.set('h2',String(args.h2));
    if(args.chop !== undefined) url.searchParams.set('chop',String(args.chop));
    if(args.disp !== undefined) url.searchParams.set('disp',String(args.disp));
    if(args.spectral !== undefined) url.searchParams.set('spectral',String(args.spectral));
    if(args.shore !== undefined) url.searchParams.set('shore',String(args.shore));
    if(args.rain !== undefined) url.searchParams.set('rain',String(args.rain));
    if(args.airTemp !== undefined) url.searchParams.set('airTemp',String(args.airTemp));
    console.log(`── ${id}: ${REPRO_SCENES[id].label}`);
    await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:90_000});
    await page.waitForFunction(()=>{
      const s=window.__OCEAN_REPRO__?.status();return !!(s&&(s.ready||s.error));
    },null,{timeout:+(args.timeout||process.env.PXPROBE_TIMEOUT||180)*1000});
    let status=await page.evaluate(()=>window.__OCEAN_REPRO__.status());
    if(status.error)throw new Error(status.error);
    for(let i=0;i<20&&status.gpu?.pending;i++){
      await page.waitForTimeout(100);
      status=await page.evaluate(()=>window.__OCEAN_REPRO__.status());
    }
    const metrics={
      status,buffers:{},consoleErrors:errors,
      skyDirectionAgreement:await page.evaluate(()=>window.__OCEAN_REPRO__.skyDirectionAgreement()),
      skySpectral:await page.evaluate(()=>window.__OCEAN_REPRO__.skySpectral()),
      shorePersistence:await page.evaluate(()=>window.__OCEAN_REPRO__.shorePersistence()),
      shoreMemory:await page.evaluate(()=>window.__OCEAN_REPRO__.shoreMemory()),
      waveAsymmetry:await page.evaluate(()=>window.__OCEAN_REPRO__.waveAsymmetry()),
      waterSkyRatio:await page.evaluate(()=>window.__OCEAN_REPRO__.waterSkyRatio()),
      weather:await page.evaluate(()=>window.__OCEAN_REPRO__.weather?.()||null)
    };
    for(const kind of ['ldr','hdr','depth','height','normalFoam','cloud','fog']){
      metrics.buffers[kind]=await page.evaluate(k=>window.__OCEAN_REPRO__.metrics(k),kind);
      const cap=await page.evaluate(k=>window.__OCEAN_REPRO__.capture(k),kind);
      const bytes=Buffer.from(cap.data,'base64');
      const ext=cap.format==='rgba8'?'rgba':'f32';
      await fs.writeFile(path.join(outDir,`${id}.${kind}.${ext}`),bytes);
      const typed=cap.format==='rgba8'
        ?new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)
        :new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
      const vis=rawToVisual(kind,typed,cap.width,cap.height);
      await fs.writeFile(path.join(outDir,`${id}.${kind}.png`),encodePngRgba(vis,cap.width,cap.height,true));
    }
    await fs.writeFile(path.join(outDir,`${id}.json`),JSON.stringify(metrics,null,2)+'\n');
    const m=metrics.buffers.ldr;
    const sa=metrics.skyDirectionAgreement;
    console.log(`   ${status.width}×${status.height}, CPU p50 ${status.cpu.medianMs.toFixed(2)} ms, LDR Y50 ${m.luminance.p50.toFixed(3)}, clipped ${(m.clippedFraction*100).toFixed(2)}%`);
    console.log(`   sky registration ${sa.bestOffsetPixels.x},${sa.bestOffsetPixels.y} px (${sa.angularOffsetDeg.toFixed(4)}°), detail r=${sa.bestDetailCorrelation.toFixed(3)}`);
    const wa=metrics.waveAsymmetry;
    console.log(`   wave nonlinearity: skewness ${wa.skewness.toFixed(3)}, crest/trough slope ratio ${wa.crestTroughSlopeRatio.toFixed(3)} (${wa.validPixels} px)`);
    const sp=metrics.skySpectral;
    const f3=v=>v===null||v===undefined?'n/a':v.toFixed(3);
    console.log(`   sky spectral: core R/B ${f3(sp.coreRB)} vs rim ${f3(sp.rimRB)} (core/rim ${f3(sp.aureoleCoreRimRB)}, aureole/far ${f3(sp.aureoleToFarSkyRB)}, spectral=${sp.spectralSky}${sp.measurable===false?', sun not measurable in frame':''})`);
    const sh=metrics.shorePersistence;
    console.log(`   shore: foam ${sh.shorelineMeanFoam.toFixed(3)} / mid ${sh.midWaterMeanFoam.toFixed(3)} / open ${sh.openWaterMeanFoam.toFixed(3)} (shore/open ${f3(sh.shorelineToOpenWater)}, ${sh.validPixels} px)`);
    const wsr=metrics.waterSkyRatio;
    if(wsr) console.log(`   water/sky luminance ${f3(wsr.waterToSky)} (water p50 ${f3(wsr.waterMedian)}, sky p50 ${f3(wsr.skyMedian)}, ${wsr.waterPixels} water px)`);
    const wx=metrics.weather;
    if(wx&&wx.rain>0) console.log(`   weather: ${wx.rainClass} ${wx.rain} mm/h, snow ${f3(wx.snow)}, vis ${Math.round(wx.visibilityM)} m, sunDim ${f3(wx.sunDim)}, ringMSS ${wx.ringMSS.toFixed(4)}, drops/m²s ${Math.round(wx.dropFluxVisible)}, pool ${f3(wx.rainDensity)} ${wx.rainVisible?'drawing':'HIDDEN'}, Bft ${wx.beaufort}`);
    const sm=metrics.shoreMemory;
    console.log(`   swash memory: foam cover ${(sm.foamCoverage*100).toFixed(2)}% (max ${sm.maxFoam.toFixed(3)}), wet cover ${(sm.wetCoverage*100).toFixed(2)}% (max ${sm.maxWet.toFixed(3)})`);
    if(errors.length){failed=true;console.error('   browser errors:',errors.slice(0,5));}
    await page.close();
    }catch(e){
      /* One scene failing (GPU context loss, timeout, a navigation that kills
         the execution context) must not abandon the scenes still queued —
         especially under --all, where a late crash used to discard every
         capture that had not been written yet. Report and continue. */
      failed=true;
      console.error(`   FAILED ${id}: ${e && e.message ? e.message : e}`);
    }
  }
}finally{
  if(browser) await browser.close();
  if(server){server.kill('SIGTERM');await new Promise(r=>setTimeout(r,100));if(!server.killed)server.kill('SIGKILL');}
}
console.log(`Reference outputs: ${outDir}`);
if(failed)process.exitCode=1;
