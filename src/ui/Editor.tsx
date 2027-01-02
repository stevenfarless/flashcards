import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { col, toast, useCol } from './state';
import { Icon, NavBar, choose, confirm } from './components';
import { cardOrdinals, clozeNumbers, renderCard } from '../core/template';
import { CardView, sanitize } from './CardView';
import { DEFAULT_DECK_ID } from '../core/collection';
import { NT_BASIC } from '../core/notetypes';
import { imageFieldSrc, imageOcclusionFieldIndexes, isImageOcclusionNotetype, parseOcclusions } from '../core/imageOcclusion';
import { ImageOcclusionEditor } from './ImageOcclusionEditor';
import { PracticeRecorder } from './PracticeRecord';
import { EditorRecord, appendSoundTag, recordingFilename, soundTagsIn } from './EditorRecord';

function FieldEditor(props: {
  name: string;
  value: string;
  onChange: (html: string) => void;
  autofocus?: boolean;
  registerFocus: (el: HTMLDivElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Only push external value changes into the DOM (keeps the caret stable while typing).
  useEffect(() => {
    if (ref.current && ref.current.innerHTML !== props.value) ref.current.innerHTML = sanitize(props.value);
  }, [props.value]);
  useEffect(() => {
    if (props.autofocus) ref.current?.focus();
  }, []);
  return (
    <label class="field">
      <span>{props.name}</span>
      <div
        ref={ref}
        class="field-editor"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={props.name}
        data-placeholder={props.name}
        onFocus={() => ref.current && props.registerFocus(ref.current)}
        onInput={() => props.onChange(normalizeHtml(ref.current!.innerHTML))}
        onPaste={(e) => {
          // Paste as plain text to avoid bringing in foreign styling.
          e.preventDefault();
          const text = e.clipboardData?.getData('text/plain') ?? '';
          document.execCommand('insertText', false, text);
        }}
      />
    </label>
  );
}

function normalizeHtml(html: string): string {
  const h = html.replace(/<div><br><\/div>/g, '<br>').replace(/<div>/g, '<br>').replace(/<\/div>/g, '');
  return h === '<br>' ? '' : h;
}

export function TagInput(props: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [text, setText] = useState('');
  const all = useMemo(() => [...col.allTags().keys()], [col.version]);
  const suggestions = text ? all.filter((t) => t.toLowerCase().startsWith(text.toLowerCase()) && !props.tags.includes(t)).slice(0, 6) : [];
  const commit = (raw: string) => {
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length) props.onChange([...props.tags, ...parts.filter((p) => !props.tags.includes(p))]);
    setText('');
  };
  return (
    <div>
      <div class="tag-input">
        {props.tags.map((t) => (
          <span class="tag">
            {t}
            <button aria-label={`Remove ${t}`} onClick={() => props.onChange(props.tags.filter((x) => x !== t))}>
              ×
            </button>
          </span>
        ))}
        <input
          type="text"
          value={text}
          placeholder="Add tags…"
          aria-label="Tags"
          autocapitalize="off"
          onInput={(e) => {
            const v = (e.target as HTMLInputElement).value;
            if (/\s$/.test(v)) commit(v);
            else setText(v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit(text);
            } else if (e.key === 'Backspace' && !text && props.tags.length) {
              props.onChange(props.tags.slice(0, -1));
            }
          }}
          onBlur={() => text && commit(text)}
        />
      </div>
      {suggestions.length > 0 && (
        <div class="chips" style="padding:6px 0 0">
          {suggestions.map((s) => (
            <button class="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => commit(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Add a new note (noteId undefined) or edit an existing one. */
export function NoteEditor(props: { noteId?: number; deckId?: number; onDone: () => void }) {
  useCol();
  const existing = props.noteId ? col.notes.get(props.noteId) : undefined;
  const lastNt = Number(localStorage.getItem('add.notetype')) || NT_BASIC;
  const [ntId, setNtId] = useState(existing?.notetypeId ?? (col.notetypes.has(lastNt) ? lastNt : NT_BASIC));
  const nt = col.notetypes.get(ntId)!;
  const defaultDeck =
    props.deckId ??
    (Number(localStorage.getItem('add.deck')) || col.settings.currentDeckId || DEFAULT_DECK_ID);
  const [deckId, setDeckId] = useState(col.decks.has(defaultDeck) && !col.decks.get(defaultDeck)!.dyn ? defaultDeck : DEFAULT_DECK_ID);
  const [fields, setFields] = useState<string[]>(existing ? [...existing.fields] : nt.fields.map(() => ''));
  const [tags, setTags] = useState<string[]>(existing ? [...existing.tags] : JSON.parse(localStorage.getItem('add.tags') ?? '[]'));
  const [preview, setPreview] = useState(false);
  // Card number of the mask selected in the image occlusion editor;
  // the preview shows that mask's card (#218).
  const [previewOrdinal, setPreviewOrdinal] = useState<number | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const focused = useRef<HTMLDivElement | null>(null);
  // Saved recordings (#345 part 2). The recorder lives here so Save
  // and Close can refuse to silently drop an unattached take, and so
  // leaving the editor releases the microphone.
  const recorderRef = useRef<PracticeRecorder | null>(null);
  if (!recorderRef.current) recorderRef.current = new PracticeRecorder({ saved: true });
  const recorder = recorderRef.current;
  // Recordings attached in this editor session. If the session ends
  // in discard, ones no saved note references are removed instead of
  // lingering as orphaned media the user believes they threw away.
  const attachedRef = useRef<string[]>([]);
  const [, bumpRecord] = useState(0);
  // Removes this session's attachments that no saved note references.
  // The reference check is what makes it safe on every exit path —
  // close/discard, delete-note, and unmount (browser navigation) —
  // including right after a save, where the saved note's own
  // reference keeps its recording (#350).
  const dropUnreferencedAttachments = () => {
    for (const filename of attachedRef.current) {
      const referenced = [...col.notes.values()].some((n) => n.fields.some((f) => f.includes(`[sound:${filename}]`)));
      if (!referenced) col.deleteMedia(filename);
    }
    attachedRef.current = [];
  };
  useEffect(() => recorder.subscribe(() => bumpRecord((x) => x + 1)), [recorder]);
  useEffect(
    () => () => {
      recorder.discard();
      dropUnreferencedAttachments();
    },
    // dropUnreferencedAttachments reads only refs and the collection,
    // so the first render's copy stays correct for the unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recorder],
  );
  // Field a recording attaches to: the field last tapped into. It
  // starts on the field that already holds audio (an added take goes
  // beside the original), else the first field.
  const [recordField, setRecordField] = useState(() => {
    if (existing) {
      const withAudio = existing.fields.findIndex((f) => soundTagsIn(f).length > 0);
      if (withAudio >= 0) return withAudio;
    }
    return 0;
  });

  useEffect(() => {
    if (!existing) setFields((f) => nt.fields.map((_, i) => f[i] ?? ''));
    // A mask selection from the previous note type must not steer
    // the preview of the next one.
    setPreviewOrdinal(null);
  }, [ntId]);

  const recordStatus = recorder.state.status;
  const dirty =
    (existing
      ? JSON.stringify(fields) !== JSON.stringify(existing.fields) || JSON.stringify(tags) !== JSON.stringify(existing.tags)
      : fields.some((f) => f.trim())) || recordStatus !== 'idle' && recordStatus !== 'error';

  const close = async () => {
    if (dirty && !(await confirm('Discard changes?', undefined, 'Discard', true))) return;
    recorder.discard();
    // Discarding the session discards its attachments too, unless a
    // note saved earlier in the session already references them.
    dropUnreferencedAttachments();
    props.onDone();
  };

  const isIO = isImageOcclusionNotetype(nt);
  const { occlusion: occlusionIdx, image: imageIdx } = imageOcclusionFieldIndexes(nt);
  // The recording target must be a field the editor actually shows:
  // never an image-occlusion internals field, never past the end
  // after a note-type switch.
  const recordable = nt.fields.map((_, i) => i).filter((i) => !(isIO && (i === occlusionIdx || i === imageIdx)));
  const recordIdx = recordable.includes(recordField) ? recordField : (recordable[0] ?? 0);
  const recordFieldName = nt.fields[recordIdx] ?? 'Front';
  const canRecord = PracticeRecorder.supported();

  const attachRecording = (clip: Blob) => {
    const filename = recordingFilename(clip.type || 'audio/webm', col.mediaNames);
    void col.putMedia(filename, clip);
    attachedRef.current.push(filename);
    setFields((f) => {
      const next = [...f];
      next[recordIdx] = appendSoundTag(next[recordIdx] ?? '', filename);
      return next;
    });
    recorder.discard();
    toast(`Recording added to ${recordFieldName}. It stays on this device and does not sync.`);
  };

  const save = () => {
    if (recordStatus === 'recording' || recordStatus === 'requesting') {
      return toast('Stop the recording first, then attach or discard it');
    }
    if (recordStatus === 'recorded' || recordStatus === 'playing') {
      return toast(`Attach the recording to ${recordFieldName} or discard it first`);
    }
    if (isIO) {
      if (!imageFieldSrc(fields[imageIdx] ?? '')) return toast('Select an image first');
      if (!parseOcclusions(fields[occlusionIdx] ?? '').some((shape) => shape.ordinal > 0)) {
        return toast('Draw at least one mask on the image');
      }
    }
    try {
      if (existing) {
        col.updateNote({ ...existing, notetypeId: ntId, fields, tags });
        toast('Saved');
        props.onDone();
      } else {
        col.addNote(ntId, fields, tags, deckId);
        localStorage.setItem('add.notetype', String(ntId));
        localStorage.setItem('add.deck', String(deckId));
        localStorage.setItem('add.tags', JSON.stringify(tags));
        setFields(nt.fields.map(() => ''));
        setPreviewOrdinal(null);
        setResetKey((k) => k + 1);
        toast('Added');
      }
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const deleteNote = async () => {
    if (!existing) return;
    const count = col.cardsOfNote(existing.id).length;
    const base =
      count === 0
        ? 'This note has no cards. It will be permanently deleted.'
        : `The note and its ${count} card${count === 1 ? '' : 's'} will be permanently deleted.`;
    const message = dirty ? `${base} Unsaved edits will be discarded.` : base;
    if (!(await confirm('Delete note?', message, 'Delete', true))) return;
    recorder.discard();
    col.deleteNotes([existing.id]);
    // Same cleanup as the discard path (#350): a recording attached
    // this session and never saved into a surviving note goes with
    // the note instead of lingering unreferenced. Runs after the
    // delete so the deleted note's own fields no longer count as a
    // reference.
    dropUnreferencedAttachments();
    toast('Deleted');
    props.onDone();
  };

  const exec = (cmd: string) => {
    focused.current?.focus();
    document.execCommand(cmd);
  };

  const insertCloze = (sameNumber: boolean) => {
    const el = focused.current;
    if (!el) return toast('Select text in a field first');
    const all = fields.join(' ');
    const nums = clozeNumbers(all);
    const max = nums.length ? Math.max(...nums) : 0;
    const n = sameNumber ? Math.max(1, max) : max + 1;
    el.focus();
    const sel = window.getSelection();
    const text = sel?.toString() ?? '';
    document.execCommand('insertText', false, `{{c${n}::${text}}}`);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        save();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        insertCloze(e.altKey);
      } else if (e.key === 'Escape') {
        void close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const cards = existing ? col.cardsOfNote(existing.id) : [];
  // The header count follows the fields being edited, not the saved
  // cards, so adding a mask or cloze deletion updates it at once
  // instead of after save/reopen (#218).
  const prospectiveCards = nt.kind === 'cloze' ? cardOrdinals(nt, fields).length : cards.length;
  const previewOrd =
    nt.kind === 'cloze'
      ? previewOrdinal !== null && cardOrdinals(nt, fields).includes(previewOrdinal - 1)
        ? previewOrdinal - 1
        : Math.max(0, (clozeNumbers(fields.join(' '))[0] ?? 1) - 1)
      : 0;
  const previewHtml = useMemo(() => {
    if (!preview) return null;
    try {
      return renderCard(nt, fields, previewOrd, {
        tags,
        deck: col.decks.get(deckId)?.name ?? '',
      });
    } catch {
      return null;
    }
    // previewOrd derives from fields/previewOrdinal, both listed.
  }, [preview, fields, ntId, previewOrdinal]);

  const decks = col.sortedDecks().filter((d) => !d.dyn);

  // Formatting acts on the focused text field. For image occlusion
  // notes it sits below the mask editor, above Header/Back Extra,
  // instead of cluttering the space above the image (#218); text
  // annotations are plain text and never used it. The Preview toggle
  // stays in the top row either way.
  const formattingButtons = (
    <>
      <button title="Bold (Ctrl+B)" onMouseDown={(e) => e.preventDefault()} onClick={() => exec('bold')}>
        <b>B</b>
      </button>
      <button title="Italic (Ctrl+I)" onMouseDown={(e) => e.preventDefault()} onClick={() => exec('italic')}>
        <i>I</i>
      </button>
      <button title="Underline (Ctrl+U)" onMouseDown={(e) => e.preventDefault()} onClick={() => exec('underline')}>
        <u>U</u>
      </button>
      <button title="Clear formatting" onMouseDown={(e) => e.preventDefault()} onClick={() => exec('removeFormat')}>
        T̶
      </button>
      {nt.kind === 'cloze' && !isIO && (
        <>
          <button title="Cloze deletion (Ctrl+Shift+C)" onMouseDown={(e) => e.preventDefault()} onClick={() => insertCloze(false)}>
            [...]
          </button>
          <button title="Cloze, same number (Ctrl+Alt+Shift+C)" onMouseDown={(e) => e.preventDefault()} onClick={() => insertCloze(true)}>
            [..]=
          </button>
        </>
      )}
    </>
  );

  return (
    <div class="screen" style="min-height:auto">
      <NavBar
        title={existing ? 'Edit' : 'Add'}
        left={
          <button class="text-btn" onClick={() => void close()}>
            {existing ? 'Cancel' : 'Close'}
          </button>
        }
        right={
          <button class="text-btn" style="font-weight:600" onClick={save} title="Ctrl+Enter">
            {existing ? 'Save' : 'Add'}
          </button>
        }
      />
      <div class="content" style="padding-bottom:40px">
        <div class="group">
          <button
            class="row"
            disabled={!!existing}
            onClick={async () => {
              const v = await choose(
                'Note type',
                [...col.notetypes.values()].map((n) => ({ label: n.name, value: n.id })),
              );
              if (v) setNtId(v);
            }}
          >
            <div class="grow">Type</div>
            <div class="value">{nt.name}</div>
          </button>
          {!existing ? (
            <button
              class="row"
              onClick={async () => {
                const v = await choose('Deck', decks.map((d) => ({ label: d.name, value: d.id })));
                if (v) setDeckId(v);
              }}
            >
              <div class="grow">Deck</div>
              <div class="value" style="max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                {col.decks.get(deckId)?.name}
              </div>
            </button>
          ) : (
            <div class="row static">
              <div class="grow">Cards</div>
              <div class="value">{prospectiveCards}</div>
            </div>
          )}
        </div>

        <div class="editor-toolbar">
          {!isIO && formattingButtons}
          {canRecord && recordStatus === 'idle' && (
            <button
              title={`Record audio for the ${recordFieldName} field`}
              aria-label={`Record audio for the ${recordFieldName} field`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void recorder.start()}
            >
              <Icon name="mic" size={16} />
            </button>
          )}
          <button style="margin-left:auto" onClick={() => setPreview((p) => !p)}>
            {preview ? 'Hide preview' : 'Preview'}
          </button>
        </div>
        {canRecord && (
          <EditorRecord
            recorder={recorder}
            fieldName={recordFieldName}
            existingAudio={soundTagsIn(fields[recordIdx] ?? '').length}
            onAttach={attachRecording}
          />
        )}
        {canRecord && recordStatus === 'idle' && (
          <p class="hint-text" style="margin:0 4px 8px">
            The microphone records audio for {recordFieldName} (tap another field first to change that).
            Recordings stay on this device and do not sync.
          </p>
        )}

        <div key={resetKey}>
          {isIO && (
            <ImageOcclusionEditor
              occlusion={fields[occlusionIdx] ?? ''}
              image={fields[imageIdx] ?? ''}
              onChange={(occlusion, image) =>
                setFields((f) => {
                  const next = [...f];
                  next[occlusionIdx] = occlusion;
                  next[imageIdx] = image;
                  return next;
                })
              }
              onSelectOrdinal={setPreviewOrdinal}
            />
          )}
          {isIO && <div class="editor-toolbar">{formattingButtons}</div>}
          {nt.fields.map((name, i) =>
            isIO && (i === occlusionIdx || i === imageIdx) ? null : (
              <FieldEditor
                name={name}
                value={fields[i] ?? ''}
                autofocus={i === 0 && !existing && !isIO}
                registerFocus={(el) => {
                  focused.current = el;
                  setRecordField(i);
                }}
                onChange={(html) =>
                  setFields((f) => {
                    const next = [...f];
                    next[i] = html;
                    return next;
                  })
                }
              />
            ),
          )}
        </div>

        <label class="field">
          <span>Tags</span>
          <TagInput tags={tags} onChange={setTags} />
        </label>

        {previewHtml && (
          <div class="group" style="padding:0">
            <div class="group-title" style="margin:10px 16px 0">
              Front{nt.kind === 'cloze' ? ` · Card ${previewOrd + 1}` : ''}
            </div>
            <CardView html={previewHtml.question} tts={previewHtml.tts} css={nt.css} />
            <div class="group-title" style="margin:10px 16px 0">Back</div>
            <CardView html={previewHtml.answer} tts={previewHtml.tts} css={nt.css} />
          </div>
        )}

        {nt.kind === 'cloze' && !isIO && (
          <p class="hint-text">
            Select text and tap [...] to make a cloze deletion. Use <code>{'{{c1::text::hint}}'}</code> for hints.
          </p>
        )}

        {existing && (
          <div class="group" style="margin-top:24px">
            <button class="row" onClick={() => void deleteNote()}>
              <span style="color:var(--danger)">Delete note</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AddScreen({ deckId }: { deckId?: number }) {
  return <NoteEditor deckId={deckId} onDone={() => history.back()} />;
}

export function EditScreen({ noteId }: { noteId: number }) {
  if (!col.notes.has(noteId)) return <div class="empty-state">Note not found.</div>;
  return <NoteEditor noteId={noteId} onDone={() => history.back()} />;
}
