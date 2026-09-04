#!/usr/bin/env node
import { REPRO_SCENES, DEFAULT_REPRO_FRAME, REPRO_FIXED_DT } from '../src/app/reproScenes.js';
import { setRandomSeed, random, deterministicRandomEnabled } from '../src/app/random.js';
import { compareRgba, encodePngRgba, deltaE2000 } from './lib/image.mjs';

let n=0,fail=0;
function check(name,ok,detail=''){n++;if(ok)console.log('  ok  '+name);else{fail++;console.error(`  ✗ ${name}${detail?' — '+detail:''}`);}}
const ids=Object.keys(REPRO_SCENES);
check('eleven named reference scenes',ids.length===11,ids.join(','));
check('required lighting/environment coverage',
  ['daylight','sun-gaze','golden-hour','overcast','storm','night','shore','underwater'].every(x=>ids.includes(x)));
check('every camera and physical time is finite',Object.values(REPRO_SCENES).every(s=>
  s.camera&&s.camera.pos.length===3&&s.camera.pos.every(Number.isFinite)&&Number.isFinite(s.camera.fov)&&Number.isFinite(s.time)));
check('fixed capture clock is a positive 60 Hz interval',DEFAULT_REPRO_FRAME>=32&&REPRO_FIXED_DT===1/60);
setRandomSeed(12345);const a=Array.from({length:32},random);
setRandomSeed(12345);const b=Array.from({length:32},random);
setRandomSeed(12346);const c=Array.from({length:32},random);
check('reference RNG enabled and exactly repeatable',deterministicRandomEnabled()&&a.every((x,i)=>x===b[i]));
check('different seed produces a different stream',a.some((x,i)=>x!==c[i]));
check('reference RNG remains in [0,1)',a.every(x=>x>=0&&x<1));
const rgba=new Uint8Array(4*4*4).fill(127);for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
const png=encodePngRgba(rgba,4,4);
check('golden PNG encoder writes a valid signature and IHDR',
  png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&png.includes(Buffer.from('IHDR')));
const same=compareRgba(rgba,rgba,4,4);
const changed=rgba.slice();changed[0]=255;
const diff=compareRgba(rgba,changed,4,4);
check('identical images have RMSE 0 and SSIM 1',same.rmse===0&&Math.abs(same.ssim-1)<1e-12);
check('image metrics detect a changed pixel',diff.rmse>0&&diff.p95DeltaE>=0);
check('CIEDE2000 matches the Sharma reference pair',
  Math.abs(deltaE2000([50,2.6772,-79.7751],[50,0,-82.7485])-2.0425)<0.001);
console.log(`${n} checks, ${fail?fail+' FAILURE(S)':'all pass'}`);
process.exit(fail?1:0);
