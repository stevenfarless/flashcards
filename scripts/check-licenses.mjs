import { readFileSync } from 'node:fs';

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = lock.packages ?? {};
const entries = Object.entries(packages).filter(([path]) => path !== '');

const missing = entries.filter(([, pkg]) => !pkg.license);
if (missing.length) {
  throw new Error(`Missing license metadata for: ${missing.map(([path]) => path).join(', ')}`);
}

const reviewedProductionLicenses = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '(MPL-2.0 OR Apache-2.0)',
  'MIT OR Apache-2.0',
  '(MIT OR CC0-1.0)',
  'CC0-1.0',
  '0BSD',
  'Unlicense',
]);
const production = entries.filter(([, pkg]) => pkg.dev !== true);
const unreviewedProduction = production.filter(([, pkg]) => !reviewedProductionLicenses.has(pkg.license));
if (unreviewedProduction.length) {
  throw new Error(
    `Unreviewed production licenses: ${unreviewedProduction.map(([path, pkg]) => `${path} (${pkg.license})`).join(', ')}`,
  );
}

// These packages are named in THIRD_PARTY_NOTICES.md or contribute code to the
// generated service worker / FSRS implementation. Version changes require a
// deliberate notice review rather than silently inheriting old attribution.
// Every package in the shipped bundle (docs/dependency-inventory.md),
// plus ts-fsrs (FSRS reference) and workbox-build (generates the shipped
// service worker). Keys are lockfile paths; the nested idb copy under
// @firebase/app ships alongside the direct idb dependency.
const expected = {
  'node_modules/@firebase/app': ['0.16.8', 'Apache-2.0'],
  'node_modules/@firebase/app/node_modules/idb': ['7.1.1', 'ISC'],
  'node_modules/@firebase/auth': ['1.13.12', 'Apache-2.0'],
  'node_modules/@firebase/component': ['0.7.6', 'Apache-2.0'],
  'node_modules/@firebase/firestore': ['4.21.0', 'Apache-2.0'],
  'node_modules/@firebase/logger': ['0.5.2', 'Apache-2.0'],
  'node_modules/@firebase/util': ['1.15.4', 'Apache-2.0'],
  'node_modules/@firebase/webchannel-wrapper': ['1.0.7', 'Apache-2.0'],
  'node_modules/dompurify': ['3.5.1', '(MPL-2.0 OR Apache-2.0)'],
  'node_modules/fflate': ['0.8.3', 'MIT'],
  'node_modules/firebase': ['13.5.0', 'Apache-2.0'],
  'node_modules/fzstd': ['0.1.1', 'MIT'],
  'node_modules/idb': ['8.0.4', 'ISC'],
  'node_modules/katex': ['0.19.1', 'MIT'],
  'node_modules/preact': ['11.1.0', 'MIT'],
  'node_modules/re2js': ['2.10.0', 'MIT'],
  'node_modules/sql.js': ['1.15.2', 'MIT'],
  'node_modules/ts-fsrs': ['5.4.2', 'MIT'],
  'node_modules/tslib': ['2.8.1', '0BSD'],
  'node_modules/workbox-build': ['7.4.1', 'MIT'],
  'node_modules/workbox-core': ['7.4.1', 'MIT'],
  'node_modules/workbox-precaching': ['7.4.1', 'MIT'],
  'node_modules/workbox-routing': ['7.4.1', 'MIT'],
  'node_modules/workbox-strategies': ['7.4.1', 'MIT'],
  'node_modules/workbox-window': ['7.4.1', 'MIT'],
};

for (const [name, [version, license]] of Object.entries(expected)) {
  const pkg = packages[name];
  if (!pkg || pkg.version !== version || pkg.license !== license) {
    throw new Error(
      `${name} notice is stale: expected ${version} (${license}), found ${pkg?.version ?? 'missing'} (${pkg?.license ?? 'missing'}).`,
    );
  }
}

console.log(`License metadata present for all ${entries.length} locked packages.`);
console.log(`Production license allowlist passed for ${production.length} packages.`);
console.log(`Third-party notice versions verified for ${Object.keys(expected).length} packages.`);
