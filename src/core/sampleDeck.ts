import type { Collection } from './collection';
import { NT_BASIC } from './notetypes';
import type { Deck } from './types';

// First-run onboarding (#315): one small built-in sample deck so a new
// user can reach a graded card before importing or creating anything.
// The cards are original to this project. The deck is an ordinary deck:
// it can be renamed, edited, exported, or deleted like any other, and
// deleting it never brings the offer back (see onboardingDismissed).

export const SAMPLE_DECK_NAME = 'Sample deck';
export const SAMPLE_DECK_TAG = 'sample-deck';

/**
 * Ten cards: the default preset shows 10 new cards a day, so the whole
 * deck is available on the first day. The first cards teach the grading
 * buttons in plain words; the rest are general-knowledge questions so
 * grading feels like real study.
 */
export const SAMPLE_CARDS: readonly (readonly [string, string])[] = [
  [
    'Welcome! Read the front of a card, think of your answer, then tap Show answer. What do you tap next?',
    'One of the four grade buttons: Again, Hard, Good, or Easy. Grade honestly — your grades are what the schedule is built from.',
  ],
  [
    'What does the Again button mean?',
    'You did not remember. The card comes back again soon, while it is still fresh, so you can learn it.',
  ],
  [
    'What is the difference between Hard, Good, and Easy?',
    'Hard: you remembered, but it was a struggle. Good: you remembered with normal effort — this is the usual choice. Easy: you knew it instantly.',
  ],
  [
    'Why grade honestly instead of always tapping Easy?',
    'Easy pushes a card far into the future. If you did not really know it, you will have forgotten it by then. Honest grades bring each card back just before you would forget it.',
  ],
  ['What is the capital of France?', 'Paris'],
  ['What is the chemical symbol for water?', 'H2O — two hydrogen atoms and one oxygen atom.'],
  ['How many sides does a hexagon have?', 'Six'],
  ['Which planet is closest to the Sun?', 'Mercury'],
  ['What is 15% of 200?', '30'],
  [
    'You have graded every sample card. What next?',
    'Import a deck you already have, download a free shared deck from the Import screen, or create your own cards. Delete this sample deck whenever you like — it will not come back.',
  ],
];

/**
 * The first-run panel shows only for an empty collection that has not
 * dismissed it. Anyone who already has cards or notes never sees it, and
 * once the sample deck has been added or the panel dismissed, deleting
 * everything does not bring it back.
 */
export function shouldShowOnboarding(col: Collection): boolean {
  return col.cards.size === 0 && col.notes.size === 0 && !col.settings.onboardingDismissed;
}

export function dismissOnboarding(col: Collection): void {
  if (!col.settings.onboardingDismissed) col.saveSettings({ onboardingDismissed: true });
}

/**
 * Adds the sample deck (or returns it if it is already there) and marks
 * onboarding done, so removing the deck later does not re-offer it.
 */
export function addSampleDeck(col: Collection): Deck {
  const existing = col.deckByName(SAMPLE_DECK_NAME);
  const alreadyAdded =
    existing !== undefined &&
    [...col.cards.values()].some(
      (card) => card.deckId === existing.id && col.notes.get(card.noteId)?.tags.includes(SAMPLE_DECK_TAG),
    );
  if (existing && alreadyAdded) {
    dismissOnboarding(col);
    return existing;
  }
  const deck = col.transact(
    'Add sample deck',
    () => {
      const created = col.getOrCreateDeck(SAMPLE_DECK_NAME);
      if (!existing && !created.description) {
        col.saveDeck({
          ...created,
          description: 'A short deck that teaches how grading works. Delete it whenever you like.',
        });
      }
      for (const [front, back] of SAMPLE_CARDS) {
        col.addNote(NT_BASIC, [front, back], [SAMPLE_DECK_TAG], created.id);
      }
      return col.decks.get(created.id) ?? created;
    },
    { undoable: false },
  );
  dismissOnboarding(col);
  return deck;
}
