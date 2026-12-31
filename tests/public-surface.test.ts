import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Public surface hardening (issue #328): workflow actions pinned to full
// commit SHAs, a custom Pages 404 that routes back to the app, and
// Open Graph / Twitter link-preview tags. These tests keep a future edit
// from silently reverting any of the three.

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('workflow action pinning', () => {
  const workflowDir = new URL('.github/workflows/', root);
  const files = readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f));

  it('finds the workflow files', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('pins every action to a full commit SHA with a version comment', () => {
    for (const file of files) {
      const text = readFileSync(new URL(file, workflowDir), 'utf8');
      const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(?:\s+#\s*(\S+))?/gm)];
      expect(uses.length, `${file} should reference at least one action`).toBeGreaterThan(0);
      for (const [, ref, comment] of uses) {
        expect(ref, `${file}: ${ref} must be pinned to a 40-char commit SHA`).toMatch(
          /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/,
        );
        expect(comment, `${file}: ${ref} must carry a version comment`).toMatch(/^v\d/);
      }
    }
  });

  it('keeps Dependabot maintaining the pinned actions', () => {
    expect(read('.github/dependabot.yml')).toContain('package-ecosystem: github-actions');
  });
});

describe('custom 404 page', () => {
  const html = read('public/404.html');

  it('links back to the app at its absolute base path', () => {
    // A 404 can be served at any depth, so the link must be absolute.
    expect(html).toContain('href="/flashcards/"');
  });

  it('supports dark mode', () => {
    expect(html).toContain('prefers-color-scheme: dark');
  });
});

describe('link preview tags', () => {
  const html = read('index.html');

  it('declares Open Graph title, description, URL, and image', () => {
    for (const property of ['og:title', 'og:description', 'og:url', 'og:image']) {
      expect(html, `index.html must declare ${property}`).toContain(
        `property="${property}"`,
      );
    }
    expect(html).toContain('https://stevenfarless.github.io/flashcards/og-image.png');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
  });

  it('ships the preview image it references', () => {
    expect(existsSync(new URL('public/og-image.png', root))).toBe(true);
  });

  it('keeps the preview image and 404 page out of the service worker precache', () => {
    const config = read('vite.config.ts');
    expect(config).toContain("globIgnores: ['og-image.png', '404.html']");
  });
});
