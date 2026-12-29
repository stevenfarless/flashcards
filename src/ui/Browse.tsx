import { useEffect, useMemo, useState } from 'preact/hooks';
import { col, navigate, toast, useCol, useRoute, downloadFile } from './state';
import { Icon, NavBar, actionSheet, choose, confirm, prompt } from './components';
import { type Card, type Note, type Notetype, CardState, FLAG_COLORS, FLAG_NAMES } from '../core/types';
import {
  imageFieldSrc,
  imageOcclusionFieldIndexes,
  isImageOcclusionNotetype,
  parseOcclusions,
} from '../core/imageOcclusion';
import { SearchError } from '../core/search';
import { previewText, renderCard, stripHtml } from '../core/template';
import { exportNotesText } from '../importers/csv';
import { CardSheet, isPlainBasicNote } from './sheets';
import { ChangeNotetypeSheet } from './ChangeNotetype';

// Redesign PR 4 — Browse (spec section 6, #115).
//
// The head, the plain-words search field and the five wrapping filter
// chips follow the approved mockup: no prefilled `deck:current`, the
// search applies live as you type, and the chips are single-select with
// aria-pressed. Rows live in one grouped card (front, back, status pill;
// the deck tag appears on desktop, where Browse becomes a table).
// Row tap opens the Edit-card sheet for plain Basic notes; anything else
// (other note types, formatted fields) opens the full editor, so the
// sheet never silently strips formatting.
//
// The power features stay behind the same controls as before: the sort
// menu (sort key, direction, cards/notes), the search-syntax help page,
// long-press multi-select with bulk actions, and the full Anki search
// syntax in the field itself. Only the chip row changed: the old
// quick-query chips (Suspended, Buried, Marked, Flagged, Leeches, Rated
// today, Added today, Again today, Current deck, Deck…, Tag…) are gone
// from the row — those queries still work when typed.

type SortKey = 'added' | 'due' | 'sortField' | 'ivl' | 'ease' | 'reps' | 'lapses' | 'modified';
const SORTS: { label: string; value: SortKey }[] = [
  { label: 'Date added', value: 'added' },
  { label: 'Due', value: 'due' },
  { label: 'Sort field', value: 'sortField' },
  { label: 'Interval', value: 'ivl' },
  { label: 'Ease / difficulty', value: 'ease' },
  { label: 'Reviews', value: 'reps' },
  { label: 'Lapses', value: 'lapses' },
  { label: 'Modified', value: 'modified' },
];

type Filter = 'all' | 'due' | 'new' | 'learning' | 'review';
const FILTERS: { id: Filter; label: string; term: string }[] = [
  { id: 'all', label: 'All', term: '' },
  { id: 'due', label: 'Due today', term: 'is:due' },
  { id: 'new', label: 'New', term: 'is:new' },
  { id: 'learning', label: 'Learning', term: 'is:learn' },
  { id: 'review', label: 'Review', term: 'is:review' },
];

const PAGE = 100;

/** Splits a routed query into search text and a chip filter.
 * A bare chip query becomes the filter; anything else stays as text.
 * The old default `deck:current` is dropped — Browse no longer prefills
 * it (#115). */
function splitQuery(q: string | null): { text: string; filter: Filter } {
  if (q === null || q === 'deck:current') return { text: '', filter: 'all' };
  const chip = FILTERS.find((f) => f.term !== '' && f.term === q);
  if (chip) return { text: '', filter: chip.id };
  return { text: q, filter: 'all' };
}

// The search text and chip filter live in module state, not
// localStorage (#271). Browse unmounts when another tab shows, so
// in-memory state keeps the search across tab switches and trips to
// the editor within a session, while a reload or a new session starts
// from a fresh all-cards view instead of a stale search. Sort,
// direction, and cards-vs-notes are view preferences and stay
// persisted below.
let sessionSearch: { text: string; filter: Filter } = { text: '', filter: 'all' };

/** Clears the in-memory session search (test seam: simulates the fresh
 * session a reload would produce). */
export function resetBrowseSessionSearch() {
  sessionSearch = { text: '', filter: 'all' };
}

export function Browse() {
  useCol();
  const route = useRoute();
  const initial = route.query.get('q') !== null ? splitQuery(route.query.get('q')) : sessionSearch;
  const [query, setQuery] = useState(initial.text);
  const [filter, setFilter] = useState<Filter>(initial.filter);
  const [sort, setSort] = useState<SortKey>((localStorage.getItem('browse.sort') as SortKey) ?? 'added');
  const [desc, setDesc] = useState(localStorage.getItem('browse.desc') === '1');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectedNotes, setSelectedNotes] = useState<Set<number>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [notesMode, setNotesMode] = useState(localStorage.getItem('browse.notes') === '1');
  const [editing, setEditing] = useState<number | null>(null);
  const [changingType, setChangingType] = useState<number[] | null>(null);

  // The search applies live as you type; the chip adds its term.
  const applied = useMemo(() => {
    const term = FILTERS.find((f) => f.id === filter)?.term ?? '';
    return [query.trim(), term].filter(Boolean).join(' ');
  }, [query, filter]);

  useEffect(() => {
    const q = route.query.get('q');
    if (q !== null) {
      const next = splitQuery(q);
      setQuery(next.text);
      setFilter(next.filter);
      setLimit(PAGE);
      setSelected(new Set()); setSelectedNotes(new Set());
    }
  }, [route.query.get('q')]);

  useEffect(() => {
    sessionSearch = { text: query, filter };
  }, [query, filter]);

  useEffect(() => {
    // Drop the search keys older versions persisted (#271) so a stale
    // query cannot resurface; the search itself is session-only now.
    localStorage.removeItem('browse.q');
    localStorage.removeItem('browse.filter');
  }, []);

  useEffect(() => {
    localStorage.setItem('browse.sort', sort);
    localStorage.setItem('browse.desc', desc ? '1' : '0');
    localStorage.setItem('browse.notes', notesMode ? '1' : '0');
  }, [sort, desc, notesMode]);

  const { cards, emptyNotes, error } = useMemo(() => {
    try {
      let list = col.search(applied);
      if (notesMode) {
        const seen = new Set<number>();
        list = list.filter((c) => (seen.has(c.noteId) ? false : (seen.add(c.noteId), true)));
      }
      // Zero-card notes (#220) have no card row; list them after the
      // cards so an emptied cloze/occlusion note stays findable.
      const empty = col.searchZeroCardNotes(applied).sort((a, b) => a.id - b.id);
      if (desc) empty.reverse();
      return { cards: sortCards(list, sort, desc), emptyNotes: empty, error: '' };
    } catch (e) {
      return { cards: [] as Card[], emptyNotes: [] as Note[], error: e instanceof SearchError || e instanceof SyntaxError ? e.message : String(e) };
    }
  }, [applied, sort, desc, notesMode, col.version]);

  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const toggleNote = (id: number) => {
    const next = new Set(selectedNotes);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedNotes(next);
  };

  const ids = [...selected];
  const noteIds = () => [
    ...new Set([
      ...ids.map((id) => col.cards.get(id)?.noteId).filter((x): x is number => !!x),
      ...selectedNotes,
    ]),
  ];

  const openCard = (c: Card) => {
    // The sheet edits plain Basic notes; anything else opens the full
    // editor so no formatting or note-type detail is lost.
    if (isPlainBasicNote(c.noteId)) setEditing(c.noteId);
    else navigate(`edit/${c.noteId}`);
  };

  const bulk = async () => {
    await actionSheet(`${ids.length + selectedNotes.size} selected`, [
      { label: 'Select all', run: () => { setSelected(new Set(cards.map((c) => c.id))); setSelectedNotes(new Set(emptyNotes.map((n) => n.id))); } },
      { label: 'Bury', hidden: !ids.length, run: () => col.bury(ids) },
      { label: 'Unbury', hidden: !ids.length, run: () => col.unbury(ids) },
      {
        label: 'Flag…',
        hidden: !ids.length,
        run: async () => {
          const f = await choose('Flag', FLAG_NAMES.map((label, value) => ({ label, value })));
          if (f !== null) col.setFlag(ids, f);
        },
      },
      {
        label: 'Change deck…',
        hidden: !ids.length,
        run: async () => {
          const d = await choose(
            'Move to deck',
            col.sortedDecks().filter((x) => !x.dyn).map((x) => ({ label: x.name, value: x.id })),
          );
          if (d) col.setDeck(ids, d);
        },
      },
      {
        label: 'Add tags…',
        run: async () => {
          const t = await prompt('Add tags', '', { placeholder: 'space separated' });
          if (t?.trim()) col.addTags(noteIds(), t.split(/\s+/));
        },
      },
      {
        label: 'Remove tags…',
        run: async () => {
          const t = await prompt('Remove tags', '', { placeholder: 'space separated' });
          if (t?.trim()) col.removeTags(noteIds(), t.split(/\s+/));
        },
      },
      { label: 'Toggle mark', run: () => noteIds().forEach((n) => col.toggleMark(n)) },
      {
        label: 'Change note type…',
        run: () => {
          const nids = noteIds();
          const types = new Set(nids.map((n) => col.notes.get(n)?.notetypeId));
          if (types.size !== 1) {
            return toast('Select notes that all share one note type to change their type');
          }
          setChangingType(nids);
        },
      },
      {
        label: 'Set due date…',
        hidden: !ids.length,
        run: async () => {
          const v = await prompt('Set due date', '0', { message: 'Days from today. Use a range like 1-7 to spread.', ok: 'Set' });
          if (v === null) return;
          const m = /^(\d+)(?:-(\d+))?$/.exec(v.trim());
          if (!m) return toast('Enter a number or a range like 1-7');
          const lo = Number(m[1]);
          const hi = Number(m[2] ?? m[1]);
          const groups = new Map<number, number[]>();
          for (const id of ids) {
            const d = lo + Math.floor(Math.random() * (hi - lo + 1));
            groups.set(d, [...(groups.get(d) ?? []), id]);
          }
          col.transact('Set due date', () => groups.forEach((g, d) => col.setDueDate(g, d)));
        },
      },
      {
        label: 'Reposition new cards…',
        hidden: !ids.length,
        run: async () => {
          const v = await prompt('Start position', '1', { type: 'number', message: 'New cards are placed in order starting here, shifting others.' });
          if (v !== null) col.repositionNew(ids, Math.max(0, Number(v)), 1, true);
        },
      },
      { label: 'Reset to new (forget)', hidden: !ids.length, run: () => col.forget(ids) },
      {
        label: 'Create filtered deck from selection',
        hidden: !ids.length,
        run: () => {
          const d = col.createFiltered('Filtered Deck', {
            search: `cid:${ids.join(',')}`,
            limit: ids.length,
            order: 'due',
            reschedule: true,
          });
          navigate(`study/${d.id}`);
        },
      },
      {
        label: 'Export selected notes',
        run: () => downloadFile('notes.txt', exportNotesText(col, noteIds()), 'text/plain'),
      },
      {
        label: `Delete ${noteIds().length} note(s)`,
        destructive: true,
        run: async () => {
          const nids = noteIds();
          const cardCount = nids.reduce((sum, n) => sum + col.cardsOfNote(n).length, 0);
          if (!(await confirm('Delete notes?', `${nids.length} note(s) and ${cardCount} card(s) will be permanently deleted.`, 'Delete', true))) return;
          col.deleteNotes(nids);
          setSelected(new Set()); setSelectedNotes(new Set());
          toast('Deleted');
        },
      },
    ]);
  };

  const shown = cards.slice(0, limit);
  const total = cards.length + emptyNotes.length;
  const filtering = filter !== 'all' || query.trim() !== '';
  const emptyText = emptyNotes.length
    ? `, plus ${emptyNotes.length} note${emptyNotes.length === 1 ? '' : 's'} with no cards`
    : '';
  const countText = filtering
    ? `${cards.length} card${cards.length === 1 ? '' : 's'} matching${emptyText}`
    : cards.length > shown.length
      ? `${shown.length} of ${cards.length} cards shown${emptyText}`
      : `${cards.length} card${cards.length === 1 ? '' : 's'} shown${emptyText}`;

  return (
    <div class="screen">
      <NavBar
        title={`Browse (${total}${notesMode ? ' notes' : ''})`}
        left={
          <button class="text-btn" onClick={() => (setSelecting(!selecting), setSelected(new Set()), setSelectedNotes(new Set()))}>
            {selecting ? 'Done' : 'Select'}
          </button>
        }
        right={
          <>
            <button
              class="icon-btn"
              aria-label="Sort"
              onClick={async () => {
                const v = await choose<SortKey | 'dir' | 'mode'>('Sort by', [
                  ...SORTS.map((s) => ({ label: `${s.value === sort ? '✓ ' : ''}${s.label}`, value: s.value })),
                  { label: desc ? 'Ascending order' : 'Descending order', value: 'dir' },
                  { label: notesMode ? 'Show cards' : 'Show notes', value: 'mode' },
                ]);
                if (v === 'dir') setDesc(!desc);
                else if (v === 'mode') setNotesMode(!notesMode);
                else if (v) setSort(v);
              }}
            >
              <Icon name="sort" />
            </button>
            <button class="icon-btn" aria-label="Search help" onClick={() => navigate('help/search')}>
              <Icon name="info" />
            </button>
          </>
        }
      />
      <div class="content browse">
        <div class="large-head">
          <h2>Browse</h2>
          <p class="sub">Every card, searchable in plain words.</p>
        </div>
        <div class="browse-tools">
          <label class={`search-field${query ? ' has-text' : ''}`}>
            <Icon name="browse" />
            <input
              id="browse-search"
              type="search"
              value={query}
              placeholder="Search cards"
              aria-label="Search cards"
              autocapitalize="off"
              autocorrect="off"
              spellcheck={false}
              onInput={(e) => {
                setQuery((e.target as HTMLInputElement).value);
                setLimit(PAGE);
                setSelected(new Set()); setSelectedNotes(new Set());
              }}
            />
            {query && (
              <button
                class="clear-search"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  setSelected(new Set());
                  setSelectedNotes(new Set());
                  document.getElementById('browse-search')?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </label>
          <div class="chips" role="group" aria-label="Filter cards">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                class="chip"
                aria-pressed={filter === f.id}
                onClick={() => {
                  setFilter(f.id);
                  setLimit(PAGE);
                  setSelected(new Set()); setSelectedNotes(new Set());
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        {error && <div class="search-error">{error}</div>}
        <div class="group browse-group">
          <div class="browse-head" aria-hidden="true">
            <span>Front</span>
            <span>Back</span>
            <span>Deck</span>
            <span>Status</span>
          </div>
          {shown.map((c) => (
            <CardRow
              card={c}
              selecting={selecting}
              selected={selected.has(c.id)}
              onClick={() => (selecting ? toggle(c.id) : openCard(c))}
              onLong={() => {
                setSelecting(true);
                toggle(c.id);
              }}
            />
          ))}
          {emptyNotes.map((n) => (
            <NoteRow
              note={n}
              selecting={selecting}
              selected={selectedNotes.has(n.id)}
              onClick={() => (selecting ? toggleNote(n.id) : navigate(`edit/${n.id}`))}
              onLong={() => {
                setSelecting(true);
                toggleNote(n.id);
              }}
            />
          ))}
          {!total && !error && (
            <div class="empty-state">
              <Icon name="browse" />
              <h4>No cards match</h4>
              <p>Try a shorter search, or clear the filter.</p>
            </div>
          )}
        </div>
        <p class="browse-count">{countText}</p>
        {cards.length > limit && (
          <div class="load-more">
            <button class="btn" onClick={() => setLimit(limit + PAGE * 3)}>
              Show more ({cards.length - limit} left)
            </button>
          </div>
        )}
      </div>
      {selecting && selected.size + selectedNotes.size > 0 && (
        <div class="bulk-bar">
          <div class="inner">
            {ids.length > 0 && (
              <button class="btn small" onClick={() => col.setSuspended(ids, !ids.every((id) => col.cards.get(id)?.suspended))}>
                Suspend
              </button>
            )}
            <button class="btn small" onClick={() => void bulk()}>
              Actions ({selected.size + selectedNotes.size})
            </button>
            <button class="btn small" onClick={() => { setSelected(new Set()); setSelectedNotes(new Set()); }}>
              Clear
            </button>
          </div>
        </div>
      )}
      {editing !== null && <CardSheet noteId={editing} onClose={() => setEditing(null)} />}
      {changingType !== null && (
        <ChangeNotetypeSheet
          noteIds={changingType}
          onClose={() => setChangingType(null)}
          onDone={() => {
            setChangingType(null);
            setSelected(new Set()); setSelectedNotes(new Set());
          }}
        />
      )}
    </div>
  );
}

const PILL: Record<string, { cls: string; label: string }> = {
  new: { cls: 'new', label: 'New' },
  learn: { cls: 'learning', label: 'Learning' },
  review: { cls: 'review', label: 'Review' },
  suspended: { cls: 'suspended', label: 'Suspended' },
  buried: { cls: 'suspended', label: 'Buried' },
};

/** Header (tag 2) / Back Extra (tag 3) field of an occlusion type,
 * by tag, then stock name, then stock position — never the mask or
 * image field, so a renamed or reordered type still reads right. */
function occlusionTextField(nt: Notetype, tag: number, name: string, fallback: number, taken: number[]): number {
  const byTag = nt.fieldTags?.indexOf(tag) ?? -1;
  if (byTag >= 0 && !taken.includes(byTag)) return byTag;
  const byName = nt.fields.findIndex((f) => f.toLowerCase() === name);
  if (byName >= 0 && !taken.includes(byName)) return byName;
  return fallback < nt.fields.length && !taken.includes(fallback) ? fallback : -1;
}

/**
 * Distinguishing detail for an image-occlusion row (#284). Every card
 * of an occlusion note renders the same header and image, so the plain
 * front/back preview made a 14-mask note 14 identical rows. The detail
 * names the card's position among the note's mask groups (grouped
 * shapes sharing a cloze number are one card; c0 annotations generate
 * none), how many masks that card covers when grouped, and the Back
 * Extra text — or the image file name when there is no Back Extra, so
 * same-header notes still differ. Null for other note types.
 */
function occlusionRowDetail(nt: Notetype, note: Note, ord: number): { detail: string; header: string } | null {
  if (!isImageOcclusionNotetype(nt)) return null;
  const { occlusion, image } = imageOcclusionFieldIndexes(nt);
  const shapes = parseOcclusions(note.fields[occlusion] ?? '');
  const groups = [...new Set(shapes.filter((s) => s.ordinal > 0).map((s) => s.ordinal))].sort((x, y) => x - y);
  const cloze = ord + 1;
  const position = groups.indexOf(cloze);
  const parts = [position >= 0 ? `Card ${position + 1} of ${groups.length}` : `Card ${cloze}`];
  const grouped = shapes.filter((s) => s.ordinal === cloze).length;
  if (grouped > 1) parts.push(`${grouped} masks`);
  const headerIdx = occlusionTextField(nt, 2, 'header', 2, [occlusion, image]);
  const backIdx = occlusionTextField(nt, 3, 'back extra', 3, [occlusion, image, headerIdx]);
  const backExtra = backIdx >= 0 ? previewText(note.fields[backIdx] ?? '') : '';
  if (backExtra) {
    parts.push(backExtra);
  } else {
    const src = imageFieldSrc(note.fields[image] ?? '');
    const file = src?.split(/[?#]/)[0].split('/').pop();
    if (file) {
      let name = file;
      try {
        name = decodeURIComponent(file);
      } catch {
        // Keep the raw file name when it is not valid percent-encoding.
      }
      parts.push(name);
    }
  }
  return {
    detail: parts.join(' · ').slice(0, 140),
    header: headerIdx >= 0 ? previewText(note.fields[headerIdx] ?? '') : '',
  };
}

function CardRow(props: { card: Card; selecting: boolean; selected: boolean; onClick: () => void; onLong: () => void }) {
  const c = props.card;
  const note = col.notes.get(c.noteId);
  const nt = note && col.notetypes.get(note.notetypeId);
  if (!note || !nt) return null;
  let q = previewText(renderCard(nt, note.fields, c.ord, { tags: note.tags, deck: '' }).question);
  let a = previewText(note.fields[1] ?? '').slice(0, 140);
  const occlusion = occlusionRowDetail(nt, note, c.ord);
  if (occlusion) {
    a = occlusion.detail;
    // A template that renders only the image leaves no readable front;
    // fall back to the Header so the row still says what it is about.
    if (!q.replace(/\(image(?::[^)]*)?\)/g, '').trim()) q = occlusion.header || '(image occlusion)';
  }
  const deck = col.decks.get(c.deckId);
  const status = c.suspended ? 'suspended' : c.buried ? 'buried' : c.state === CardState.New ? 'new' : c.state === CardState.Review ? 'review' : 'learn';
  const pill = PILL[status];
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  return (
    <button
      class={`card-row ${props.selected ? 'selected' : ''} ${props.selecting ? 'selecting' : ''}`}
      onClick={props.onClick}
      onPointerDown={() => (pressTimer = setTimeout(props.onLong, 550))}
      onPointerUp={() => clearTimeout(pressTimer)}
      onPointerLeave={() => clearTimeout(pressTimer)}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onLong();
      }}
    >
      {props.selecting && <span class={`select-box ${props.selected ? 'on' : ''}`}>{props.selected ? '✓' : ''}</span>}
      <span class="texts">
        <span class="front">
          {c.flag > 0 && <span class="flag-dot" style={{ background: FLAG_COLORS[c.flag] }} />}
          {q || '(empty)'}
        </span>
        {a && <span class="back">{a}</span>}
      </span>
      <span class="deck-tag">{deck?.name.split('::').pop()}</span>
      <span class={`status-pill ${pill.cls}`}>{pill.label}</span>
    </button>
  );
}

function NoteRow(props: { note: Note; selecting: boolean; selected: boolean; onClick: () => void; onLong: () => void }) {
  const note = props.note;
  const nt = col.notetypes.get(note.notetypeId);
  if (!nt) return null;
  const texts = note.fields.map((f) => previewText(f));
  // The sort field can hold markup (an occlusion mask list); fall back
  // to the first readable field, then the note type name.
  const front = texts[nt.sortField] && !texts[nt.sortField].includes('image-occlusion:')
    ? texts[nt.sortField]
    : texts.find((t) => t && !t.includes('image-occlusion:')) || nt.name;
  const back = texts.find((t) => t && t !== front && !t.includes('image-occlusion:')) ?? '';
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  return (
    <button
      class={`card-row ${props.selected ? 'selected' : ''} ${props.selecting ? 'selecting' : ''}`}
      onClick={props.onClick}
      onPointerDown={() => (pressTimer = setTimeout(props.onLong, 550))}
      onPointerUp={() => clearTimeout(pressTimer)}
      onPointerLeave={() => clearTimeout(pressTimer)}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onLong();
      }}
    >
      {props.selecting && <span class={`select-box ${props.selected ? 'on' : ''}`}>{props.selected ? '✓' : ''}</span>}
      <span class="texts">
        <span class="front">{front}</span>
        {back && <span class="back">{back.slice(0, 140)}</span>}
      </span>
      <span class="deck-tag" />
      <span class="status-pill suspended">No cards</span>
    </button>
  );
}

function sortCards(list: Card[], key: SortKey, desc: boolean): Card[] {
  const sortField = (c: Card) => {
    const n = col.notes.get(c.noteId);
    const nt = n && col.notetypes.get(n.notetypeId);
    return stripHtml(n?.fields[nt?.sortField ?? 0] ?? '').toLowerCase();
  };
  const dueKey = (c: Card) => (c.state === CardState.New ? 1e9 + (c.odue ?? c.due) : (col.dueDay(c) ?? 0));
  const getters: Record<SortKey, (c: Card) => number | string> = {
    added: (c) => c.noteId * 100 + c.ord,
    due: dueKey,
    sortField,
    ivl: (c) => c.ivl,
    ease: (c) => (col.settings.scheduler === 'fsrs' ? c.difficulty ?? 0 : c.ease),
    reps: (c) => c.reps,
    lapses: (c) => c.lapses,
    modified: (c) => c.mod,
  };
  const g = getters[key];
  const decorated = list.map((c) => [g(c), c] as const);
  decorated.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (desc) decorated.reverse();
  return decorated.map((d) => d[1]);
}

export function SearchHelp() {
  const rows: [string, string][] = [
    ['dog cat', 'notes containing both words'],
    ['dog or cat', 'either word'],
    ['-cat', 'without “cat”'],
    ['"a phrase"', 'exact phrase'],
    ['d*g, d_g', 'wildcards (any text, one character)'],
    ['front:dog', 'field “Front” is exactly dog (use * for partial)'],
    ['deck:French', 'deck and its subdecks; deck:current, deck:filtered'],
    ['tag:verb', 'tag and child tags; tag:none'],
    ['is:due / is:new / is:learn / is:review', 'card state'],
    ['is:suspended / is:buried / is:marked / is:leech', ''],
    ['flag:1 … flag:7', 'red, orange, green, blue, pink, turquoise, purple; flag:0 = none'],
    ['rated:7, rated:7:1', 'answered in the last 7 days (with Again)'],
    ['introduced:3, added:3, edited:3', 'first studied / added / edited recently'],
    ['prop:ivl>=30', 'also due, reps, lapses, ease, pos, s, d, r'],
    ['prop:due=1', 'due tomorrow; prop:due<0 = overdue'],
    ['note:Basic, card:2', 'note type / card template'],
    ['nid:123, cid:1,2', 'by id'],
    ['re:^\\d+$, w:word', 'regex / whole word'],
  ];
  return (
    <div class="screen">
      <NavBar title="Search Syntax" backTo="browse" add={false} />
      <div class="content">
        <div class="detail-card">
          <table class="simple">
            <tbody>
              {rows.map(([k, v]) => (
                <tr>
                  <td style="text-align:left;white-space:nowrap">
                    <code>{k}</code>
                  </td>
                  <td style="text-align:left" class="muted">
                    {v}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p class="hint-text">Terms are combined with AND. Group with parentheses: <code>(dog or cat) -tag:pets</code></p>
      </div>
    </div>
  );
}
