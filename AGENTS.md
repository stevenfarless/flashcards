# Agent Instructions

This file is the authoritative, repository-specific instruction set for every human or AI coding agent working in this repository. It is written to be tool-neutral. ChatGPT, Muse, Freebuff, Claude, GitHub Copilot, and other agents should follow it whenever they work on this project.

These instructions do not guarantee that every product automatically discovers this file. If your tool does not load `AGENTS.md` automatically, open and read it before doing repository work. Do not assume another agent has access to your conversation history.

## 1. Project identity and goals

Flashcards is an independent, open-source, Anki-compatible spaced-repetition application. It is a Progressive Web App for iPhone and desktop browsers. The mobile and desktop interfaces have equal priority; neither is a reduced version of the other. Its goals include reliable Anki package compatibility, accurate scheduling, local-first data ownership, useful offline behavior, and a capable interface without requiring a paid subscription.

Read `README.md` before making changes. Consult the relevant files under `docs/`, the source code, tests, GitHub issues, and project board when they bear on the task.

The live project URL and deployment details are maintained in `README.md`. Do not assume a deployment succeeded merely because a commit was pushed.

## 2. Sources of truth and instruction precedence

Use this order when resolving project facts:

1. The user's explicit instruction for the current task, provided it does not conflict with safety or repository integrity.
2. This `AGENTS.md` for shared agent behavior and project constraints.
3. The current implementation and executable tests for what the software actually does.
4. Current, task-relevant project documentation.
5. Git history and issue/PR discussion for the rationale and history of decisions.

The README is the user-facing project overview, not a substitute for inspecting implementation details. Documentation can become stale. When documentation conflicts with source code, tests, configuration, or other current documentation, investigate the discrepancy. Do not silently choose whichever statement is convenient. Correct stale documentation when it is within the task's scope, and report unresolved conflicts.

Do not treat an issue, roadmap item, old plan, or previous AI response as proof that a feature is implemented. Verify it.

## 3. Independent and interchangeable agents

Agents are interchangeable contributors. A task may begin with one tool and continue later with another. Assume no access to prior conversations, hidden model memory, or another tool's internal notes.

Before work:

1. Read this file and the relevant project documentation.
2. Inspect the current branch, working tree, recent commits, and relevant open issues/PRs when available.
3. Identify the current implementation before proposing a replacement.
4. Check whether another contributor's work is in progress. Preserve all unrelated changes.
5. Reconstruct only the context needed for the task; do not invent missing history.

During work:

- Keep changes focused and compatible with existing conventions.
- Do not overwrite, revert, or reformat unrelated work.
- Record important new architectural decisions in the appropriate documentation.
- Update documentation when behavior, constraints, setup, or verification procedures change.
- If a task cannot be completed, leave a precise account of what changed, what remains, what failed, and how to verify or continue.

Before handing work to another agent, leave the repository in a clean, understandable state. Prefer committed, reviewable changes. If work must remain uncommitted, clearly identify every changed file and the reason it remains uncommitted. Do not use a separate AI handoff log as a substitute for Git history or durable project documentation.

## 4. Investigation versus implementation

Interpret task verbs carefully:

- **Inspect, review, audit, investigate, diagnose, explain:** investigation only. Do not modify files or create commits unless asked.
- **Fix, implement, update, address, refactor, improve:** make the necessary changes and verify them.
- **Commit, push, publish, release, deploy:** perform the specifically requested delivery steps when authorized and technically available.

Do not expand an investigation into implementation without authorization. Do not stop an implementation task immediately after editing files; verification is part of the task.

Ask a question only when a missing decision materially affects correctness, data safety, security, scope, or an irreversible action. Otherwise make a conservative, well-reasoned decision and proceed.

## 5. Project-specific hard constraints

These constraints apply unless the user explicitly changes them:

- Preserve local-first operation. A user must be able to use the app signed out, with collection data stored in IndexedDB.
- Keep authentication optional. Do not make account creation or sign-in a prerequisite for core local study, import, or review functionality.
- IndexedDB remains the local source of truth. Firestore is the sync transport; do not replace local persistence with Firestore persistence or make the app depend on a network connection for ordinary local use.
- The configured Firebase project for this app is `flashcards-ab977`. Never reuse another project's Firebase configuration or backend.
- Keep Firebase on the Spark/no-cost plan. Do not enable billing, migrate to Blaze, or introduce a paid Firebase requirement.
- Firebase Storage is out of scope and must remain unused. Images and audio imported from Anki packages remain local to the device that imported them. Do not introduce cloud media storage or imply that media sync exists.
- Preserve the durable local sync outbox and its retry/data-integrity guarantees. Quota exhaustion must not discard local reviews or pending sync events.
- Never commit Firebase environment values, credentials, private keys, tokens, or local `.env` files. Build-time `VITE_FIREBASE_*` configuration belongs in the documented local environment or GitHub Actions secrets. Public Firebase client identifiers are not authorization controls; Firestore security rules are the data access boundary.
- Do not add required API keys, paid services, mandatory accounts, ads, telemetry, or tracking without explicit user authorization.
- Do not introduce a backend, hosting provider, or subscription dependency when the existing static GitHub Pages architecture can meet the requirement.
- Preserve the current GitHub Pages project base path `/flashcards/` unless the deployment target is intentionally changed. Check Vite and workflow configuration together when changing deployment paths.
- Firestore is the only sync transport. The upstream Cloudflare Worker, D1 deck-content database, and Durable Object sync store were removed in #38 and were never deployed by this fork; deck content arrives by import or local creation. Do not revive a server sync or deck-content path without a deliberate, documented decision.
- Do not claim AnkiWeb synchronization, media synchronization, or feature parity for capabilities listed as unimplemented in `README.md`.

If a proposed change conflicts with one of these constraints, explain the conflict and do not implement it without explicit authorization.

## 6. Compatibility and data integrity

Anki compatibility and preservation of user collections are core requirements.

When touching import, export, storage, scheduling, sync, or migration code:

- Preserve existing user data and backward compatibility wherever possible.
- Treat `.apkg`, `.colpkg`, `.anki2`, SQLite, CSV/TSV, and JSON backup behavior as compatibility surfaces.
- Preserve note GUID behavior, note types, card templates, scheduling state, FSRS memory, review history, deck structure, tags, and media where the format supports them.
- Verify round trips, not only successful parsing or serialization.
- Do not silently discard unsupported fields or media. Surface limitations and errors clearly.
- Make migrations safe to retry. Prefer explicit versioning and tested migration paths.
- Consider duplicate imports, partial failures, interrupted writes, old backups, and large collections.
- Never run destructive migrations or bulk data transformations against user data without a tested rollback or recovery strategy.

For scheduling changes, verify behavior against Anki and the project's existing FSRS/SM-2 tests. Preserve the distinction between timestamps, day numbers, queue state, due values, and filtered-deck original due/position fields. Do not change scheduling semantics based on intuition alone.

For sync changes, inspect `docs/firebase-sync.md`, `firestore.rules`, `firestore.indexes.json`, and the sync tests. Preserve event identity, ordering, idempotency, outbox acknowledgment rules, tombstones, conflict handling, per-user isolation, and offline recovery. Client-side validation is not a security boundary.

## 7. Technology and architecture

The current stack is Vite, Preact, and TypeScript. The application uses IndexedDB, Firebase Authentication and Firestore for optional account sync, and browser-side import/export libraries. Confirm the actual dependency versions in `package.json` before relying on version-specific behavior.

The broad source layout is:

- `src/core/`: data model, collection, scheduling, search, statistics, optimizer.
- `src/importers/`: Anki packages, SQLite card stores, CSV, and JSON backups.
- `src/exporters/`: Anki package and collection export.
- `src/sync/`: Firestore synchronization.
- `src/ui/`: Preact screens and interface.
- `tests/`: automated tests.
- `docs/`: project behavior, constraints, and operational documentation.

Inspect the current tree because files and responsibilities may change. Do not assume this outline is exhaustive.

Prefer small, well-scoped changes and existing platform capabilities. Avoid unnecessary dependencies, broad rewrites, speculative abstractions, and duplicated implementations. Explain and document an architectural change when it affects future development or operational constraints.

## 8. UI, accessibility, and platform behavior

The mobile and desktop interfaces have equal priority. Both must be first-class: fully usable and well designed on iPhone Safari as an installed Home Screen web app and in desktop browsers. Do not treat either layout as an afterthought or a scaled version of the other.

For UI changes:

- Check narrow and wide layouts, touch targets, keyboard use, focus behavior, and screen-reader semantics.
- Preserve existing visual conventions and theme behavior.
- Avoid hover-only interactions.
- Account for iOS Safari and standalone PWA differences, including storage isolation, file selection, authentication redirects, audio playback, and service-worker updates where relevant.
- Do not claim offline support for a new flow until its network and cache dependencies have been examined and tested.
- Keep destructive actions clear and reversible where practical.

User-visible copy follows `docs/copy-style.md`: less is more, one fact
per short sentence, no em dashes or other banned patterns. Read it
before writing or reviewing copy, and use its checklist for
copy-changing PRs.

Protect card content and templates. Continue sanitizing untrusted HTML with the existing security approach. Do not enable arbitrary card JavaScript or unsafe HTML execution as a shortcut.

## 9. Code and documentation standards

- Follow existing TypeScript, Preact, CSS, and test conventions.
- Keep types precise; avoid `any` unless there is a documented, justified boundary.
- Handle errors explicitly and provide actionable user-facing messages.
- Avoid hidden global state and side effects that make persistence or scheduling difficult to test.
- Keep functions and modules focused.
- Comment on non-obvious invariants and compatibility behavior, not line-by-line mechanics.
- Do not add comments that merely restate the code.
- Update `README.md` and relevant files under `docs/` when user-visible behavior, supported formats, limitations, setup, or deployment changes.
- Keep documentation factual and aligned with the shipped implementation.
- Preserve existing third-party attribution and license notices. Check licensing before adding dependencies or copying upstream code.

Do not add AI attribution, AI-generated disclaimers, model names, or Co-Authored-By trailers to commits, pull requests, releases, changelogs, or published project documentation.

## 10. Required verification

Use the repository's scripts as the baseline. Before completing a code change, run the relevant targeted tests and, when practical, the full checks:

```bash
npm test
npm run typecheck
npm run build
npm run check:licenses
```

For Firestore rules changes, also run:

```bash
npm run test:rules
```

The rules test requires the environment documented by the project and may require Node 24 and the Firebase emulator. State clearly if that environment is unavailable.

The production build runs TypeScript checking, Vite, icon generation, and the distribution check. Do not claim a successful build unless the command actually completed successfully.

For changes affecting CI or deployment, inspect the relevant workflows under `.github/workflows/`. For changes affecting GitHub Pages, verify the configured base path and deployment workflow. A successful local build does not prove that GitHub Actions or the live deployment succeeded.

Never fabricate test output, command results, CI status, browser behavior, deployment status, file paths, commit hashes, or verification. Distinguish checks that passed, failed, were skipped, or could not be run.

## 11. Git and delivery

- Inspect `git status` and the current branch before editing or committing.
- Preserve existing user changes and untracked files.
- Do not reset, clean, force-push, rewrite shared history, or discard work without explicit authorization.
- Keep commits focused and use concise, descriptive messages.
- Use this published Git identity:

  - Name: `Steven`
  - Email: `125781365+stevenfarless@users.noreply.github.com`

- Do not add AI co-authorship or attribution.
- Verify the final diff and ensure no secrets, generated artifacts, or unrelated changes were included.
- Push only when requested or clearly authorized by the task.
- After pushing, verify the remote branch contains the intended commit. Check CI and deployment separately before reporting their status.

## 12. Completion report

When finishing a task, report only what is useful:

- Summary of changes and their purpose.
- Important decisions or compatibility implications.
- Tests and checks actually run, with results.
- Checks not run and why.
- Remaining risks, limitations, or follow-up work.
- Commit, branch, PR, and deployment details only when verified.

Do not use generic success claims. A task is complete when the requested result exists, relevant verification has been performed, the final diff has been reviewed, and remaining limitations are stated accurately.
