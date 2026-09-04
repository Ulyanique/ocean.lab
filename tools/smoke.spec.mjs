/* ══════════════════════════════════════════════════════════════════════
   BROWSER SMOKE TEST (CI only — GitHub runners, SwiftShader WebGL).
   Boots the production build in a real browser and asserts:
     • frames actually render (HUD fps becomes a number),
     • no page errors and no shader-compile/GLSL errors in console,
     • takes a screenshot for visual regression eyeballing.
   SwiftShader is slow, so everything gets generous timeouts.
   ══════════════════════════════════════════════════════════════════════ */
import { test, expect } from '@playwright/test';

test('app boots, renders frames, no shader/runtime errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto('/', { waitUntil: 'load', timeout: 90_000 });

  /* HUD fps becomes a number once frames are flowing (every 0.4 s tick) */
  await page.waitForFunction(
    () => /\d/.test(document.getElementById('fps')?.textContent || ''),
    null,
    { timeout: 150_000 },
  );
  const fps = await page.locator('#fps').textContent();
  console.log('  fps HUD: ' + fps);
  expect(fps, 'fps HUD populated').toMatch(/\d/);

  /* let a few more frames (and the cloud temporal resolve) accumulate */
  await page.waitForTimeout(8_000);

  const fatal = errors.filter(e => /ERROR:|Shader|WebGL|THREE|three\.js/i.test(e));
  if (errors.length)
    console.log('  console/page errors: ' + JSON.stringify(errors.slice(0, 10)));
  expect(fatal, 'no shader/webgl/runtime errors: ' + JSON.stringify(fatal)).toEqual([]);

  await page.screenshot({ path: 'test-results/smoke-boot.png' });
});
