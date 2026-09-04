/* ══════════════════════════════════════════════════════════════════════
   SPARTICUL HELPER — one robust launcher for the portable Sparticuz Chromium.

   Why this exists (and why it is not just `@sparticuz/chromium`):

   `@sparticuz/chromium` ships four brotli bundles under `bin/`:
       chromium.br        → /tmp/chromium        (the headless-shell binary)
       fonts.tar.br       → /tmp/fonts           (fontconfig)
       swiftshader.tar.br → /tmp                 (libEGL.so, libGLESv2.so, …)
       al2023.tar.br      → /tmp/al2023/lib      (NSS/NSPR: libnspr4.so,
                                                  libnss3.so, …)

   But `executablePath()` only inflates `al2023.tar.br` when it detects it is
   running inside an AMAZON-LINUX-2023 image (Lambda / Netlify / Vercel /
   CodeBuild).  On a plain Debian/Ubuntu host — the Arena sandbox, a local dev
   laptop, a GitHub runner — those NSS/NSPR libraries are NOT unpacked, and
   Chromium dies with:

       error while loading shared libraries: libnspr4.so:
       cannot open shared object file: No such file or directory

   Worse, several tools hard-coded the (wrong) path `/tmp/al2023-inspect/lib`
   instead of the real `/tmp/al2023/lib`.  This module centralises the correct
   logic so every browser tool shares one launch path.

   The reference screenshot pixels are byte-identical whether the browser is a
   system Chromium or the Sparticuz one, so the only thing we buy here is the
   ability to actually run the render pipeline where no system browser exists.
   ══════════════════════════════════════════════════════════════════════ */
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sparticuz, { inflate as inflateChromiumAsset } from '@sparticuz/chromium';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const BIN_DIR = resolve(__dirname, '..', 'node_modules', '@sparticuz', 'chromium', 'bin');

/* Where the NSS/NSPR + SwiftShader payloads are unpacked (matches the
   @sparticuz/chromium inflate() output paths). */
export const AL2023_LIB = '/tmp/al2023/lib';
export const SWIFTSHADER_DIR = '/tmp';

/* Platform flags Playwright cannot accept (it manages headless itself). */
const CONFLICT_FLAGS = /^--single-process$|^--headless|^--in-process-gpu/;

/* Ensure every Sparticuz asset is unpacked.  We ALWAYS force `al2023.tar.br`
   because Sparticuz only auto-inflates it on AL2023, and on any other host we
   need its libnspr4.so/libnss3.so for Chromium to load at all.  The other
   three are inflated by executablePath() anyway, but inflating here is cheap
   (idempotent: inflate() skips when the output already exists) and makes the
   helper self-contained. */
export async function ensureSparticuzExtracted(){
  const required = ['chromium.br', 'fonts.tar.br', 'swiftshader.tar.br', 'al2023.tar.br'];
  await Promise.all(required.map(name => {
    const p = join(BIN_DIR, name);
    if (!existsSync(p)) throw new Error(`Sparticuz asset missing: ${p}`);
    return inflateChromiumAsset(p);
  }));
}

/* Correct dynamic-linker + font path for the Sparticuz binary. */
export function sparticuzEnv(){
  const libs = [AL2023_LIB, SWIFTSHADER_DIR]
    .filter(x => existsSync(x))
    .concat(process.env.LD_LIBRARY_PATH ? [process.env.LD_LIBRARY_PATH] : []);
  return {
    env: {
      ...process.env,
      LD_LIBRARY_PATH: [...new Set(libs)].join(':'),
      FONTCONFIG_PATH: process.env.FONTCONFIG_PATH || '/tmp/fonts',
    },
  };
}

/* Launcher args from sparticuz.args minus the flags that clash with
   Playwright's own browser management, plus a couple of sandbox/software-GL
   flags that matter on headless hosts.  Deduped so SwiftShader flags are not
   passed twice (sparticuz.args already carries them). */
export function sparticuzArgs(){
  return [...new Set([
    ...sparticuz.args.filter(a => !CONFLICT_FLAGS.test(a)),
    '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  ])];
}

/* Resolve the actual Chromium executable, inflating Sparticuz assets first. */
export async function sparticuzExecutablePath(){
  await ensureSparticuzExtracted();
  return sparticuz.executablePath();
}

/* Launch the portable Sparticuz Chromium.  Returns a Playwright Browser. */
export async function launchSparticuzChromium({ headless = true, timeout = 60_000 } = {}){
  const executablePath = await sparticuzExecutablePath();
  const { env } = sparticuzEnv();
  return chromium.launch({
    headless,
    executablePath,
    args: sparticuzArgs(),
    env,
    timeout,
  });
}

/* Best-effort launcher: prefer a system Chromium (fast, no extraction), and
   only fall back to the portable Sparticuz build — inflating its bundled
   NSS/NSPR + SwiftShader libs — when no system browser is usable.
   This mirrors the intent of pxprobe.mjs's old try/catch but with the
   NSS/NSPR fix and the correct library path baked in. */
export async function launchChromium({ headless = true, timeout = 60_000 } = {}){
  try {
    return await chromium.launch({
      headless,
      args: ['--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      timeout: 30_000,
    });
  } catch (first) {
    try {
      return await launchSparticuzChromium({ headless, timeout });
    } catch (second) {
      throw new Error(
        `No Chromium available.\n  Playwright: ${first.message}\n  Sparticuz: ${second.message}`);
    }
  }
}
