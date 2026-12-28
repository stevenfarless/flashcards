# Dependency audit (issue #84)

Audit of the locked dependency graph on 2026-12-12, against `main` at
`8fdd36c`. `npm ci` reported 15 vulnerabilities (10 moderate, 4 high,
1 critical). The full `npm audit --json` report was captured from CI
(the npm audit endpoint is not reachable from every development
environment); the findings are inventoried below. Presence in the
dependency tree does not by itself mean the shipped app is exploitable:
each finding is classified by whether the code is in the production
bundle and reachable there.

## Production dependencies

One production package was affected:

| Package | Installed | Severity | Advisories | Patched | Shipped? |
|---|---|---|---|---|---|
| dompurify | 3.4.17 | high | GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q (SAFE_FOR_TEMPLATES bypass) | 3.5.0 / 3.4.18 | Yes, in the main bundle |

DOMPurify sanitizes untrusted card HTML in `src/ui/CardView.tsx`. Both
advisories require the `SAFE_FOR_TEMPLATES` option, which this app does
not set (it defaults to `false`), so the bypass was not reachable as
configured. Upgraded anyway to 3.5.1 (`^3.5.1` in `package.json`), and
the version recorded in `THIRD_PARTY_NOTICES.md` and
`scripts/check-licenses.mjs` updated to match. After this change
`npm audit --omit=dev` reports no production vulnerabilities, and CI
now gates on that (`npm audit --omit=dev --audit-level=moderate`).

## Development-only dependencies, fixed

These were in build/deploy tooling only; none of their code ships in
the PWA. Each had a fix inside the version range its parent already
allowed, so they were updated in the lockfile with `npm update`
(no `npm audit fix --force`, no range changes in `package.json`):

| Package | Path | Severity | Fix |
|---|---|---|---|
| cross-spawn 7.0.6 | workbox-build > glob > foreground-child | critical (Windows command/argument injection, GHSA-ghv9-86vm-4v8m and related) | 7.1.2 |
| wrangler 4.156.0 | direct devDependency | high | 4.173.1 |
| miniflare 5.20261023.3-beta | wrangler | high | 5.20261208.1 (via wrangler) |
| ws 8.21.0 | wrangler > miniflare | high (GHSA-37g9-w4hg-h9qr) | 8.23.1 (via wrangler) |
| terser 5.51.2 | vite, workbox-build > @rollup/plugin-terser | moderate (GHSA-6jpm-p5cq-9q44, sourcemap `sourcesContent` leak) | 5.51.4 |

## Development-only dependencies, no safe fix yet

Nine moderate findings remain, in two build-time chains. In both
chains the only fix npm offers is downgrading the direct dependency to
an older major line, and the latest upstream releases still pull the
vulnerable versions. Forcing the patched transitive versions with
`overrides` would mean jumping multiple major versions of parsers the
build tools were not written against, for code that never ships.
That trade is not worth it; these are documented here and should be
rechecked when upstream moves.

### @preact/preset-vite chain (5)

`@preact/preset-vite@2.10.6` (latest) > `vite-prerender-plugin@0.5.14`
> `node-html-parser@6.1.13` > `css-select@5.2.2` > `css-what@6.2.2`.
Advisories are in `css-what` (GHSA-4x64-245j-54h4 selector
scope-escape, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff stack
exhaustion on deeply nested selectors); `node-html-parser` is
vulnerable up to 9.0.19 and patched in 9.0.20, but
`vite-prerender-plugin` (latest 0.5.15) still requires
`node-html-parser@^6.1.12`. This code runs at build time to prerender
the app's own `index.html`; it does not parse attacker-controlled
input and none of it is in `dist/`.

### vite-plugin-pwa / workbox-build chain (4)

`vite-plugin-pwa@2.0.0` (latest) > `workbox-build@7.4.1` (latest) >
`glob@11.1.0` > `minimatch@10.2.6`. Advisories: `glob`
GHSA-c6wh-w8c3-cv3g (absolute `ignore` pattern bypassed when the path
contains braces, patched in 14.0.6) and GHSA-3g3m-2fjr-6pw4
(AbortSignal cancellation bypass), `minimatch` GHSA-g3hv-75wg-m249
and GHSA-c859-jr93-m5j4. `workbox-build` requires `glob@^11.0.1`, so
the patched glob is three majors away. This code runs at build time
to build the service-worker precache manifest from `dist/` using the
patterns in `vite.config.ts`; the Workbox runtime that ships in the
service worker does not include `glob` or `minimatch`.

## Optional platform dependencies

No advisory affected an optional platform package (the `@esbuild/*`,
`@rollup/*`, `@cloudflare/workerd-*`, Sharp/libvips and similar
per-platform binaries in the lockfile). They are install-time
binaries for the build machine, not shipped code.

## Update 2026-12-28: wrangler removed

The Cloudflare sync retirement (#38) removed `wrangler` and
`@cloudflare/workers-types` from the devDependencies, along with their
transitive tree (miniflare, workerd, Sharp/libvips, and 89 lockfile
entries in total; 648 locked entries remain). The wrangler-chain rows
above are the historical record of the 2026-12-12 audit; those packages
are no longer in the dependency graph. No retained package changed
version in the removal.

## Ongoing check

CI runs `npm audit --omit=dev --audit-level=moderate` as a hard gate
(production tree must stay clean) and `npm audit || true` to report
the full tree, including the dev-only findings above, on every run.
Re-run this inventory when either chain above gets an upstream fix.
