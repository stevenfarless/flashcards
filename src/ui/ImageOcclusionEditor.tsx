import { useEffect, useRef, useState } from 'preact/hooks';
import { col, toast } from './state';
import {
  imageFieldSrc,
  occlusionFieldRemainder,
  parseOcclusions,
  serializeOcclusions,
  type OcclusionShape,
} from '../core/imageOcclusion';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Bounding box of a shape as image fractions, for overlay placement. */
function bounds(shape: OcclusionShape): { left: number; top: number; width: number; height: number } {
  if (shape.type === 'ellipse') {
    return { left: shape.left, top: shape.top, width: (shape.rx ?? 0) * 2, height: (shape.ry ?? 0) * 2 };
  }
  if (shape.type === 'polygon' && shape.points?.length) {
    // Points are stored where first drawn; left/top is the current
    // bounding-box origin, and rendering offsets points by
    // left-minX (Anki semantics after a polygon is moved).
    const xs = shape.points.map((p) => p.x);
    const ys = shape.points.map((p) => p.y);
    return {
      left: shape.left,
      top: shape.top,
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
  }
  return { left: shape.left, top: shape.top, width: shape.width ?? 0, height: shape.height ?? 0 };
}

function moveShape(shape: OcclusionShape, dx: number, dy: number): OcclusionShape {
  const b = bounds(shape);
  const clampedDx = Math.min(Math.max(dx, -b.left), 1 - b.left - b.width);
  const clampedDy = Math.min(Math.max(dy, -b.top), 1 - b.top - b.height);
  // Polygons move by left/top alone; their points stay where drawn
  // and rendering applies the offset, as in Anki.
  return { ...shape, left: shape.left + clampedDx, top: shape.top + clampedDy };
}

type Drag =
  | { kind: 'draw'; pointerId: number; startX: number; startY: number }
  | { kind: 'move'; pointerId: number; index: number; lastX: number; lastY: number }
  | { kind: 'resize'; pointerId: number; index: number };

/**
 * Mask editor for Image Occlusion notes: pick an image (stored as
 * local media, like imported media), drag to draw rectangular masks,
 * drag a mask to move it, drag its corner to resize, and assign masks
 * to cards (masks sharing a card number hide and reveal together).
 * Ellipse, polygon, and text shapes from imported notes are shown and
 * can be moved, regrouped, or deleted; drawing new ones is not
 * supported yet. Pointer events cover mouse and touch alike.
 */
export function ImageOcclusionEditor(props: {
  occlusion: string;
  image: string;
  onChange: (occlusion: string, image: string) => void;
}) {
  const [shapes, setShapes] = useState<OcclusionShape[]>(() => parseOcclusions(props.occlusion));
  const [hideAll, setHideAll] = useState(() => {
    const parsed = parseOcclusions(props.occlusion);
    return parsed.length ? parsed.some((s) => s.occludeInactive) : true;
  });
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<OcclusionShape | null>(null);
  const [imageUrl, setImageUrl] = useState<string | undefined>(undefined);
  const [imageMissing, setImageMissing] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<Drag | null>(null);
  // The last value handed to the parent, so parent re-renders with our
  // own value do not reset the editor; a genuinely different value
  // (switching notes) does.
  const emittedRef = useRef(props.occlusion);
  const remainderRef = useRef(occlusionFieldRemainder(props.occlusion));
  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;
  const hideAllRef = useRef(hideAll);
  hideAllRef.current = hideAll;

  useEffect(() => {
    if (props.occlusion !== emittedRef.current) {
      emittedRef.current = props.occlusion;
      remainderRef.current = occlusionFieldRemainder(props.occlusion);
      const parsed = parseOcclusions(props.occlusion);
      setShapes(parsed);
      setHideAll(parsed.length ? parsed.some((s) => s.occludeInactive) : true);
      setSelected(null);
    }
  }, [props.occlusion]);

  // Emitting preserves each shape's own occludeInactive flag; only
  // the mode toggle rewrites it, so mixed imported flags survive edits.
  const emit = (next: OcclusionShape[], image = props.image) => {
    const remainder = remainderRef.current;
    const serialized = serializeOcclusions(next) + (remainder ? `${remainder}<br>` : '');
    emittedRef.current = serialized;
    setShapes(next);
    props.onChange(serialized, image);
  };
  const setMode = (nextHideAll: boolean) => {
    setHideAll(nextHideAll);
    emit(shapesRef.current.map((s) => ({ ...s, occludeInactive: nextHideAll })));
  };

  const src = imageFieldSrc(props.image);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    setImageUrl(undefined);
    setImageMissing(false);
    if (!src) return;
    if (/^(https?:|data:|blob:)/i.test(src)) {
      setImageUrl(src);
      return;
    }
    let mediaName = src;
    try {
      mediaName = decodeURIComponent(src);
    } catch {
      // A bare % in an imported filename is not valid encoding; the
      // raw name is still the media key to try.
    }
    void col.getMedia(mediaName).then((blob) => {
      if (cancelled) return;
      if (!blob) {
        setImageMissing(true);
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      setImageUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  const pickImage = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      toast('Choose an image file');
      return;
    }
    const ext = (file.name.split('.').pop() || file.type.split('/')[1] || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const name = `io-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    try {
      await col.putMedia(name, file);
    } catch {
      toast('The image could not be saved on this device');
      return;
    }
    emit(shapesRef.current, `<img src="${name}">`);
  };

  // Paste an image from the clipboard, as Anki's editor allows. Text
  // pastes carry no image file and pass through untouched.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      // Pasting while typing in Header/Back Extra etc. is not an
      // image-replace gesture.
      if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable]')) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (file) {
        e.preventDefault();
        void pickImage(file);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [props.image]);

  const stagePoint = (e: PointerEvent) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return { x: clamp01((e.clientX - rect.left) / rect.width), y: clamp01((e.clientY - rect.top) / rect.height) };
  };

  const onStagePointerDown = (e: PointerEvent) => {
    if (!imageUrl || e.button > 0 || dragRef.current) return;
    const target = e.target as HTMLElement;
    if (target.closest('.io-mask, .io-handle')) return;
    const point = stagePoint(e);
    dragRef.current = { kind: 'draw', pointerId: e.pointerId, startX: point.x, startY: point.y };
    stageRef.current!.setPointerCapture(e.pointerId);
    setSelected(null);
  };

  const onMaskPointerDown = (index: number) => (e: PointerEvent) => {
    if (e.button > 0 || dragRef.current) return;
    e.stopPropagation();
    stageRef.current?.focus();
    const point = stagePoint(e);
    dragRef.current = { kind: 'move', pointerId: e.pointerId, index, lastX: point.x, lastY: point.y };
    stageRef.current!.setPointerCapture(e.pointerId);
    setSelected(index);
  };

  const onHandlePointerDown = (index: number) => (e: PointerEvent) => {
    if (e.button > 0 || dragRef.current) return;
    e.stopPropagation();
    stageRef.current?.focus();
    dragRef.current = { kind: 'resize', pointerId: e.pointerId, index };
    stageRef.current!.setPointerCapture(e.pointerId);
    setSelected(index);
  };

  const onStagePointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const point = stagePoint(e);
    if (drag.kind === 'draw') {
      const left = Math.min(drag.startX, point.x);
      const top = Math.min(drag.startY, point.y);
      setDraft({
        ordinal: 0,
        type: 'rect',
        left,
        top,
        width: Math.abs(point.x - drag.startX),
        height: Math.abs(point.y - drag.startY),
        occludeInactive: hideAllRef.current,
      });
    } else if (drag.kind === 'move') {
      const dx = point.x - drag.lastX;
      const dy = point.y - drag.lastY;
      drag.lastX = point.x;
      drag.lastY = point.y;
      if (dx || dy) {
        const next = shapesRef.current.map((s, i) => (i === drag.index ? moveShape(s, dx, dy) : s));
        emit(next);
      }
    } else {
      const next = shapesRef.current.map((s, i) => {
        if (i !== drag.index) return s;
        if (s.type === 'ellipse') {
          return { ...s, rx: Math.max(0.005, (point.x - s.left) / 2), ry: Math.max(0.005, (point.y - s.top) / 2) };
        }
        return { ...s, width: Math.max(0.01, point.x - s.left), height: Math.max(0.01, point.y - s.top) };
      });
      emit(next);
    }
  };

  const onStagePointerUp = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === 'draw' && draft && (draft.width ?? 0) >= 0.01 && (draft.height ?? 0) >= 0.01) {
      const ordinal = Math.max(0, ...shapesRef.current.map((s) => s.ordinal)) + 1;
      const next = [...shapesRef.current, { ...draft, ordinal }];
      emit(next);
      setSelected(next.length - 1);
    }
    setDraft(null);
  };

  const onStageKeyDown = (e: KeyboardEvent) => {
    if (selected === null) return;
    const step = e.shiftKey ? 0.02 : 0.005;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelected();
    } else if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      if (e.altKey) {
        // Alt+arrows resize the selected mask.
        emit(
          shapesRef.current.map((s, i) => {
            if (i !== selected) return s;
            if (s.type === 'ellipse') {
              return { ...s, rx: Math.max(0.005, (s.rx ?? 0) + dx / 2), ry: Math.max(0.005, (s.ry ?? 0) + dy / 2) };
            }
            if (s.type === 'rect') {
              return { ...s, width: Math.max(0.01, (s.width ?? 0) + dx), height: Math.max(0.01, (s.height ?? 0) + dy) };
            }
            return s;
          }),
        );
      } else {
        emit(shapesRef.current.map((s, i) => (i === selected ? moveShape(s, dx, dy) : s)));
      }
    }
  };

  const deleteSelected = () => {
    if (selected === null) return;
    emit(shapesRef.current.filter((_, i) => i !== selected));
    setSelected(null);
    stageRef.current?.focus();
  };

  const setSelectedOrdinal = (ordinal: number) => {
    if (selected === null || ordinal < 1) return;
    emit(
      shapesRef.current.map((s, i) => (i === selected ? { ...s, ordinal } : s)),
    );
  };

  const cardCount = new Set(shapes.filter((s) => s.ordinal > 0).map((s) => s.ordinal)).size;
  const selectedShape = selected !== null ? shapes[selected] : undefined;

  return (
    <div class="io-editor">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label="Choose image"
        onChange={(e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          (e.target as HTMLInputElement).value = '';
          if (file) void pickImage(file);
        }}
      />
      {!src ? (
        <div class="io-empty">
          <button type="button" class="btn primary" onClick={() => fileRef.current?.click()}>
            Select image
          </button>
          <p class="hint-text">Or paste an image from the clipboard. The image stays on this device.</p>
        </div>
      ) : imageMissing ? (
        <div class="io-empty">
          <p class="hint-text">This note's image is not on this device (images do not sync). Choose it again to edit the masks.</p>
          <button type="button" class="btn" onClick={() => fileRef.current?.click()}>
            Select image
          </button>
        </div>
      ) : (
        <>
          <div
            ref={stageRef}
            class="io-stage"
            tabIndex={0}
            role="group"
            aria-label="Image with masks. Drag on the image to draw a mask."
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={(e: PointerEvent) => {
              // A cancelled gesture (scroll takeover) discards the
              // draft instead of committing a mask; a cancel from an
              // ignored second touch must not kill the active drag.
              if (dragRef.current?.pointerId !== e.pointerId) return;
              dragRef.current = null;
              setDraft(null);
            }}
            onKeyDown={onStageKeyDown}
          >
            {imageUrl && <img src={imageUrl} alt="" draggable={false} />}
            {shapes.map((shape, i) => {
              const b = bounds(shape);
              const width = b.width || 0.05;
              const height = b.height || 0.05;
              const style =
                `left:${b.left * 100}%;top:${b.top * 100}%;width:${width * 100}%;height:${height * 100}%` +
                (shape.angle ? `;transform:rotate(${shape.angle}deg);transform-origin:0 0` : '');
              const label = shape.ordinal > 0 ? `Mask, card ${shape.ordinal}` : 'Annotation';
              if (shape.type === 'polygon') {
                return (
                  <svg key={i} class="io-polygon" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <polygon
                      class={`io-mask-shape${i === selected ? ' selected' : ''}`}
                      role="button"
                      tabindex={0}
                      aria-label={label}
                      aria-pressed={i === selected}
                      onFocus={() => setSelected(i)}
                      onKeyDown={(e: KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelected(i);
                          stageRef.current?.focus();
                        }
                      }}
                      points={(shape.points ?? [])
                        .map(
                          (p) =>
                            `${((p.x + shape.left - Math.min(...(shape.points ?? []).map((q) => q.x))) * 100).toFixed(4)},${((p.y + shape.top - Math.min(...(shape.points ?? []).map((q) => q.y))) * 100).toFixed(4)}`,
                        )
                        .join(' ')}
                      onPointerDown={onMaskPointerDown(i)}
                    />
                  </svg>
                );
              }
              return (
                <div
                  key={i}
                  class={`io-mask${shape.type === 'ellipse' ? ' ellipse' : ''}${shape.type === 'text' ? ' text' : ''}${i === selected ? ' selected' : ''}`}
                  style={style}
                  role="button"
                  tabIndex={0}
                  aria-label={label}
                  aria-pressed={i === selected}
                  onFocus={() => setSelected(i)}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelected(i);
                      stageRef.current?.focus();
                    }
                  }}
                  onPointerDown={onMaskPointerDown(i)}
                >
                  {shape.type === 'text' ? (
                    <span class="io-mask-text">{shape.text}</span>
                  ) : (
                    <span class="io-badge">{shape.ordinal}</span>
                  )}
                  {i === selected && (shape.type === 'rect' || shape.type === 'ellipse') && (
                    <span class="io-handle" aria-hidden="true" onPointerDown={onHandlePointerDown(i)} />
                  )}
                </div>
              );
            })}
            {draft && (
              <div
                class="io-mask draft"
                style={`left:${draft.left * 100}%;top:${draft.top * 100}%;width:${(draft.width ?? 0) * 100}%;height:${(draft.height ?? 0) * 100}%`}
              />
            )}
          </div>
          <div class="io-toolbar">
            <div class="io-mode" role="group" aria-label="Occlusion mode">
              <button
                type="button"
                class={hideAll ? 'active' : ''}
                aria-pressed={hideAll}
                onClick={() => setMode(true)}
              >
                Hide all, guess one
              </button>
              <button
                type="button"
                class={!hideAll ? 'active' : ''}
                aria-pressed={!hideAll}
                onClick={() => setMode(false)}
              >
                Hide one, guess one
              </button>
            </div>
            <button
              type="button"
              class="btn small"
              onClick={() => {
                const ordinal = Math.max(0, ...shapesRef.current.map((s) => s.ordinal)) + 1;
                const next = [
                  ...shapesRef.current,
                  { ordinal, type: 'rect' as const, left: 0.4, top: 0.4, width: 0.2, height: 0.1, occludeInactive: hideAll },
                ];
                emit(next);
                setSelected(next.length - 1);
                stageRef.current?.focus();
              }}
            >
              Add mask
            </button>
            <button type="button" class="btn small" onClick={() => fileRef.current?.click()}>
              Replace image
            </button>
          </div>
          {selectedShape ? (
            <div class="io-toolbar">
              <span class="io-selected-label">
                {selectedShape.ordinal > 0 ? `Mask on card ${selectedShape.ordinal}` : 'Annotation'}
              </span>
              {selectedShape.ordinal > 0 && (
                <>
                  <button
                    type="button"
                    class="btn small"
                    aria-label="Move mask to previous card"
                    disabled={selectedShape.ordinal <= 1}
                    onClick={() => setSelectedOrdinal(selectedShape.ordinal - 1)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    class="btn small"
                    aria-label="Move mask to next card"
                    onClick={() => setSelectedOrdinal(selectedShape.ordinal + 1)}
                  >
                    +
                  </button>
                </>
              )}
              <button type="button" class="btn small danger" onClick={deleteSelected}>
                Delete mask
              </button>
            </div>
          ) : (
            <p class="hint-text">
              Drag on the image to draw a mask, or use Add mask. Each mask becomes a card; tap a mask to move it,
              resize it, or put it on the same card as another mask. Arrow keys move a selected mask, Alt+arrows
              resize it.
              {cardCount > 0 && ` ${cardCount} card${cardCount === 1 ? '' : 's'} so far.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
