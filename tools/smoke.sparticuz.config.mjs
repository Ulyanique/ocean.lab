/* Playwright config for running the smoke spec on the PORTABLE
   sparticuz Chromium (headless shell + ANGLE/SwiftShader) — used where
   `npx playwright install` is unavailable (this sandbox; Lambda).
   The NSS/NSPR + SwiftShader libraries are unpacked by tools/sparticuz.mjs
   (also fixes the wrong /tmp/al2023-inspect/lib path used before).
   Usage:  node tools/spart-probe.mjs   # (optional) warm the /tmp cache
           npx playwright test -c tools/smoke.sparticuz.config.mjs */
import { defineConfig } from '@playwright/test';
import { sparticuzExecutablePath, sparticuzArgs, sparticuzEnv } from './sparticuz.mjs';

const executablePath = await sparticuzExecutablePath();
const args = sparticuzArgs();

export default defineConfig({
  testDir: '.', // config lives in tools/
  testMatch: /smoke\.spec\.mjs/,
  timeout: 240_000,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 960, height: 540 },
    launchOptions: {
      executablePath,
      args,
      env: {
        ...process.env,
        ...sparticuzEnv().env,
      },
    },
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
