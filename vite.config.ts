/// <reference types="vitest/config" />
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

// Ship the license notices with the deployed app (issue #80): emit the
// repo's notice and license texts into dist/ so they are precached by the
// service worker and readable offline, not only via external links.
function licenseNotices(): Plugin {
  return {
    name: 'license-notices',
    generateBundle() {
      const files = ['THIRD_PARTY_NOTICES.md', 'LICENSE', 'LICENSE-MIT'];
      for (const name of readdirSync('licenses')) files.push(`licenses/${name}`);
      for (const fileName of files) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(fileName, 'utf8') });
      }
    },
  };
}

// GitHub Pages hosts this project under /flashcards/. Keep local development
// and non-GitHub-Actions builds rooted at /.
const isGitHubActions = Reflect.get(globalThis, 'process')?.env?.GITHUB_ACTIONS === 'true';

// Pin the Corresponding Source to the exact build commit (GPL-3.0-only):
// CI passes VITE_BUILD_COMMIT (github.sha) and GITHUB_SHA is set by
// Actions regardless; a local build reads HEAD from git. With no git
// metadata at all (e.g. a source tarball) the link falls back to the
// main branch rather than breaking the build.
function buildCommit(): string {
  const env = Reflect.get(globalThis, 'process')?.env ?? {};
  for (const candidate of [env.VITE_BUILD_COMMIT, env.GITHUB_SHA]) {
    if (typeof candidate === 'string' && /^[0-9a-f]{40}$/i.test(candidate.trim())) {
      return candidate.trim().toLowerCase();
    }
  }
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head.toLowerCase();
  } catch {
    // No git checkout available; fall through to the branch fallback.
  }
  return 'main';
}
const BUILD_COMMIT = buildCommit();

// package.json is the single source of truth for the app version
// (issue #324): it is bumped in the commit that gets tagged
// vX.Y.Z for a release, and injected here so Settings can show the
// exact version a user is running.
const APP_VERSION = (
  JSON.parse(readFileSync('package.json', 'utf8')) as { version?: unknown }
).version;
if (typeof APP_VERSION !== 'string' || !/^\d+\.\d+\.\d+$/.test(APP_VERSION)) {
  throw new Error(`package.json version must be X.Y.Z, got ${String(APP_VERSION)}`);
}

export default defineConfig({
  base: isGitHubActions ? '/flashcards/' : '/',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_COMMIT__: JSON.stringify(BUILD_COMMIT),
    __CORRESPONDING_SOURCE_URL__: JSON.stringify(
      `https://github.com/stevenfarless/flashcards/tree/${BUILD_COMMIT}`,
    ),
  },
  plugins: [
    licenseNotices(),
    preact(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'icon-1024.png'],
      manifest: {
        id: './',
        scope: './',
        name: 'Flashcards',
        short_name: 'Flashcards',
        description: 'Spaced repetition flashcards (FSRS / SM-2). Cards stay on your device unless you sign in to sync.',
        categories: ['education', 'productivity'],
        theme_color: '#f6f7f9',
        background_color: '#f2f2f7',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-1024.png', sizes: '1024x1024', type: 'image/png' },
        ],
      },
      workbox: {
        // woff2: KaTeX fonts (#41), precached so math renders offline.
        // The woff/ttf fallbacks in KaTeX's CSS are not precached.
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,md,txt,woff2}', 'LICENSE', 'LICENSE-MIT'],
        // Link-preview image and the Pages 404 page are for scrapers and
        // cold links, not the installed app; keep them out of the precache.
        globIgnores: ['og-image.png', '404.html'],
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Drains pending Preact passive-effect flushes before jsdom
    // teardown (issue #201); see tests/setup.ts.
    setupFiles: ['tests/setup.ts'],
  },
});
