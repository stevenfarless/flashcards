import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, BUILD_COMMIT, CORRESPONDING_SOURCE_URL } from '../src/buildInfo';

// Issue #324: package.json is the single source of truth for the app
// version. It is bumped in the commit tagged vX.Y.Z for a release,
// injected by Vite `define`, and shown in Settings. These tests pin
// the injected value to package.json so the display can never drift
// from the release version again.
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version?: unknown };

describe('build identity (#324)', () => {
  it('package.json carries a plain X.Y.Z release version', () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('the injected app version equals the package.json version', () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  it('the build commit is a full SHA or the main fallback', () => {
    expect(BUILD_COMMIT).toMatch(/^(main|[0-9a-f]{40})$/);
  });

  it('the Corresponding Source URL points at the build commit', () => {
    expect(CORRESPONDING_SOURCE_URL).toBe(
      `https://github.com/stevenfarless/flashcards/tree/${BUILD_COMMIT}`,
    );
  });
});
