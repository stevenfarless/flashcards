# Glossary

Project vocabulary, one definition per term. Built incrementally as
work touches terms; scheduler terms first (#87).

- **Fuzz**: deterministic pseudo-random spread added to an interval so
  cards answered together do not stay due together. Review fuzz widens
  a day interval within Anki's bounds; learning fuzz adds up to 25% of
  a (re)learning step, capped at five minutes. Seeded by stable card
  UID and reps, never by local numeric ID.
- **Rollover**: the hour at which the study day changes (default
  04:00). A (re)learning interval that reaches the next rollover is
  day-based: due at a day start, revlog interval in positive days.
  Shorter intervals are intraday: due at a timestamp, revlog interval
  in negative seconds.
- **Early review**: a review answered before its due day, which only
  a filtered deck allows: Anki caps a normal deck's due at today, so a
  review there is never early. Early/late follows the due-based
  elapsed (`interval - (due - today)`, #174), not the days since the
  last review, which only FSRS memory uses. Recorded with the
  Filtered revlog kind, as in Anki.
- **Filtered review**: a revlog row of kind Filtered: an early review,
  or an answer in a non-rescheduling (preview) filtered deck. Never
  reschedules by itself in the preview case; never feeds FSRS memory
  reconstruction.
- **Filtered position**: while a card sits in a filtered deck not yet
  answered there, its `due` holds its presentation position
  (-100000 + index in the order chosen at rebuild), as in Anki; `odue`
  holds the original due, which scheduling decisions and return-home
  use.
- **Day-learning / interday learning**: a (re)learning card whose
  interval crossed rollover, due at a day start (Anki's DayLearn
  queue). It is gathered with reviews against the review limit, mixed
  into the main queue by due day, counted in the learn count, and
  answering it increments `revDone`. Intraday (re)learning, due at a
  timestamp within the day, is served when due (or within learn-ahead)
  and counts toward neither limit; the shown learn count includes it
  only when due within learn-ahead.
- **Sibling burying**: hiding a note's other cards for the rest of the
  day so siblings are not studied together, opt-in per preset
  (`buryNew`, `buryReview`, `buryInterday`; all off by default, as in
  Anki). At queue build, gathering runs intraday learning,
  day-learning, review, then new; the first sibling gathered registers
  its preset's bury mode and later siblings it buries are excluded
  without consuming daily limits. At answer time, siblings in queues
  gathered earlier than the answered card's queue are never buried.
- **Step index / remaining steps**: this app stores which
  (re)learning step a card is on (`card.step`, 0-based). Anki stores
  how many steps remain (`remaining_steps`, exported as `cards.left`).
  Import and export convert between them using the configured step
  list.
- **Short-term scheduling**: FSRS scheduling a sub-half-day interval
  as (re)learning due in hours instead of graduating to a 1-day
  review. Applies only with empty step lists, matching Anki's
  default; see `docs/scheduler-parity.md`.
- **Gather order / sort order**: gathering picks which new cards
  enter today's queue (deck by deck by position by default, against
  the daily limit and sibling burying); the sort order then arranges
  the survivors for presentation (card template by default, so all
  first-template cards come before second-template cards). The two
  are separate preset options, as in Anki (#181).
- **Intersperser**: Anki's even mix of two queues with the ratio
  fixed at queue build, `(reviews + 1) / (other + 1)`. It spaces new
  cards among reviews and day-learning among reviews; 10 reviews + 1
  new card puts the new card after 5 reviews (#181).
- **Cached main queue**: the study session's main queue, built once
  and served in order. Answered or buried entries drop out and
  replacement cards do not enter mid-session; non-answer operations
  (custom study, unbury, undo, sync) and day rollover rebuild it.
  Intraday learning is served fresh when due, outside the cache.
- **Load balancer**: Anki's weighted review-fuzz pick (#176): within
  the fuzz bounds, for intervals up to 90 days, candidate days weigh
  by the preset's due counts that day, an earlier-day bias, easy-day
  settings, and sibling dispersion when bury-reviews is on. On by
  default (global setting); the due-count snapshot is pinned into the
  review event so replay picks the same day (ADR 0002).
- **Easy days**: per-preset weekday settings (Monday first) steering
  the load balancer away from certain weekdays: normal, reduced, or
  minimum. Anki's `easy_days_percentages`.
- **Desired-retention override**: a deck's own desired retention
  (`Deck.desiredRetention`, Anki `Deck.Normal.desired_retention`),
  which wins over its preset's value when its cards are answered or
  previewed, including from a filtered deck (the home deck decides).
  Absent means inherit the preset; ancestors are never consulted
  (#183).
- **Memory state**: a card's stored FSRS stability and difficulty.
  Only FSRS answers maintain it; under SM-2 it is absent (Anki's
  `memory_state: None`), and switching to FSRS reconstructs it from
  the revlog or the SM-2 interval/ease fallback (#182).
- **Scheduler version (`schedVersion`)**: the pinned scheduler
  implementation label on a review event (`fsrs-6/candidate-8`,
  `sm2/candidate-8`). Replay refuses versions it does not support and
  freezes that card until the app updates. Bump on any change that
  alters scheduler outcomes for the same inputs.
- **Field**: one named content slot on a note type (e.g. Front, Back);
  each note of the type holds one value per field, by position. Removing
  a field deletes that value from every note of the type and strips
  template references to it; renaming a field rewrites the references
  that resolve to it (case-insensitive, exact match first; exact special
  names like `{{Tags}}` never resolve to a field).
- **Card type**: one card template on a standard note type; a note
  generates one card per card type whose front renders non-empty, and
  the card's `ord` is the template's index. Removing a card type deletes
  the cards it generated and renumbers later ordinals down. Cloze note
  types have a single template; their cards differ by cloze number.
- **Note-type deletion**: deleting a note type deletes every note of
  the type and their cards, as in Anki; the confirmation states the
  exact counts, including notes held only in a pending deck delete's
  Undo snapshot, which are purged from that snapshot so Undo cannot
  resurrect them. Cards record delete events and the notes, cards, and
  note type record journal as tombstoned removals, so a second device
  converges. A note created on another device while the type was being
  deleted is deleted by cascade when that device pulls the note-type
  tombstone, with journaled cleanup that removes its server docs on
  the next push; convergence is eventual, so a device that pulls the
  concurrently created note before that cleanup can briefly hold the
  orphan. Built-in types (Basic, Cloze, and friends) cannot be
  deleted: they are seeded defaults re-added on load when missing.
  The last remaining note type cannot be deleted either. Not undoable;
  earlier undo history is cleared.
- **Field mapping / card mapping**: when notes change note type, the
  field mapping says which source field each new field takes (or
  blank; unmapped source fields are dropped), and the card mapping
  says which source card type's card each new card type keeps, with
  its scheduling (or none, starting fresh). Unkept cards are deleted;
  a kept card whose new front renders empty is deleted too. Cloze
  note types have no card mapping: cards keep their cloze number.
  Converting between cloze and standard types also has no card
  mapping, because cloze cards are generated by cloze number rather
  than template: every existing card is deleted through the journaled
  delete path and the new type's cards are generated fresh in the
  note's own deck, so scheduling does not carry across, as in Anki.
- **Type-in-the-answer**: a `{{type:Field}}` template tag (modifiers
  `nc` ignore diacritics, `ci` ignore case, `cloze` compare against
  the active deletion's text, comma-joined when several differ). One
  comparison per card. The question side shows an input; revealing
  replaces the slot on the answer side (its own tag, or the question's
  carried in via `{{FrontSide}}`) with Anki's character diff
  (`code#typeans`, `typeGood`/`typeBad`/`typeMissed`). It never
  grades; the user still picks a rating (#40).
- **Nested cloze**: a cloze deletion inside another deletion
  (`{{c1::Canberra was {{c2::founded}}}} in 1913`, Anki 2.1.56+; no
  partial overlaps). One card per distinct cloze number, inner
  numbers included. The outer card hides everything inside it; the
  inner card shows the outer text with only the inner deletion
  hidden. Hints (`::hint`) belong to the deletion at whose nesting
  level they appear. Unclosed markup is literal text, not a
  deletion (#42).
- **Image occlusion**: Anki's built-in cloze variant (#43). Masks are
  shapes in the Occlusion field
  (`{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4:oi=1}}`,
  coordinates as image fractions); shapes sharing a cloze number are
  one card, c0 is an always-shown annotation, and `oi=1` is Hide All,
  Guess One (inactive masks stay covered; without it, Hide One). The
  note type is recognised by Anki's stock kind 6
  (`originalStockKind`, preserved on import/export), its full field
  tag set (Occlusion 0, Image 1, Header 2, Back Extra 3), or its
  Occlusion/Image field pair; another stock kind (e.g. Cloze, whose
  fields are also tagged 0/1) vetoes recognition. Rendering follows Anki: active masks
  covered in the active colour, the answer side reveals them with a
  highlight outline and a Show/hide masks button.
- **Orphan card / card reconciliation**: a cloze-kind card (cloze or
  image occlusion) whose cloze number no longer exists in the note's
  fields, e.g. after deleting a mask. Saving the note reconciles its
  cards against the cloze numbers present: missing cards are
  generated, orphan cards are deleted through the journaled delete
  path (delete event + tombstone, review history kept), and ordinals
  stay tied to cloze numbers with no renumbering, as in Anki. An edit
  that deletes cards is not undoable and clears undo history. Bulk
  field maintenance (adding a field to a note type) does not
  reconcile; orphans wait for the next save of the note (#217).
- **Zero-card note**: a note with no generated cards, e.g. a cloze note
  whose deletions were all edited out or an occlusion note whose masks
  were all deleted (#217 reconciliation). It is a legitimate state, not
  corruption: Browse lists it after the card rows with a "No cards"
  pill, matched by note-level search terms only (text, tags, note type,
  fields; card-only terms like `is:new` or `deck:` never match, so
  their negations do), and
  the note editor's Delete note row removes it (#220).
- **Math span**: TeX between Anki's MathJax delimiters (`\(...\)`
  inline, `\[...\]` display) or the legacy `[$]`/`[$$]`/`[latex]`
  forms, typeset by lazy-loaded KaTeX with mhchem (`\ce`) in
  CardView after DOMPurify sanitization, from DOM text nodes only.
  Dollar delimiters are literal text, as in Anki; `pre`/`code`
  content and block boundaries never join a span; invalid TeX shows
  its delimited source (#41, ADR 0003).

- **Reschedule-all**: recomputing every review card in a preset from its
  review history under the current FSRS parameters and desired
  retention (Anki's "Reschedule cards on change", #46). Deterministic
  and idempotent here (no fuzz, unlike Anki); each changed card records
  a manual patch event in one undoable transaction, so it syncs and
  undoes like any card edit. New/(re)learning cards and cards inside a
  filtered deck are skipped; due dates can land in the past.
- **Retention simulator**: an expected-value projection (#46) of a
  preset's review workload and memorized cards over a year at candidate
  desired retentions. No randomness: recall probability weights the
  stability update. An estimate for comparing retentions, not a
  prediction; daily limits and days off are not modelled.
