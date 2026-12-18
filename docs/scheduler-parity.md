# Scheduler parity with Anki

Status as of the #87 audit (2026-12-12), against Anki commit
`febb91b990ff4f818ca7f7837ace47e51de2f724` as a behavioral reference.
The scheduler in `src/core/scheduler.ts` is an independent TypeScript
implementation; no Anki source is copied or translated line by line.

## Confirmed gaps from #87: disposition

All ten gaps are implemented. PR #88 landed the first nine rows; the
rollover row also covers the fuzz interaction fixed afterwards (see
"Learning fuzz and rollover" below).

| Gap | Where | Test coverage |
| --- | --- | --- |
| Learning steps truncated to integer seconds; integer first-step Hard | `stepSecs`, `stepOutcome` | fractional-minute truncation; Hard averages / 1.5x cap |
| Deterministic learning fuzz, up to 25%, capped at 5 minutes | `learningInterval` | due timestamp bounds; raw label and revlog interval |
| Unfuzzed learning interval determines rollover conversion | `learningInterval` | raw interval crossing rollover; fuzz-only crossing stays intraday |
| Day-based learning revlog interval is positive days | `learningInterval` | `revlogIvl: 1` assertions above |
| Current-state `lastIvl` matches Anki interval kind | `currentStepLastIvl` | New, Learning, Review, Relearning, and rollover cases |
| Constrained review fuzz bounds, two-value minimum range | `constrainedFuzzBounds`, `constrainedIvl` | fuzz ranges; constrained bounds |
| FSRS previous-interval floor for passing grades | `minimumReviewFuzzInterval` | floor vectors; Hard/Good/Easy ordering |
| SM-2 early-review formulas | Review branch, `elapsed < ivl` | early vectors (Hard 6, Good 13, Easy 14 at ivl 10, elapsed 5) |
| SM-2 lapse minimum/maximum and fuzz | Review Again branch via `fit` | lapse fuzz and maximum |
| Raw FSRS Again interval and memory state | Review Again branch | Again interval exceeds prior interval when the model says so |
| Early reviews recorded as Filtered revlog kind | `reviewRevlogType`; filtered-deck override in `Collection.answer` | all four ratings Filtered when early |

Acceptance criteria: fixed vectors cover normal, early, overdue,
boundary (tiny intervals, maximum interval, half-day short-term
threshold), rollover, and fractional-minute cases in
`tests/scheduler.test.ts`. Preview and answer draw fuzz from the same
inputs (stable card UID and reps; the answer path pins both into the
review event). The same event replays identically with different local
numeric IDs (`tests/scheduler.test.ts`, `tests/replay.test.ts`,
`tests/review-events-sync.test.ts`). FSRS memory reconstruction excludes
Manual and zero-factor Filtered revlog rows, while retaining non-zero
Filtered early-review rows (`memoryFromRevlog`).

## Learning intervals and revlog parity (#175)

Anki converts the unfuzzed scheduled learning interval to days before
applying fuzz. If the raw interval fits before rollover, the card keeps
an intraday due timestamp; fuzz may move that timestamp past rollover.
The answer-button label and revlog retain the raw seconds. If the raw
interval itself reaches rollover, it becomes a day-based interval and
is recorded in positive days. Fuzz does not change that classification.

For `lastIvl`, New cards record 0, Review cards record their review
interval in days, and Learning/Relearning cards record the current step
interval as negative seconds or positive days when that step crosses
rollover. Relearning uses its current relearning step, not the retained
review interval in `card.ivl`. This matches how Anki reconstructs the
current state when a card is answered: `answering/current.rs` derives
the learning state's scheduled seconds from the configured step for the
card's remaining steps (`current_delay_secs`), so a first-step Hard
delay (330 seconds on `[1, 10]`, recorded as that answer's revlog
interval) is not carried into the next answer's `lastIvl`, which records
the first step's 60 seconds; likewise a single relearn step's 900-second
Hard delay is followed by a 600-second `lastIvl`, and FSRS short-term
learning with empty step lists records 0. The step index is clamped to
the configured list, as Anki clamps its remaining-steps index.

The rollover behavior changes the due timestamp in the narrow case
where fuzz alone crosses the barrier. The pinned scheduler version
therefore moves to `candidate-4`. Versions `candidate-1` through
`candidate-3` remain accepted for replay; candidate-3 events include
the pinned load-balancer snapshot. Events written before version
pinning are labelled `candidate-1` on migration. Coverage is in
`tests/scheduler.test.ts`.

## Again while relearning (#173)

Every Again while a card is in relearning recomputes its stored review
interval, as in Anki (`states/relearning.rs` `answer_again` calls
`failing_review_interval`). Under SM-2 the lapse formula re-applies to
the stored interval (`max(interval, 1) * lapse_multiplier`, fuzz, and
min/max bounds); under FSRS the card stores the fresh, unfuzzed Again
interval, rounded and at least 1 day. Repeated Again does not add a
lapse or change ease, since Anki's relearn state keeps the review
fields it already has. Before this, only the first lapse wrote the
interval, so repeated Again left a stale value that SM-2 graduation
and exports then used.

This changes SM-2 outcomes for repeated Again in relearning, so the
pinned scheduler version moved to `candidate-5` (`SCHED_VERSIONS`).
`candidate-4` and older events stay replayable
(`SUPPORTED_SCHED_VERSIONS`) and recompute under the current code,
converging on updated devices. Older builds receiving `candidate-5`
events freeze that card's replay until updated, which is the existing
version-gate behavior. Coverage: the two `#173` cases in
`tests/scheduler.test.ts`.

## (Re)learning graduation intervals (#172)

FSRS graduation from (re)learning matches Anki's `learning.rs` /
`relearning.rs` in two ways. The interval is pre-rounded before fuzz
(`interval.round().max(1.0)`), so a raw 3.37-day interval fuzzes over
the bounds for 3, not for 3.37; review passing intervals are not
pre-rounded on either side. And the Easy minimum is the fuzzed Good
graduation interval + 1 unconditionally, even when Good itself only
advances a learning step. SM-2 learning Easy has no such minimum: it
uses the configured easy interval as-is, so graduating interval 10
with easy interval 4 gives Easy about 4 days, not at least 11. (SM-2
relearning Easy still adds a day to the stored review interval, as in
Anki.) First-step Hard with a following step rounds the average of
the first two steps to whole days when it exceeds a day
(`maybe_round_in_days` in `stepOutcome`); that part already matched
and is now covered by multi-day step tests.

This changes (re)learning graduation outcomes under both schedulers,
so the pinned scheduler version moved to `candidate-6`
(`SCHED_VERSIONS`). `candidate-5` and older events stay replayable
(`SUPPORTED_SCHED_VERSIONS`) and recompute under the current code,
converging on updated devices. Older builds receiving `candidate-6`
events freeze that card's replay until updated. Coverage: the `#172`
cases in `tests/scheduler.test.ts`.

## Due-based elapsed days (#174)

A review card's early/late status follows its due date, as in Anki
(`answering/current.rs` `normal_study_state`): elapsed days are
`interval - (due - today)`, floored at 0, and `days_late` is that
minus the interval. That value drives the SM-2 early and late
formulas and the Filtered revlog kind (`states/review.rs`). In a
normal deck Anki caps due at today, so a review there is never early,
even after a due-date edit or manual reschedule; a card gathered into
a filtered deck keeps its original due uncapped, so early reviews
remain possible there. FSRS memory still uses the days since the last
review, as Anki does; only the SM-2 branch and revlog kind moved.

The due-based value is pinned into the review event
(`sched.dueElapsedDays`) alongside the last-review elapsed, so replay
reproduces the originating computation under concurrency; events
written before it reconstruct it exactly from the stored base state.
This changes SM-2 intervals and revlog kinds when the due date and
last review disagree, so the pinned scheduler version moved to
`candidate-7` (`SCHED_VERSIONS`). `candidate-6` and older events stay
replayable (`SUPPORTED_SCHED_VERSIONS`) and recompute under the
current code, converging on updated devices. Older builds receiving
`candidate-7` events freeze that card's replay until updated.
Coverage: the `#174` cases in `tests/scheduler.test.ts` and
`tests/collection.test.ts`.

## SM-2 memory state and state fields (#182)

Anki stores `memory_state` as None under SM-2, so an SM-2 answer
maintains no FSRS stability/difficulty here either: `nextStates`
drops any stored state on an SM-2 outcome, in every card state.
Switching to FSRS afterwards reconstructs memory from the revlog, or
the SM-2 interval/ease fallback when no usable history exists, as
Anki does. A state stored by an older build is dropped by the first
SM-2 answer under this one; switching to FSRS before any such answer
still prefers the stored state, since it cannot be told apart from
one FSRS maintained.

The smaller state fields match Anki too: learning graduation resets
lapses to 0 (a fresh ReviewState; relearning graduation keeps them);
the 1.3 ease floor applies only to the Again/Hard penalties, Good
preserves ease exactly and Easy adds 0.15 unfloored; stored ease is
quantized to thousandths; non-early SM-2 intervals base on
`max(scheduled_days, 1)`; and relearning Easy is `scheduled_days + 1`.
These change stored state and, at the edges, intervals, so the pinned
scheduler version moved to `candidate-8` (`SCHED_VERSIONS`).
`candidate-7` and older events stay replayable
(`SUPPORTED_SCHED_VERSIONS`) and recompute under the current code,
converging on updated devices. Older builds receiving `candidate-8`
events freeze that card's replay until updated. Coverage: the `#182`
cases in `tests/scheduler.test.ts`.

## Sibling burying (#178)

Burying matches Anki's two mechanisms. At queue build
(`Collection.gather`), gathering runs intraday learning, day-learning,
review, then new; the first sibling gathered registers its preset's
bury mode (later siblings OR theirs in), and a later sibling is
excluded when the mode registered before it buries its queue.
Excluded siblings do not consume the new or review limits, and cards
past a limit register nothing. One approximation: gathering here is
recursive per deck, so a sibling excluded at a parent level across
subdecks has already consumed a slot in its own deck's limit and no
replacement is pulled up from that deck, where Anki's single gather
would fill the slot. Selection follows gathering order, so
day-learning takes review-limit slots before reviews; presentation
intersperses day-learning with reviews (#181). Filtered decks do
not apply queue-build burying. At answer time
(`Collection.burySiblings`), queues gathered earlier than the answered
card's queue are excluded: answering a new card buries only new
siblings, answering a review buries new and review siblings, and only
answering (re)learning buries day-learning siblings. Selection is by
queue alone, with no due condition, so overdue day-learning siblings
and review siblings due in the future are buried; intraday learning
siblings never are. The bury defaults are all off, as in Anki; that
only seeds new profiles and presets, so stored presets keep their
values. Coverage: the `sibling burying (#178)` block in
`tests/collection.test.ts`.

## Queue order and mix spacing (#181)

New-card order, mix spacing, and the review-order options match
Anki's defaults and option sets (deckconfig defaults gather=Deck,
sort=Template, review order=Day, new and interday mix=MixWithReviews;
`queue/builder/gathering.rs`, `sorting.rs`, `intersperser.rs`;
`storage/card/mod.rs` `review_order_sql`). Gathering runs deck by
deck in preorder, by position within a deck, and daily limits and
sibling-bury registration apply in gather order; only then does the
new-card sort order the survivors for presentation, so the default
template sort puts every first-template card before second-template
cards without changing which cards the limit selected. All five
new-card sort orders, all six gather priorities, all thirteen review
orders, and the interday-learning mix are exposed per preset,
imported from both the legacy JSON and modern protobuf deck-config
forms and exported in the legacy JSON form (the exporter writes
schema-11 `dconf` JSON; there is no modern protobuf writer).
Review-order tie-breaks use Anki's
`fnvhash(id, mod)`; retrievability orders read the stored FSRS memory
state only and fall back to due order under SM-2, as in Anki. Random
insertion order assigns a shared random position per note in Anki's
`1..max(1000, next)` range instead of shuffling the queue.

Mix spacing is Anki's intersperser with the ratio
`(reviews + 1) / (other + 1)` fixed when the main queue is built:
10 reviews + 1 new card serves the new card after 5 reviews. The
main queue is cached in the study session and served in build
order; answered, buried, suspended, or deleted entries drop out and
replacement cards freed by answer-time sibling burying do not enter
mid-session. Intraday (re)learning is still served fresh when due.
Gathering recurses into a filtered subdeck, so its cards are counted
and served in a parent session; a preview (non-rescheduling)
descendant's card serves once there, because its answer returns it
home unrescheduled and due, and a second serve would reschedule it.
The queue rebuilds on day rollover and on non-answer operations
(custom study, unbury, filtered rebuild, undo, remote sync applies),
mirroring Anki clearing its study queues outside card answers;
session counts come from the cached queue. Stored presets predating
these fields are not rewritten: absent fields read as the Anki
defaults, and the legacy stored gather value `random` reads as
random cards, which is what the exporter always wrote for it.

A few approximations remain. Gathering is recursive per deck, so each
deck's order options apply to its subtree pool, where Anki reads the
sort options from the studied root deck only; with one preset across
the tree the orders agree. The deck-then-due and due-then-deck review
orders rank decks in name preorder, where Anki orders by deck ID.
Random insertion positions can collide, as a draw from Anki's range
can; tied positions keep gather order. And the random orders hash
local numeric IDs with the day number as salt, where Anki hashes its
own IDs with days since collection creation, so the exact shuffle
differs while staying stable within a day and across queue rebuilds.
Queue order is presentation only: it changes no scheduler outcome
for a given card, rating, and pinned inputs, so the pinned scheduler version
does not move and review-event replay is unaffected. Coverage:
`tests/queue-order.test.ts`, plus order-option round trips in
`tests/apkg.test.ts` and `tests/colpkg-export.test.ts`.

## Load balancer and easy days (#176)

Review fuzz goes through Anki's load balancer first, as in Anki
(`states/fuzz.rs` `with_review_fuzz`, `states/load_balancer.rs`): for
intervals up to 90 days, the pick inside the same constrained fuzz
bounds is weighted by the preset's due counts on each candidate day,
`(1 / dueCount)^2.15 * (1 / interval)^3`, with a flat weight of 1.0 for
a day with nothing due. It applies everywhere review fuzz does:
graduation, passing intervals, SM-2 lapse. Past 90 days (or a minimum
past 90), and when the preset has nothing due in the next 99 days, the
uniform draw applies, matching Anki's fallbacks. The balancer is a
global setting, on by default as in Anki (`load_balancer_enabled`), and
only applies while interval fuzz is on.

Due counts mirror Anki's unfiltered due-range query: every card due in
the next 99 days counts toward its deck's preset whatever its queue
(suspended and buried included); cards in a filtered deck count
nowhere, since a filtered deck has no preset. Easy days are per preset
(`easyDays`, Monday first; 1 normal, 0.5 reduced, 0 minimum), imported
and exported as Anki's `easyDaysPercentages` / proto field 4, with
Anki's modifier rules, including the flat-weight quirk: an empty
minimum day still weighs 1.0 and can be picked. Sibling dispersion
applies when the preset buries review siblings: a candidate day holding
a sibling is nearly excluded and nearby days are discounted in steps
out to five days, searching all presets, the answered card itself
included in its note's due days, as in Anki.

Two deliberate differences from Anki. The weighted pick uses the same
seeded draw as the uniform fuzz (stable card UID and reps, ADR 0001)
instead of Anki's numeric-ID seed, so preview, answer, and replay
agree. And because the pick depends on collection state at answer
time, the due-count snapshot is pinned into the review event
(`sched.loadBalancer`) so replay recomputes the same pick; see ADR
0002. This changed scheduler outcomes, so the pinned version moved to
`candidate-3`; `candidate-2` and `candidate-1` events carry no
snapshot and replay with the uniform draw that computed them. Candidate-3
remains supported after the later candidate-4 learning-interval,
candidate-5 relearning-interval, candidate-6 graduation-interval,
candidate-7 due-based-elapsed, and candidate-8 SM-2 memory-state
changes.
Coverage:
`tests/load-balancer.test.ts`, plus easy-days round trips in
`tests/apkg.test.ts` and `tests/apkg-export.test.ts`.

## Remaining differences, and why they are intentional

### Exact RNG sequence

Fuzz bounds and distribution match Anki's, but the exact draw does not.
Anki seeds its RNG from the card's numeric ID; numeric IDs differ per
device in this app, so the seed is the card's stable UID (FNV-1a) plus
the repetition count, drawn with a small deterministic generator
(`seededRandom`). The same card can therefore get a different fuzzed
interval here than in Anki, within the same bounds. Matching Anki's
exact sequence would break cross-device replay determinism, which sync
depends on. See `docs/adr/0001-deterministic-fuzz-seed.md`.

### `remaining_steps` and queue representation

Anki stores `remaining_steps` on the card; this app stores the step
index (`card.step`). The two are inverses given the configured step
list, and import/export convert between them
(`src/importers/apkg.ts`, `src/exporters/apkg.ts`): import reads
`left % 1000` as remaining and clamps the derived index to the step
list; export writes `total - step` clamped to `[1, total]`, and 0 for
new/review cards. Day-based learning exports as the day-learn queue,
intraday learning as the learn queue, with suspended/buried queues
taking precedence, matching the importer's reading.

Known edges of this representation:

- If the step list changes length between export and import, the index
  is clamped, so a step can repeat or be skipped. Anki has the same
  class of behavior when steps are edited mid-learning.
- FSRS short-term learning with no configured steps exports
  `left = 0`. State and due survive a round trip; there is no step
  position to preserve because there are no steps.

### Filtered decks

- Rescheduling filtered decks: an early review (elapsed below the
  scheduled interval, or a review card gathered before its due day) is
  recorded as Filtered with a non-zero factor, so it participates in
  FSRS memory reconstruction. A Review outcome returns the card home
  with its new due; a (re)learning outcome keeps the card in the filtered
  deck until it graduates or the deck is emptied, and emptying returns
  it home with the learning due it earned.
- Preview (non-rescheduling) decks: answers write a Filtered revlog
  row with factor 0 and never reschedule. These cramming/preview rows
  are excluded from FSRS memory reconstruction. Again holds the card
  back for a fixed 60 seconds; other ratings return it home. Anki makes
  the preview Again/Hard/Good delays configurable per filtered deck;
  this app does not expose those settings, and exports them as 0. That
  is a settings gap, not a scheduling-formula gap.

### FSRS short-term with steps

Anki has an experimental, default-off option
(`fsrs_short_term_with_steps`) that extends FSRS short-term scheduling
to cards with configured (re)learning steps. This app does not expose
it: short-term scheduling applies only when the step list is empty,
which matches Anki's default. Imported deck configs therefore behave
as they do in Anki with the option off. Adding the option is a feature
decision (settings UI plus scheduler branch), not a parity correction.

### Preview versus answer timing

Preview and answer use identical fuzz inputs, but `now` and elapsed
days are recomputed when the answer is recorded. Crossing rollover
between seeing the button labels and answering can therefore change
the outcome (for example intraday versus day-based). The recorded
event pins the answer-time inputs, so replay is exact regardless.
