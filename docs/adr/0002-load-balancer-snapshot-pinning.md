# 0002: Load-balancer inputs are pinned into the review event

Date: 2026-12-14
Status: accepted

## Context

The load balancer (#176) picks a fuzzed interval by weighing the
preset's due counts on each candidate day, plus easy-day and sibling
modifiers. That makes the outcome depend on collection state at answer
time, which no other device can reconstruct later: by replay time the
counts have moved on, and under concurrency the replayed base state
differs from the one the answering device saw. Replay recomputes
outcomes from pinned scheduler inputs (elapsed days, fuzz-seed reps,
config snapshot); an unpinned balancer would recompute a different
interval on each device and break convergence.

The alternatives were pinning the chosen interval (an output, which
would override recomputation even when a concurrent review changed the
raw interval the bounds are drawn around) or not balancing at all on
the answer path (giving up Anki's default behavior).

## Decision

Pin the balancer's inputs into the review event as
`sched.loadBalancer`: the preset's due counts by day offset from the
answer day (99 entries), and the answered note's due-day offsets when
sibling dispersion applied. Easy days need no separate pin; they ride
in the already-pinned config snapshot. Replay passes the snapshot back
into the scheduler, which makes the same weighted pick from the same
seeded draw. Events written before the balancer carry no snapshot and
replay with the uniform draw that computed them, so `candidate-1` and
`candidate-2` stay in `SUPPORTED_SCHED_VERSIONS`; new events are
`candidate-3`, and older builds freeze those cards' replay until
updated, which is the existing version-gate behavior.

## Consequences

- Cross-device replay stays deterministic with the balancer on,
  including concurrent answers to the same card.
- Each review event grows by roughly a hundred small integers when the
  balancer is on. That is the price of recomputing rather than
  trusting a cached result, consistent with the existing pinning
  design.
- Changing the snapshot's meaning later is a one-way door: it needs a
  scheduler-version bump and a convergence argument for events carrying
  the old snapshot, like the fuzz-seed derivation in ADR 0001.
