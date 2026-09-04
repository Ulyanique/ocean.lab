/* Browser smoke test config (CI). The sandbox cannot download browser
   binaries, so this runs on GitHub runners with SwiftShader software
   WebGL — slow, but it exercises the real render path end to end. */
import { defineConfig } from '@playwright/test';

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
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--disable-gpu-sandbox',
        '--disable-dev-shm-usage',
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
