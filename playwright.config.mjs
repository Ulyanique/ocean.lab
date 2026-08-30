/* 
 * Browser smoke test config for OCEAN.LAB
 * 
 * Setup for running tests with @sparticuz/chromium:
 * 1. npm install @sparticuz/chromium puppeteer-core --save-dev
 * 2. Create LD_PRELOAD wrapper for NSS libraries (required for chromium to run)
 * 
 * For local testing without browser (CI/harness):
 * npm run harness
 */
import { defineConfig } from '@playwright/test';

// Note: @sparticuz/chromium requires NSS libraries to be installed on the system
// In CI (GitHub runners), these are available. For local testing:
// - Use the harness: npm run harness
// - Or install chromium from your system package manager

export default defineConfig({
  testDir: './tools',
  testMatch: /smoke\.spec\.mjs/,
  timeout: 180_000,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: {
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        // Software rendering for CI
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--disable-gpu-sandbox',
      ],
    },
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
