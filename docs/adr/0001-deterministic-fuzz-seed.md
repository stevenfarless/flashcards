# 0001: Fuzz is seeded by stable card UID, not Anki's numeric-ID RNG

Date: 2026-12-12
Status: accepted (recorded during the #87 audit; the behavior predates
this record)

## Context

Anki draws interval fuzz from an RNG seeded by the card's numeric ID
and repetition count. In this app, numeric card IDs are local
IndexedDB keys and differ between a user's devices; the stable
cross-device identity is the card UID. Review events sync between
devices and replay deterministically: every device recomputes the
outcome from the pinned scheduler inputs, including the fuzz draw.
If the draw depended on the local numeric ID, devices would compute
different intervals for the same review and diverge.

## Decision

Seed fuzz from the stable card UID (FNV-1a hash) and the repetition
count at answer time, using a small deterministic generator
(`seededRandom` in `src/core/scheduler.ts`). The answer path pins the
seed and reps into the review event, so replay draws the identical
value. Fuzz bounds and distribution follow Anki's; the exact sequence
does not, and the same card can receive a different fuzzed interval
here than in Anki, within the same bounds.

Any change to scheduler outcomes for identical inputs, including this
seed derivation, bumps the pinned scheduler version
(`SCHED_VERSIONS`); older versions stay in
`SUPPORTED_SCHED_VERSIONS` only while replaying them under the current
code is known to converge.

## Consequences

- Cross-device replay is deterministic regardless of local IDs,
  delivery order, or which device recorded the review.
- Exact interval-for-interval parity with Anki is impossible for
  fuzzed intervals; parity claims cover bounds, formulas, and
  distributions, documented in `docs/scheduler-parity.md`.
- Changing the seed derivation later is a one-way door: it changes
  replayed outcomes for existing events in fuzz-sensitive cases and
  needs a scheduler-version bump plus a convergence argument for the
  old version.
