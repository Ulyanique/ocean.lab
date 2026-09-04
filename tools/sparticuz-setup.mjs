#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   SPARTICLUZ SETUP — unpack / verify the portable Sparticuz Chromium.

   Solves: `@sparticuz/chromium` only unpacks its bundled NSS/NSPR libraries
   (libnspr4.so, libnss3.so, …) when it detects an AMAZON-LINUX-2023 runtime.
   On a Debian/Ubuntu host — the Arena sandbox, a dev laptop, a GitHub runner —
   those libraries stay packed inside bin/al2023.tar.br, and launching the
   Chromium binary fails with:

       error while loading shared libraries: libnspr4.so:
       cannot open shared object file: No such file or directory

   This script unpacks ALL four Sparticuz assets into /tmp and then launches
   the browser once to prove it works.  Idempotent: it skips anything already
   unpacked, so it is safe to run repeatedly (and cheap after the first run).

   Usage:
       node tools/sparticuz-setup.mjs        # unpack + verify
       node tools/sparticuz-setup.mjs --verbose   # print the env/paths
   ══════════════════════════════════════════════════════════════════════ */
import { existsSync } from 'node:fs';
import { inspect } from 'node:util';
import {
  ensureSparticuzExtracted,
  sparticuzEnv,
  sparticuzArgs,
  sparticuzExecutablePath,
  launchSparticuzChromium,
  AL2023_LIB,
  SWIFTSHADER_DIR,
} from './sparticuz.mjs';

const verbose = process.argv.includes('--verbose');

/* 1. Unpack chromium.br + fonts + swiftshader + al2023 (NSS/NSPR). */
console.log('· unpacking Sparticuz assets…');
await ensureSparticuzExtracted();

const exe = await sparticuzExecutablePath();
const { env } = sparticuzEnv();
const args = sparticuzArgs();

console.log('· chromium binary ' + (existsSync(exe) ? 'OK' : 'MISSING') + ': ' + exe);
console.log('· NSS/NSPR libs   ' + (existsSync(`${AL2023_LIB}/libnspr4.so`) ? 'OK' : 'MISSING') + ': ' + AL2023_LIB);
console.log('· SwiftShader     ' + (existsSync(`${SWIFTSHADER_DIR}/libGLESv2.so`) ? 'OK' : 'MISSING') + ': ' + SWIFTSHADER_DIR);

if (verbose){
  console.log('\n── env ──');
  console.log('LD_LIBRARY_PATH = ' + env.LD_LIBRARY_PATH);
  console.log('FONTCONFIG_PATH = ' + env.FONTCONFIG_PATH);
  console.log('\n── args (' + args.length + ') ──');
  console.log(args.join('\n'));
}

/* 2. Launch once to prove the NSS/NSPR libs actually resolve. */
console.log('\n· verifying Chromium launches…');
const browser = await launchSparticuzChromium({ headless: true, timeout: 60_000 });
const page = await browser.newPage();
await page.goto('about:blank', { waitUntil: 'load', timeout: 120_000 });
console.log('· OK — browser launched, page title: "' + (await page.title()) + '"');
await browser.close();

console.log('\nSparticuz browser is ready. Run any browser tool, e.g.:');
console.log('  npm run smoke   (or)   npm run pxprobe -- --scene tropical');
console.log(inspect({ exe, env: { LD_LIBRARY_PATH: env.LD_LIBRARY_PATH, FONTCONFIG_PATH: env.FONTCONFIG_PATH } }, { depth: 1 }));
