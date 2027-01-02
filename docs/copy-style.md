# Copy style

Less is more. Simplicity and understandability come first. Verbose
copy is a defect, like a broken button.

## Rules

- One fact per short sentence. Write plain sentences a person would
  type.
- Cut every word that does not earn its place. If a screen needs a
  paragraph to explain itself, the words are wrong, or the fact
  belongs on a help page.
- Disclose fully on the trust or help page. Disclose briefly where
  the user acts. Never delete a needed disclosure. Shorten it.
- Keep every fact. Shorter copy must not drop a warning, a limit, or
  a step the user needs.

## Banned patterns

- Em dashes. A test enforces this in `src/ui` and `index.html`
  (`tests/copy-gate.test.ts`). Comments are exempt.
- Triads stacked for rhythm. A real list of three things is fine.
- Semicolon-balanced clauses. Use two sentences.
- Bold fragment lead-ins. A bold label is fine. A bold slogan is not.
- Marketing fragments. Say the fact as a sentence.

## Before and after

First screen, before (30 words):

> Flashcards is a free, open-source spaced-repetition app with FSRS
> scheduling. Import a deck you already have, create your own cards,
> or try the sample deck — right away, on this device.

After (19 words):

> Free and open source, with FSRS scheduling. Import a deck, make
> your own cards, or try the sample deck.

Sync note, before:

> Optional. Sign in and your decks and progress follow you between
> devices. Decks, cards and review history sync; images, audio and
> fonts do not — they stay on the device that imported them.

After:

> Signing in is optional. It syncs decks, cards, and review history
> between devices. Images, audio and fonts do not sync. They stay on
> the importing device.

Trust page, before:

> **On this device, always.** Your collection — decks, notes, note
> types, cards, review history, settings, and imported images, audio
> and fonts — is stored in your browser's IndexedDB database for this
> site.

After:

> Your collection lives on this device, in IndexedDB for this site.
> It holds decks, notes, note types, cards, review history, settings,
> and imported images, audio and fonts.

## Review checklist for copy changes

- Read the new copy aloud. Cut anything that sounds written to
  impress.
- Count words on first-run surfaces. Report before and after.
- Check the trust or help page still says the full fact.
- Check no fact, warning, or disclosure was dropped.
- Run the copy gate test.
