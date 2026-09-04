/* Compiles every reconstructed shader in the portable sparticuz Chromium
   (real WebGL2/SwiftShader) and prints the compiler verdicts. */
import { chromium } from '@playwright/test';
import sparticuz from '@sparticuz/chromium';
import { readFileSync } from 'node:fs';

const shaders = JSON.parse(readFileSync(new URL('./shaders-dump.json', import.meta.url), 'utf8'));

const executablePath = await sparticuz.executablePath();
const env = {
  ...process.env,
  LD_LIBRARY_PATH: ['/tmp/al2023-inspect/lib', '/tmp'].concat(process.env.LD_LIBRARY_PATH || []).join(':'),
  FONTCONFIG_PATH: process.env.FONTCONFIG_PATH || '/tmp/fonts',
};
const args = sparticuz.args
  .filter(a => !a.startsWith('--single-process') && !a.startsWith('--headless'))
  .concat(['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);

const browser = await chromium.launch({ headless: true, executablePath, args, env, timeout: 60_000 });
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
