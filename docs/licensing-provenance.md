# Licensing Provenance

## Purpose

This document records the file-level provenance comparison used to distinguish retained MIT-licensed upstream material from project additions in this repository. It is an audit record, not a legal opinion.

## License structure

- The combined Flashcards project and its original contributions are distributed under **GNU GPL-3.0-only**, as stated in the root [LICENSE](../LICENSE).
- The project originated from code in [mlynchdev/anki-flashcards-web](https://github.com/mlynchdev/anki-flashcards-web), which was MIT-licensed.
- The original upstream MIT license text is preserved verbatim as [LICENSE-MIT](../LICENSE-MIT). Its blob is identical to the upstream repository's original `LICENSE`.
- Retained upstream material remains subject to its MIT license and notice requirements. The combined project is distributed under GPL-3.0-only; the MIT license is compatible with that distribution.
- Third-party packages and separately sourced implementations retain their own licenses. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and the [licenses directory](../licenses/).

## Fork origin and independence

Flashcards began as a fork of
[mlynchdev/anki-flashcards-web](https://github.com/mlynchdev/anki-flashcards-web)
and is now an independent product, developed on its own roadmap and
released on its own schedule. That independence does not change the
license position recorded here: the upstream MIT copyright and permission
notice is retained in [LICENSE-MIT](../LICENSE-MIT) for retained upstream
portions, and this project's original contributions are GPL-3.0-only
under the root [LICENSE](../LICENSE).

## Comparison method and reference points

The comparison uses Git tree blob identifiers, which identify exact file contents.

- **This repository:** `stevenfarless/flashcards`, branch `main` at
  `9663d52` (180 tracked files) plus the two license texts added with
  this refresh, `licenses/OFL-1.1.txt` and `licenses/PSF-2.0.txt`,
  for the 182-file snapshot counted below; compared 2026-12-29. (The
  previous comparison was against `273155a` with the #38
  Cloudflare-sync retirement applied; the
  upstream reference is unchanged, and the exact-match files below are
  unchanged since that comparison.) The retirement removed the
  retained upstream files
  `worker/access.ts`, `worker/index.ts`, `worker/syncStore.ts`,
  `worker/tsconfig.json`, `wrangler.jsonc`, `schema.sql`,
  `src/sync/protocol.ts`, and `tests/sync.test.ts`, so they no longer
  appear in the lists below. Removing upstream material does not change
  the notice position for what remains: `LICENSE-MIT` is retained.
- **Upstream reference:** `mlynchdev/anki-flashcards-web`, commit [`9c916f14a76f6571ceb12839f3632276a35508c4`](https://github.com/mlynchdev/anki-flashcards-web/commit/9c916f14a76f6571ceb12839f3632276a35508c4), dated 2026-10-29.
- The upstream reference is the snapshot immediately after the upstream project added cross-subdeck review ordering. It is used as a reproducible comparison point, not as a claim that no earlier or later upstream material exists.
- The comparison covers tracked regular files in the two Git trees. It does not classify untracked local files, generated build output, dependency package contents, or code copied from sources other than this upstream repository.

At the compared snapshots, this repository contains **182 tracked files** and the upstream reference contains **70**. The path-and-blob comparison produces:

| Classification | Files | Meaning |
|---|---:|---|
| Exact same path and content | 6 | The current file is byte-for-byte identical to the upstream reference file. |
| Same path, different content | 54 | The path existed upstream, but the current file has changed. Its retained upstream portions and later additions require line-level review. |
| No same-path upstream file | 122 | No file at that path exists in the upstream reference. This alone does not prove that every line was independently written. |
| Exact content moved to a new path | 1 | A file has the same blob as an upstream file but a different path. This is also counted under “No same-path upstream file.” |

## Exact upstream matches

These current files have the same path and exact content as the upstream reference. They are retained upstream material and are covered by the preserved MIT license.

- `public/apple-touch-icon.png`
- `public/icon-192.png`
- `public/icon-512.png`
- `public/icon.svg`
- `tests/search.test.ts`
- `tsconfig.json`

### Exact file moved or renamed

- Upstream `LICENSE` → current `LICENSE-MIT`. The contents are byte-for-byte identical. The current root `LICENSE` has a different purpose and contains the project's GPL-3.0-only license.

## Upstream paths that have changed

The following paths existed in the upstream reference but have different contents in the current repository.

### Source and test files

- `src/core/collection.ts`
- `src/core/db.ts`
- `src/core/fsrs.ts`
- `src/core/notetypes.ts`
- `src/core/optimizer.ts`
- `src/core/optimizer.worker.ts`
- `src/core/optimizerClient.ts`
- `src/core/scheduler.ts`
- `src/core/search.ts`
- `src/core/stats.ts`
- `src/core/template.ts`
- `src/core/time.ts`
- `src/core/types.ts`
- `src/importers/ankidb.ts`
- `src/importers/apkg.ts`
- `src/importers/backup.ts`
- `src/importers/csv.ts`
- `src/importers/sqljs.ts`
- `src/main.tsx`
- `src/styles.css`
- `src/sync/client.ts`
- `src/ui/App.tsx`
- `src/ui/Browse.tsx`
- `src/ui/CardInfo.tsx`
- `src/ui/CardView.tsx`
- `src/ui/DeckList.tsx`
- `src/ui/DeckOptions.tsx`
- `src/ui/Editor.tsx`
- `src/ui/Filtered.tsx`
- `src/ui/Import.tsx`
- `src/ui/Manage.tsx`
- `src/ui/Settings.tsx`
- `src/ui/Stats.tsx`
- `src/ui/Study.tsx`
- `src/ui/components.tsx`
- `src/ui/state.ts`
- `src/ui/stats.css`
- `src/ui/sync.ts`
- `tests/apkg.test.ts`
- `tests/collection.test.ts`
- `tests/fsrs.test.ts`
- `tests/optimizer.test.ts`
- `tests/scheduler.test.ts`
- `tests/stats.test.ts`

### Configuration, metadata, and other files

- `.claude/launch.json`
- `.gitignore`
- `LICENSE`
- `README.md`
- `index.html`
- `package-lock.json`
- `package.json`
- `scripts/check-dist.mjs`
- `scripts/make-icons.mjs`
- `vite.config.ts`

These files have upstream lineage. The current versions may contain retained MIT-licensed material, GPL-licensed project changes, or both. A path-level hash comparison cannot establish the exact line-by-line boundary. Do not interpret the whole current file as newly written GPL-only code merely because its blob differs from upstream.

The existing FSRS audit in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) provides a more detailed function-level analysis for `src/core/fsrs.ts` and identifies 142 of its current 212 lines as retained MIT-licensed code. That specific analysis should be maintained when the file changes.

## Files with no same-path upstream counterpart

The following current paths do not exist at the same path in the pinned upstream reference.

### Application source files

- `src/core/accounts.ts`
- `src/core/auth.ts`
- `src/core/deviceMeta.ts`
- `src/core/event-order.ts`
- `src/core/imageOcclusion.ts`
- `src/core/noteMerge.ts`
- `src/core/pendingDeletion.ts`
- `src/core/replay.ts`
- `src/core/simulator.ts`
- `src/core/storage.ts`
- `src/core/typeanswer.ts`
- `src/exporters/apkg.ts`
- `src/firebase.ts`
- `src/importers/limits.ts`
- `src/sync/firestoreBackend.ts`
- `src/sync/firestoreState.ts`
- `src/sync/firestoreTransport.ts`
- `src/ui/Auth.tsx`
- `src/ui/ChangeNotetype.tsx`
- `src/ui/DeckDetail.tsx`
- `src/ui/GuidedTour.tsx`
- `src/ui/ImageOcclusionEditor.tsx`
- `src/ui/cardCss.ts`
- `src/ui/deckUtil.ts`
- `src/ui/install.ts`
- `src/ui/math.ts`
- `src/ui/session.ts`
- `src/ui/sheets.tsx`
- `src/ui/swUpdate.ts`
- `src/ui/tts.ts`

### Tests

- `tests/account-deletion.test.ts`
- `tests/apkg-export.test.ts`
- `tests/auth-accounts.test.ts`
- `tests/auth-screen.test.ts`
- `tests/backup-restore.test.ts`
- `tests/cardCss.test.ts`
- `tests/change-notetype-ui.test.ts`
- `tests/cloze.test.ts`
- `tests/colpkg-export.test.ts`
- `tests/csp.test.ts`
- `tests/deck-delete-undo.test.ts`
- `tests/deck-options-ui.test.ts`
- `tests/delete-notetype-ui.test.ts`
- `tests/device-meta.test.ts`
- `tests/effect-drain.test.ts`
- `tests/export-round-trip.test.ts`
- `tests/firestore-backend-query.test.ts`
- `tests/firestore-rules.test.ts`
- `tests/firestore-sync.test.ts`
- `tests/fsrs-extras.test.ts`
- `tests/guided-tour-flow.test.ts`
- `tests/guided-tour.test.ts`
- `tests/image-occlusion-ui.test.ts`
- `tests/image-occlusion.test.ts`
- `tests/import-limits.test.ts`
- `tests/io-template-migration.test.ts`
- `tests/load-balancer.test.ts`
- `tests/math.test.ts`
- `tests/notetypes.test.ts`
- `tests/number-row.test.ts`
- `tests/pending-deletion-ui.test.ts`
- `tests/pwa.test.ts`
- `tests/queue-order.test.ts`
- `tests/quota-banner.test.ts`
- `tests/redesign-decks.test.ts`
- `tests/redesign-pr4.test.ts`
- `tests/redesign-shell.test.ts`
- `tests/redesign-study.test.ts`
- `tests/replay.test.ts`
- `tests/review-events-sync.test.ts`
- `tests/revlog-dedup-undo-stack.test.ts`
- `tests/setup.ts`
- `tests/storage-warning-copy.test.ts`
- `tests/storage.test.ts`
- `tests/sync-status.test.ts`
- `tests/time.test.ts`
- `tests/tts.test.ts`
- `tests/typeanswer.test.ts`
- `tests/zero-card-notes.test.ts`

### Documentation and repository governance

- `.github/ISSUE_TEMPLATE/bug_report.md`
- `.github/ISSUE_TEMPLATE/feature_request.md`
- `.github/PULL_REQUEST_TEMPLATE.md`
- `.github/copilot-instructions.md`
- `.github/workflows/ci.yml`
- `.github/workflows/pages.yml`
- `AGENTS.md`
- `CLAUDE.md`
- `THIRD_PARTY_NOTICES.md`
- `docs/adr/0001-deterministic-fuzz-seed.md`
- `docs/adr/0002-load-balancer-snapshot-pinning.md`
- `docs/adr/0003-katex-for-latex.md`
- `docs/dependency-audit.md`
- `docs/dependency-inventory.md`
- `docs/export-round-trip.md`
- `docs/firebase-auth.md`
- `docs/firebase-sync.md`
- `docs/glossary.md`
- `docs/ios-storage.md`
- `docs/licensing-provenance.md`
- `docs/privacy.md`
- `docs/release-checklist.md`
- `docs/scheduler-parity.md`
- `docs/screenshots/browse-phone.png`
- `docs/screenshots/decks-desktop.png`
- `docs/screenshots/decks-phone.png`
- `docs/screenshots/stats-phone.png`
- `docs/screenshots/study-desktop.png`
- `docs/screenshots/study-phone.png`
- `docs/self-hosting.md`

### Other project files

- `LICENSE-MIT`
- `firebase.json`
- `firestore.indexes.json`
- `firestore.rules`
- `licenses/0BSD.txt`
- `licenses/Apache-2.0.txt`
- `licenses/BSD-3-Clause.txt`
- `licenses/ISC.txt`
- `licenses/MIT.txt`
- `licenses/OFL-1.1.txt`
- `licenses/PSF-2.0.txt`
- `scripts/check-licenses.mjs`
- `scripts/license-inventory.mjs`

These files are classified as project additions for this repository's licensing record, subject to the limitations below. Their absence from the pinned upstream tree is not proof that no code or text was adapted from another source. Separately licensed third-party material must continue to be identified in the third-party notices.

## How to interpret the classifications

1. **Exact upstream match:** treat the file as retained MIT-licensed upstream material. Preserve the upstream copyright and permission notice.
2. **Changed upstream path:** treat it as a file with mixed or unresolved provenance until a source-level review identifies which portions were retained and which were added or rewritten. Preserve the MIT notice and distribute the combined project under GPL-3.0-only.
3. **No same-path upstream counterpart:** treat it as a project addition under GPL-3.0-only unless another source, author, or license is identified.
4. **Third-party dependency or reference implementation:** follow its own license and attribution terms, regardless of whether its files appear in the upstream comparison.

A file can contain material from more than one source. File-level labels are a practical inventory, not a substitute for the applicable license text or a source-level provenance review.

## Remaining work and limitations

This comparison makes the file-level boundary more transparent, but it does not complete a line-by-line copyright audit of every changed upstream file. The main unresolved group is the **54 changed upstream paths** listed above. The highest-value next step is to review those source files against the pinned upstream versions and record retained sections, rewritten sections, and independent additions where that distinction can be supported by history or code comparison.

The current record also does not certify the provenance of every algorithmic similarity. In particular:

- The FSRS implementation has its own function-by-function provenance analysis in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
- The project documents its use of fsrs-rs as an algorithmic reference and records the applicable BSD-3-Clause license.
- Anki is documented as a behavioral reference. The notices state that no Anki source files are vendored.
- Runtime and development dependency licenses are inventoried separately in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and [dependency-inventory.md](dependency-inventory.md).

Re-run this comparison whenever upstream code is imported or the repository's licensing structure changes. Update the reference commit and all counts when refreshing the audit. Do not infer a license from a filename, directory, or Git author alone.
