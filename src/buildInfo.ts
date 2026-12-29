// Build identity injected by Vite `define` (see vite.config.ts): the
// commit this bundle was built from, so Settings can link the exact
// Corresponding Source tree for the running version. The typeof guards
// keep non-Vite contexts (and a build with no git metadata, which
// injects the `main` fallback) working.
declare const __BUILD_COMMIT__: string;
declare const __CORRESPONDING_SOURCE_URL__: string;

export const BUILD_COMMIT: string =
  typeof __BUILD_COMMIT__ !== 'undefined' ? __BUILD_COMMIT__ : 'main';

export const CORRESPONDING_SOURCE_URL: string =
  typeof __CORRESPONDING_SOURCE_URL__ !== 'undefined'
    ? __CORRESPONDING_SOURCE_URL__
    : `https://github.com/stevenfarless/flashcards/tree/${BUILD_COMMIT}`;
