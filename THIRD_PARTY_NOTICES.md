# Third-party notices

This file identifies third-party code and behavioral references used by the project. It supplements the root `LICENSE`, `LICENSE-MIT`, and the individual license texts in `licenses/`. It does not replace those license terms.

For a file-by-file comparison of retained upstream material and project additions, see [docs/licensing-provenance.md](docs/licensing-provenance.md).

## Original application upstream

This project originated as a fork of [`mlynchdev/anki-flashcards-web`](https://github.com/mlynchdev/anki-flashcards-web).
It is now an independent product, developed on its own roadmap and
released on its own schedule; the upstream notice below is retained for
the portions that originated there.

Copyright (c) 2026 Mark Lynch.

Retained upstream portions are licensed under the MIT License. The complete original copyright and permission notice is preserved in [`LICENSE-MIT`](LICENSE-MIT).

## FSRS implementation

[`src/core/fsrs.ts`](src/core/fsrs.ts) retains the FSRS-6 TypeScript port from the original upstream and includes adaptations based on these permissively licensed implementations:

### ts-fsrs

- Project: [open-spaced-repetition/ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs)
- Reference version: 5.4.2 (commit `bb71e35a2f5af5a5ac6cce9ef7c41ad24855721d`)
- Copyright: Copyright (c) 2026 Open Spaced Repetition
- License: MIT
- License text: [`licenses/MIT.txt`](licenses/MIT.txt)
- Upstream license: [v5.4.2/LICENSE](https://github.com/open-spaced-repetition/ts-fsrs/blob/v5.4.2/LICENSE)

The project uses this implementation as an FSRS-6 reference and development cross-check.

### fsrs-rs

- Project: [open-spaced-repetition/fsrs-rs](https://github.com/open-spaced-repetition/fsrs-rs)
- Reference version: 6.6.2 (commit `6088949b99d44f46f5328fd7289d209b9a842b68`)
- Copyright: Copyright (c) 2023, Open Spaced Repetition
- License: BSD 3-Clause
- License text: [`licenses/BSD-3-Clause.txt`](licenses/BSD-3-Clause.txt)
- Upstream license: [v6.6.2/LICENSE](https://github.com/open-spaced-repetition/fsrs-rs/blob/v6.6.2/LICENSE)

In particular, `memoryFromSm2()` follows the `memory_state_from_sm2` conversion in the v6.6.2 Rust implementation. The 17-weight to 21-weight parameter migration is documented in the source and cross-checked against the FSRS implementations.

### Function-by-function provenance

The original upstream file (mlynchdev/anki-flashcards-web commit
`35fc09da0495dc39c99908c4e093fe92b862f5bd`, 149 lines) described itself as
"ported from ts-fsrs / fsrs-rs" without naming versions; 142 of the current
211 lines are that retained MIT-licensed code. The v5.4.2 / v6.6.2 pins
above are the versions this audit compared against. Classifications rest on
naming, structure, comments, and history, not on matching formulas or
outputs alone: **adapted** = upstream structure/naming retained with local
changes; **translated** = same algorithm carried across languages/APIs;
**formula-from-spec** = FSRS-6 formula whose source is indistinguishable;
**independent** = no counterpart in ts-fsrs/fsrs-rs.

| Local (`src/core/fsrs.ts`) | Classification | Upstream counterpart |
|---|---|---|
| `DEFAULT_W` | Adapted (values copied) | ts-fsrs `packages/fsrs/src/constant.ts` `default_w`; fsrs-rs `src/inference.rs` `DEFAULT_PARAMETERS` (all 21 values identical in both) |
| `S_MIN` / `S_MAX` | Adapted | ts-fsrs `constant.ts`; fsrs-rs `src/simulation.rs` (same names and values) |
| `W_BOUNDS` | Adapted | ts-fsrs `constant.ts` `CLAMP_PARAMETERS`; fsrs-rs `src/parameter_clipper.rs` `clip_parameters_in_place` (all 21 pairs match; local table omits the dynamic `w17*w18` ceiling and the short-term toggle) |
| `MemoryState` | Adapted | fsrs-rs `src/inference.rs` `struct MemoryState`; ts-fsrs `models.ts` `FSRSState` |
| `clamp` (internal) | Formula-from-spec | ts-fsrs `packages/fsrs/src/help.ts` `clamp` (generic idiom) |
| `normalizeWeights` | Adapted (hybrid) | ts-fsrs `default.ts` `migrateParameters` + `clipParameters`; fsrs-rs `src/model.rs` `check_and_fill_parameters` + `clip_parameters`. Local: no `toFixed(8)` rounding, invalid input returns defaults, migrated `w[19]=0` exempt from the 0.01 floor |
| `decayFactor` | Adapted | ts-fsrs `algorithm.ts` `computeDecayFactor` (same `{decay, factor}` shape; local drops `roundTo`) |
| `retrievability` | Adapted | ts-fsrs `algorithm.ts` `forgetting_curve`; fsrs-rs `model.rs` `power_forgetting_curve` |
| `intervalFor` | Translated / adapted | fsrs-rs `model.rs` `next_interval` (unrounded algebraic form) |
| `initStability` | Adapted | ts-fsrs `algorithm.ts` `init_stability` (the 0.1 floor is ts-fsrs-specific) |
| `initDifficulty` | Formula-from-spec | ts-fsrs `init_difficulty`; fsrs-rs `model.rs` `init_difficulty` (identical formula) |
| `nextDifficulty` | Adapted | ts-fsrs `next_difficulty` + `linear_damping` + `mean_reversion`; fsrs-rs `model.rs` equivalents |
| `nextRecallStability` | Adapted (hybrid) | ts-fsrs `next_recall_stability`; fsrs-rs `model.rs` `stability_after_success` (`hardPenalty`/`easyBonus` naming follows fsrs-rs) |
| `nextForgetStability` | Adapted (hybrid) | fsrs-rs `model.rs` `stability_after_failure`; ts-fsrs `next_forget_stability` |
| `nextShortTermStability` | Adapted (hybrid) | ts-fsrs `next_short_term_stability`; fsrs-rs `model.rs` `stability_short_term` |
| `nextMemoryState` | Adapted | ts-fsrs `algorithm.ts` `FSRSAlgorithm.next_state`; fsrs-rs `model.rs` `step` |
| `difficultyShifted` | Independent of ts-fsrs/fsrs-rs | No counterpart in either; one-line formula matching Anki's documented revlog factor encoding (see the Anki section) |
| `memoryFromSm2` | Translated / adapted | fsrs-rs `src/inference.rs` `FSRS::memory_state_from_sm2`, verified against its `test_memory_from_sm2` fixtures. No ts-fsrs equivalent |

## Bundled runtime libraries

The following packages contribute code to the production bundle or the generated service worker, verified against a production build's source maps.

| Package | Version | License | Copyright / attribution |
|---|---:|---|---|
| [@firebase/app](https://github.com/firebase/firebase-js-sdk) | 0.16.8 | Apache-2.0 | Copyright Google LLC |
| [@firebase/auth](https://github.com/firebase/firebase-js-sdk) | 1.13.12 | Apache-2.0 | Copyright Google LLC |
| [@firebase/component](https://github.com/firebase/firebase-js-sdk) | 0.7.6 | Apache-2.0 | Copyright Google LLC |
| [@firebase/firestore](https://github.com/firebase/firebase-js-sdk) | 4.21.0 | Apache-2.0 | Copyright Google LLC |
| [@firebase/logger](https://github.com/firebase/firebase-js-sdk) | 0.5.2 | Apache-2.0 | Copyright Google LLC |
| [@firebase/util](https://github.com/firebase/firebase-js-sdk) | 1.15.4 | Apache-2.0 | Copyright Google LLC |
| [@firebase/webchannel-wrapper](https://github.com/firebase/firebase-js-sdk) | 1.0.7 | Apache-2.0 | Copyright Google LLC |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.1 | MPL-2.0 OR Apache-2.0; this project selects the Apache-2.0 option | Cure53 and contributors |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.3 | MIT | Copyright (c) 2026 Arjun Barrett |
| [Firebase JS SDK](https://github.com/firebase/firebase-js-sdk) (`firebase/app`, `firebase/auth`, `firebase/firestore` entry points) | 13.5.0 | Apache-2.0 | Copyright Google LLC |
| [fzstd](https://github.com/101arrowz/fzstd) | 0.1.1 | MIT | Copyright (c) 2020 Arjun Barrett |
| [KaTeX](https://github.com/KaTeX/KaTeX) (including its bundled fonts and the mhchem contrib extension) | 0.19.1 | MIT | Copyright (c) 2013-2020 Khan Academy and other contributors |
| [idb](https://github.com/jakearchibald/idb) | 8.0.4, plus the nested 7.1.1 copy shipped via `@firebase/app` | ISC | Copyright (c) 2016 Jake Archibald |
| [Preact](https://github.com/preactjs/preact) | 11.1.0 | MIT | Copyright (c) 2015-present Jason Miller |
| [re2js](https://github.com/le0pard/re2js) (via `@firebase/firestore`) | 2.10.0 | MIT | Copyright (c) 2023 Oleksii Vasyliev |
| [sql.js](https://github.com/sql-js/sql.js) | 1.15.2 | MIT | Copyright (c) 2017 sql.js authors; see upstream AUTHORS |
| [tslib](https://github.com/microsoft/tslib) (via `@firebase/firestore`) | 2.8.1 | 0BSD | Copyright (c) Microsoft Corporation |
| [Workbox](https://github.com/GoogleChrome/workbox) (`workbox-core`, `workbox-precaching`, `workbox-routing`, `workbox-strategies`, `workbox-window`) | 7.4.1 | MIT | Copyright 2018 Google LLC |

This table is the shipped set verified against a production build's source
maps; the full generated inventory, including production-tree packages that
tree-shaking excludes and build-only/optional packages, is in
[`docs/dependency-inventory.md`](docs/dependency-inventory.md).

The `sql.js` package embeds SQLite. SQLite is in the public domain; see [sqlite.org/copyright](https://www.sqlite.org/copyright.html).

The `@types/trusted-types` 2.0.7 package is present in the production dependency tree for type declarations only; no code from it ships.

### Runtime license texts

- MIT: [`licenses/MIT.txt`](licenses/MIT.txt)
- ISC: [`licenses/ISC.txt`](licenses/ISC.txt)
- Apache-2.0: [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt)
- 0BSD: [`licenses/0BSD.txt`](licenses/0BSD.txt) (tslib)
- BSD-3-Clause: [`licenses/BSD-3-Clause.txt`](licenses/BSD-3-Clause.txt) (adapted fsrs-rs code, above)

DOMPurify is dual-licensed under MPL-2.0 or Apache-2.0. This project relies on the Apache-2.0 option and includes that license text above. The Workbox runtime generated into the service worker is covered by the MIT notice listed in the table. This file, `LICENSE`, `LICENSE-MIT`, and the `licenses/` texts are emitted into the deployed app and precached by the service worker, so they are readable offline from Settings without external links.

## Development and build dependencies

The complete version and license metadata for the locked dependency graph is recorded in `package-lock.json` and inventoried in [`docs/dependency-inventory.md`](docs/dependency-inventory.md): 648 locked entries (137 production-tree, 511 build-only, 100 of the build-only entries optional per-platform binaries). Of these, 23 packages ship in the bundle (above; five are Workbox packages from the build tree) and 119 production-tree entries are excluded by tree-shaking. All entries have license metadata. The non-development entries are MIT, ISC, BSD-3-Clause, 0BSD, or Apache-2.0 (including the DOMPurify dual license and Firebase, listed above).

Development-only tooling includes additional license families that are not included in the production application bundle:

- Lightning CSS and platform packages: MPL-2.0.
- caniuse-lite: CC-BY-4.0.
- Several command-line tooling packages: BlueOak-1.0.0.
- Other development tools use MIT, ISC, BSD, or Apache-2.0.

These are build, test, or optional platform dependencies. Their presence in the development lockfile does not mean their source or binaries are included in the deployed PWA. The license check script verifies that all lockfile entries have license metadata and that production dependency licenses remain within the reviewed allowlist. Re-run it after dependency updates:

```sh
npx vite build --sourcemap --outDir /tmp/flashcards-dist-audit
node scripts/license-inventory.mjs --dist /tmp/flashcards-dist-audit --write
npm run check:licenses
```

`check:licenses` fails if any shipped package's locked version or license
drifts from the table above, so a dependency update cannot silently inherit
stale attribution.

## Anki behavioral reference and trademark

[Anki](https://github.com/ankitects/anki) is licensed under the GNU Affero General Public License, version 3 or later, with separately licensed components documented by its maintainers. The reviewed reference is pinned to Anki commit [`febb91b990ff4f818ca7f7837ace47e51de2f724`](https://github.com/ankitects/anki/commit/febb91b990ff4f818ca7f7837ace47e51de2f724), including [`rslib/src/scheduler/fsrs/memory_state.rs`](https://github.com/ankitects/anki/blob/febb91b990ff4f818ca7f7837ace47e51de2f724/rslib/src/scheduler/fsrs/memory_state.rs).

The TypeScript scheduler is a separate implementation written to reproduce Anki scheduling behavior. In particular, `memoryFromRevlog()` implements the same truncated-history and memory-state reconstruction behavior using a different TypeScript data flow from Anki's Rust implementation. Anki is a behavioral reference, not a code dependency.

Earlier releases shipped three pieces of Anki-derived expression: the schema-11 table definitions in the package exporter, the built-in Image Occlusion note type's templates, styling, and reviewer script, and card-review styling modelled on Anki's. Those have been replaced with independently written equivalents that preserve Anki interoperability: the exporter's schema definitions, the Image Occlusion templates/CSS/script in `src/core/notetypes.ts`, and the card-review rules in `src/ui/CardView.tsx` are this project's own expression. A stored built-in Image Occlusion note type that still carries the earlier template untouched is updated to the current one on load; a customised template is left as the user's own data.

What remains shared with Anki is the functional contract interoperability requires, retained by name because the other side looks it up by name: schema-11 table, column, and index names, column order, and column types; Image Occlusion field names and order, the stock-kind marker, and field tags; the `{{cN::image-occlusion:...}}` shape syntax; the `image-occlusion-container`, `image-occlusion-canvas`, and `toggle` element ids and the mask CSS variable names; the `anki.imageOcclusion.setup()` reviewer entry point the template script calls; and template-facing class and id names such as `typeGood`/`typeBad`/`typeMissed` and `hr#answer`. Note types and templates imported from a user's own packages are preserved as that user's data, so an imported package can still contain template material its author put there; that material is not part of this project's source.

This is a provenance statement, not a legal opinion on every possible non-literal adaptation, and not a certification. Any future source-level reuse from Anki requires a separate AGPL review before it is added.

Anki is a trademark of Ankitects Pty Ltd. Flashcards is an independent project and is not affiliated with or endorsed by Ankitects. The application uses Anki-related names only to describe file-format and scheduling compatibility; it does not use Anki's name or logo as its product branding.

## Unresolved ambiguities

Reported separately, per the audit's scope; none of these is a legal
certification, and qualified legal review has not been obtained.

- Which ts-fsrs/fsrs-rs versions the original upstream author consulted is
  not recorded in that repository; the function table above compares
  against the pinned v5.4.2 / v6.6.2, which is what the current notices
  claim.
- Several FSRS functions are indistinguishable between ts-fsrs and fsrs-rs
  because both implement the same FSRS-6 specification with the same
  values; those are credited to both rather than attributed by guess.
- `difficultyShifted()` has no ts-fsrs/fsrs-rs counterpart; it is a
  one-line formula matching Anki's documented revlog factor encoding. The
  Anki section above records the behavioral-reference position; any
  source-level reuse from Anki would need a separate AGPL review first.
- The generic license texts in `licenses/` are paired with the copyright
  lines in the tables above rather than reproducing each package's own
  license file verbatim.

## Project licenses

- Original upstream portions: [MIT](LICENSE-MIT).
- The combined project and new contributions: [GNU GPL-3.0-only](LICENSE).

This notice is an attribution and dependency record, not a legal opinion or certification of every possible distribution scenario.
