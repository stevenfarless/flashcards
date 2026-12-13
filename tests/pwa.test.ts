import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyInstall, initInstallPrompt, promptInstall } from '../src/ui/install';

// Issue #39: PWA/offline coverage. The generated artifacts (manifest,
// icons, startup images, sw.js fallback) are verified against dist/ by
// scripts/check-dist.mjs during the build; these tests pin the source
// configuration that produces them, plus the install-guidance logic, so
// a refactor cannot silently drop a piece. Real-iPhone acceptance
// (install, airplane mode, kill/relaunch, persist(), update prompt)
// remains a device check on the issue.
const vite = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/ui/Settings.tsx', import.meta.url), 'utf8');

describe('PWA configuration (#39)', () => {
  it('manifest carries id, scope, categories, and a 1024px icon', () => {
    expect(vite).toContain("id: './'");
    expect(vite).toContain("scope: './'");
    expect(vite).toContain("categories: ['education', 'productivity']");
    expect(vite).toContain("display: 'standalone'");
    expect(vite).toContain("sizes: '1024x1024'");
  });

  it('manifest and page theme colors match', () => {
    const manifestTheme = vite.match(/theme_color: '(#[0-9a-f]+)'/)?.[1];
    const pageTheme = index.match(/name="theme-color" content="(#[0-9a-f]+)"/)?.[1];
    expect(manifestTheme).toBeDefined();
    expect(pageTheme).toBe(manifestTheme);
  });

  it('service worker prompts on update and falls back to the app shell offline', () => {
    expect(vite).toContain("registerType: 'prompt'");
    expect(vite).toContain("navigateFallback: 'index.html'");
    expect(main).toContain('onNeedRefresh()');
    expect(main).toContain('onOfflineReady()');
  });

  it('iOS install metadata and startup images are present', () => {
    expect(index).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(index).toContain('rel="apple-touch-icon"');
    expect(index.match(/rel="apple-touch-startup-image"/g)).toHaveLength(8);
  });

  it('install prompt is captured at startup and guidance lives in Settings', () => {
    expect(main).toContain('initInstallPrompt();');
    expect(settings).toContain('Add to Home Screen');
    expect(settings).toContain('Install app');
  });
});

describe('classifyInstall (#39)', () => {
  const base = { standaloneDisplay: false, userAgent: '', hasPrompt: false };

  it('standalone display or navigator.standalone means installed', () => {
    expect(classifyInstall({ ...base, standaloneDisplay: true, hasPrompt: true })).toBe('installed');
    expect(classifyInstall({ ...base, navigatorStandalone: true })).toBe('installed');
  });

  it('a captured prompt is offered before manual guidance', () => {
    expect(
      classifyInstall({ ...base, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)', hasPrompt: true }),
    ).toBe('promptable');
  });

  it('iPhone and iPadOS desktop-agent tabs get manual guidance', () => {
    expect(classifyInstall({ ...base, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)' })).toBe(
      'ios-manual',
    );
    expect(
      classifyInstall({ ...base, userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }),
    ).toBe('ios-manual');
    expect(
      classifyInstall({ ...base, userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 }),
    ).toBe('unavailable');
  });

  it('other browsers without a prompt offer nothing', () => {
    expect(classifyInstall({ ...base, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' })).toBe(
      'unavailable',
    );
  });
});

describe('install prompt capture (#39)', () => {
  it('captures beforeinstallprompt, shows it once, and drops it after use', async () => {
    const handlers = new Map<string, (event: Event) => void>();
    initInstallPrompt({
      addEventListener: (type, listener) => void handlers.set(type, listener),
    });
    let prevented = false;
    let prompted = 0;
    const event = {
      preventDefault: () => void (prevented = true),
      prompt: async () => void prompted++,
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    };
    handlers.get('beforeinstallprompt')?.(event as unknown as Event);
    expect(prevented).toBe(true);
    await expect(promptInstall()).resolves.toBe(true);
    expect(prompted).toBe(1);
    // Single-use: a second tap has nothing left to show.
    await expect(promptInstall()).resolves.toBe(false);
    expect(prompted).toBe(1);
  });
});
