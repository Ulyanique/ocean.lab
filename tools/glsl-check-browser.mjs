/* Compiles every reconstructed shader in the portable sparticuz Chromium
   (real WebGL2/SwiftShader) and prints the compiler verdicts. */
import { readFileSync } from 'node:fs';
import { launchSparticuzChromium } from './sparticuz.mjs';

const shaders = JSON.parse(readFileSync(new URL('./shaders-dump.json', import.meta.url), 'utf8'));

const browser = await launchSparticuzChromium({ headless: true, timeout: 60_000 });
const page = await browser.newPage();
await page.goto('about:blank');
await page.addScriptTag({ path: new URL('./glsl-check-page.js', import.meta.url).pathname });
const results = await page.evaluate((shaders) => window.__glslCheck(shaders), shaders);
await browser.close();

let fails = 0;
for (const r of results) {
  const tag = r.ok ? '  ok ' : '  ✗ FAIL';
  if (!r.ok) fails++;
  console.log(tag, r.file, r.kind + ' (' + r.lines + 'L)');
  if (!r.ok) {
    for (const line of r.log.split('\n').slice(0, 8)) console.log('       ' + line);
  }
}
console.log(fails === 0 ? '\nALL SHADERS COMPILE CLEAN' : `\n${fails} shader(s) FAIL TO COMPILE`);
