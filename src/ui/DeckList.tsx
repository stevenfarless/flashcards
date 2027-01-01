import { useState } from 'preact/hooks';
import { col, navigate, openAddCard, toast, useCol } from './state';
import { SAMPLE_CARDS, addSampleDeck, dismissOnboarding, shouldShowOnboarding } from '../core/sampleDeck';
import { useSyncStatus } from './sync';
import { Icon, NavBar } from './components';
import { DeckPromptSheet } from './sheets';
import type { DeckNode } from '../core/collection';
import { deckColor, deckProgress, dueOfCounts, goalPercent, studiedToday, totalDue } from './deckUtil';

// Redesign PR 2 — Decks screen (spec sections 2, 10, 12).
//
// The summary, the grouped deck rows and the "+ New deck" button follow the
// approved mockup. Counts are labelled with coloured dots everywhere (#112:
// blue = new, orange = learning, green = review). Empty decks stay in the
// list with "No cards yet" and an "Add cards" pill (#114). The storage note
// stays a single in-flow line below the list (#107, #108); there is no
// banner. The old deck menu (14 entries) and the old Decks "+" create-deck
// menu are gone: the menu lives on the deck detail screen now, and creating
// a card is the navbar's nav-add from PR 1.

function DotCount({ n, kind, label }: { n: number; kind: 'new' | 'learn' | 'review'; label: string }) {
  return (
    <span class="dot-count">
      <i class={`dot-${kind}`} />
      {n} {label}
    </span>
  );
}

function RowCounts({ node }: { node: DeckNode }) {
  const c = node.counts;
  if (node.total === 0) return <span>No cards yet</span>;
  const parts = [];
  if (c.new > 0) parts.push(<DotCount n={c.new} kind="new" label="new" />);
  if (c.learn > 0) parts.push(<DotCount n={c.learn} kind="learn" label="learning" />);
  if (c.review > 0) parts.push(<DotCount n={c.review} kind="review" label="review" />);
  // A zero share with cards still waiting means the shared daily limit
  // was spent elsewhere in the tree, not that this deck is caught up.
  if (!parts.length) return <span>{dueOfCounts(node.studyCounts) > 0 ? "Beyond today's limit" : 'All caught up'}</span>;
  return <>{parts}</>;
}

function DeckRows({ nodes, depth }: { nodes: DeckNode[]; depth: number }) {
  return (
    <>
      {nodes.map((n) => {
        const due = dueOfCounts(n.counts);
        // The pill shows this deck's share of the root-capped total
        // (#282). The Study button studies this deck on its own, where
        // a parent's limit does not apply, so it stays enabled while
        // studyCounts has cards and only names a count when the share
        // and the study-alone yield agree.
        const studyDue = dueOfCounts(n.studyCounts);
        const hasKids = n.children.length > 0;
        const collapsed = n.deck.collapsed;
        const empty = n.total === 0;
        // A deck waiting beyond the shared limit has made no progress
        // on today's queue; deckProgress alone would read a full bar
        // for a zero share with nothing studied yet.
        const progress = due === 0 && studyDue > 0 ? 0 : deckProgress(n.deck.id, due);
        // Separator lines up with the start of the deck name: row padding +
        // tile + gap, plus the twisty and the nesting indent when present.
        const sep = 70 + depth * 18 + (hasKids ? 38 : 0);
        return (
          <>
            <div
              class={`deck-row${hasKids ? ' has-twisty' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={`${n.label}, ${empty ? 'no cards yet' : due === 0 && studyDue > 0 ? "beyond today's limit" : `${due} due`}`}
              style={`--sep:${sep}px;--pad:${16 + depth * 18}px`}
              onClick={(e) => {
                // The twisty and the Study button are real buttons inside
                // the row; their own handlers run, the row does not navigate.
                if ((e.target as HTMLElement).closest('button')) return;
                navigate(`deck/${n.deck.id}`);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`deck/${n.deck.id}`);
                }
              }}
            >
              {hasKids && (
                <button
                  class={`twisty ${collapsed ? '' : 'open'}`}
                  aria-label={collapsed ? `Expand ${n.label}` : `Collapse ${n.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    col.setDeckCollapsed(n.deck.id, !collapsed);
                  }}
                >
                  <Icon name="chevron" />
                </button>
              )}
              <span class="deck-tile" style={`background:${deckColor(n.deck)}`}>
                {n.label.charAt(0)}
              </span>
              <span class="deck-meta">
                <span class="deck-name">{n.label}</span>
                <span class="deck-sub">
                  <RowCounts node={n} />
                </span>
              </span>
              {empty ? (
                <span class="due-pill zero">{n.deck.dyn ? 'Empty' : 'Add cards'}</span>
              ) : (
                <span class={`due-pill${due === 0 ? ' zero' : ''}`}>{due} due</span>
              )}
              {/* No trailing chevron (#283): its width came straight out
                  of the deck name, which truncated first. The pill and
                  the row's own tap target carry the affordance. */}
              <span class="deck-progress">
                <i style={`width:${progress}%;background:${deckColor(n.deck)}`} />
              </span>
              <button
                class="deck-study"
                disabled={empty ? !!n.deck.dyn : studyDue === 0}
                onClick={(e) => {
                  e.stopPropagation();
                  if (empty) navigate(`add?deck=${n.deck.id}`);
                  else navigate(`study/${n.deck.id}`);
                }}
              >
                {empty ? (
                  n.deck.dyn ? (
                    'No cards'
                  ) : (
                    'Add cards'
                  )
                ) : (
                  <>
                    <Icon name="play" />
                    {due > 0 && studyDue === due ? `Study ${due} due` : 'Study'}
                  </>
                )}
              </button>
            </div>
            {!collapsed && hasKids && <DeckRows nodes={n.children} depth={depth + 1} />}
          </>
        );
      })}
    </>
  );
}

export function DeckList({ tree: providedTree }: { tree?: DeckNode[] }) {
  useCol();
  const sync = useSyncStatus();
  const [deckPrompt, setDeckPrompt] = useState(false);
  // App passes its per-render snapshot so the summary and the tab badge
  // always show the same count (#342); standalone renders snapshot here.
  const tree = providedTree ?? col.deckTree();
  const empty = col.cards.size === 0;
  const onboarding = shouldShowOnboarding(col);
  // Roots aggregate their subdecks, so summing roots counts every card
  // once. Filtered decks are excluded, as in the tab badge.
  const total = totalDue(tree);
  const sums = { new: 0, learn: 0, review: 0 };
  let best: DeckNode | undefined;
  let bestDue = -1;
  for (const n of tree) {
    if (n.deck.dyn) continue;
    const due = dueOfCounts(n.counts);
    sums.new += n.counts.new;
    sums.learn += n.counts.learn;
    sums.review += n.counts.review;
    if (due > bestDue) {
      bestDue = due;
      best = n;
    }
  }
  const studied = studiedToday();
  const pct = goalPercent(studied, total);
  const dateLine = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div class="screen">
      <NavBar title="Decks" />
      <div class="content decks">
        <div class="large-head">
          <p class="date-line">{dateLine}</p>
          <h2>Decks</h2>
        </div>
        {onboarding ? (
          <section class="onboarding" aria-label="Get started">
            <h3>New here? Start studying in under a minute.</h3>
            <p>
              Try the sample deck to see how grading works, import a deck you already have, or create your own
              cards.
            </p>
            <button
              class="primary-btn"
              onClick={() => {
                try {
                  const deck = addSampleDeck(col);
                  navigate(`study/${deck.id}`);
                } catch {
                  toast('The sample deck could not be added. Please try again.');
                }
              }}
            >
              <Icon name="play" />
              Study the sample deck
            </button>
            <p class="onboarding-sub">
              {SAMPLE_CARDS.length} short cards. It is a normal deck — delete it whenever you like, and it will
              not come back.
            </p>
            <div class="onboarding-choices">
              <button class="secondary-btn onboarding-choice" onClick={() => navigate('import')}>
                Import a deck
                <small>An Anki file, or a free shared deck</small>
              </button>
              <button class="secondary-btn onboarding-choice" onClick={() => openAddCard()}>
                Create your own cards
                <small>Write a front and a back</small>
              </button>
            </div>
            <button
              class="text-btn onboarding-dismiss"
              onClick={() => {
                dismissOnboarding(col);
                // The panel unmounts; move focus to the empty state's
                // Import button instead of dropping keyboard/screen-reader
                // focus to body. (The summary button is disabled here —
                // nothing is due — and disabled buttons cannot take focus.)
                requestAnimationFrame(() =>
                  document.querySelector<HTMLElement>('.no-cards .btn.primary')?.focus(),
                );
              }}
            >
              Not now
            </button>
          </section>
        ) : (
        <div class="summary">
          <div class="summary-top">
            <div>
              <div class="due-num">{total}</div>
              <div class="due-label">cards due today</div>
              <div class="due-break">
                <DotCount n={sums.new} kind="new" label="new" />
                <DotCount n={sums.learn} kind="learn" label="learning" />
                <DotCount n={sums.review} kind="review" label="review" />
              </div>
            </div>
            <div class="ring-wrap" role="img" aria-label={`Daily goal, ${pct} percent complete`}>
              <svg width="78" height="78" viewBox="0 0 84 84" aria-hidden="true">
                <circle class="ring-bg" cx="42" cy="42" r="36" fill="none" stroke-width="9" />
                <circle
                  class="ring-fg"
                  cx="42"
                  cy="42"
                  r="36"
                  fill="none"
                  stroke-width="9"
                  stroke-dasharray="226.2"
                  stroke-dashoffset={226.2 * (1 - pct / 100)}
                />
              </svg>
              <div class="ring-center">
                <b>{pct}%</b>
                <span>daily goal</span>
              </div>
            </div>
          </div>
          <button
            class="primary-btn"
            disabled={total === 0}
            onClick={() => {
              if (best && bestDue > 0) navigate(`study/${best.deck.id}`);
            }}
          >
            <Icon name="play" />
            {total === 0 ? 'All caught up' : 'Study now'}
          </button>
        </div>
        )}

        <div class="section-head">
          <h3>Your decks</h3>
          <button onClick={() => setDeckPrompt(true)}>
            <Icon name="add" />
            New deck
          </button>
        </div>
        <div class="group deck-list">
          <DeckRows nodes={tree} depth={0} />
        </div>

        {empty && !onboarding && (
          <div class="no-cards">
            <div class="row-actions" style="justify-content:center">
              <button class="btn primary" onClick={() => navigate('import')}>
                Import
              </button>
              <button class="btn" onClick={() => openAddCard()}>
                Add a note
              </button>
            </div>
            <p class="hint-text" style="text-align:center">
              Looking for a deck? <a href="#/import">Get a free Spanish starter deck</a>
            </p>
          </div>
        )}

        {/* Storage note, said once, in flow below the list. Never an overlay
            banner: the old banner covered the study navbar (#107), and the
            warning was repeated in three places (#108). */}
        <p class="storage-note">
          <Icon name="info" />
          <span>Your cards are stored on this device. Back up from Settings so a cleared browser can't take them.</span>
        </p>
        {/* Quota note, same in-flow pattern: the transport stops syncing
            on quota exhaustion (§13) and the Settings sync row shows the
            state, but a user on the deck list would otherwise never see
            it. Said once, here only. */}
        {sync.state === 'quota' && (
          <p class="storage-note">
            <Icon name="info" />
            <span>
              Sync is paused: the shared free quota is used up for today. Your reviews are saved on this device and
              will sync tomorrow.
            </span>
          </p>
        )}
      </div>
      {deckPrompt && <DeckPromptSheet mode="new" onClose={() => setDeckPrompt(false)} />}
    </div>
  );
}
