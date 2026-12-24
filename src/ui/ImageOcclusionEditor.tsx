import { Fragment } from 'preact';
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

/** Bounding box of a shape as image fractions, for overlay placement.
 * A text annotation's box is auto-sized by its text, so callers pass
 * the measured box when they have it; the estimate (roughly 14px
 * text on a mid-width stage) is only a fallback before measurement.
 * Without a width the rotate handle centred on the annotation's
 * left edge, detached from the text (#218). */
function bounds(
  shape: OcclusionShape,
  measured?: { width: number; height: number },
): { left: number; top: number; width: number; height: number } {
  if (shape.type === 'text') {
    return {
      left: shape.left,
      top: shape.top,
      width: measured?.width ?? Math.min(0.9, 0.03 + (shape.text?.length ?? 4) * 0.012),
      height: measured?.height ?? 0.06,
    };
  }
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
  // A text annotation clamps by its anchor point, not its estimated
  // box, so one near the right edge does not jump when nudged.
  const b = shape.type === 'text' ? { ...bounds(shape), width: 0, height: 0 } : bounds(shape);
  const clampedDx = Math.min(Math.max(dx, -b.left), 1 - b.left - b.width);
  const clampedDy = Math.min(Math.max(dy, -b.top), 1 - b.top - b.height);
  // Polygons move by left/top alone; their points stay where drawn
  // and rendering applies the offset, as in Anki.
  return { ...shape, left: shape.left + clampedDx, top: shape.top + clampedDy };
}

type Drag =
  | { kind: 'draw'; pointerId: number; shapeType: 'rect' | 'ellipse'; startX: number; startY: number }
  | { kind: 'move'; pointerId: number; index: number; lastX: number; lastY: number }
  | { kind: 'resize'; pointerId: number; index: number }
  | { kind: 'rotate'; pointerId: number; index: number; grabOffset: number };

type Tool = 'rect' | 'ellipse' | 'polygon' | 'text';

/** Rotation applies to rect/ellipse/text, as in Anki; a polygon's
 * angle is not applied by the card renderer, and unknown imported
 * shape types do not persist a new angle, so neither is offered. */
const rotatable = (shape: OcclusionShape) =>
  shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'text';

function withAngle(shape: OcclusionShape, degrees: number): OcclusionShape {
  const normalized = ((Math.round(degrees) % 360) + 360) % 360;
  return { ...shape, angle: normalized || undefined };
}

/**
 * Mask editor for Image Occlusion notes: pick an image (stored as
 * local media, like imported media), draw rectangle, ellipse, and
 * polygon masks, add text annotations (ordinal 0, always shown),
 * drag a mask to move it, drag its corner to resize, rotate
 * rectangular/elliptical/text shapes, and assign masks to cards
 * (masks sharing a card number hide and reveal together). Pointer
 * events cover mouse and touch alike.
 */
export function ImageOcclusionEditor(props: {
  occlusion: string;
  image: string;
  onChange: (occlusion: string, image: string) => void;
  /** Card number of the selected mask, so the note editor's preview
   * can show that card. Selecting an annotation (no card) or
   * clearing the selection does not report, leaving the preview on
   * the last selected mask's card. */
  onSelectOrdinal?: (ordinal: number) => void;
}) {
  const [shapes, setShapes] = useState<OcclusionShape[]>(() => parseOcclusions(props.occlusion));
  const [hideAll, setHideAll] = useState(() => {
    const parsed = parseOcclusions(props.occlusion);
    return parsed.length ? parsed.some((s) => s.occludeInactive) : true;
  });
  const [selected, setSelected] = useState<number | null>(null);
  // Measured size (image fractions) of a rendered text annotation,
  // whose box is auto-sized; used to centre its rotate handle.
  const [textBox, setTextBox] = useState<{ index: number; width: number; height: number } | null>(null);
  const onSelectOrdinalRef = useRef(props.onSelectOrdinal);
  onSelectOrdinalRef.current = props.onSelectOrdinal;
  const [draft, setDraft] = useState<OcclusionShape | null>(null);
  const [tool, setToolState] = useState<Tool>('rect');
  const [polygonPoints, setPolygonPointsState] = useState<{ x: number; y: number }[]>([]);
  // Taps can land before a re-render; the ref keeps the in-progress
  // polygon current for the tap handler.
  const polygonPointsRef = useRef<{ x: number; y: number }[]>([]);
  const setPolygonPoints = (points: { x: number; y: number }[]) => {
    polygonPointsRef.current = points;
    setPolygonPointsState(points);
  };
  const [polygonHover, setPolygonHover] = useState<{ x: number; y: number } | null>(null);
  const [pendingText, setPendingText] = useState<{ x: number; y: number } | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const annotationTextBeforeEditRef = useRef('');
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

  // Report the selected mask's card number (also when +/- moves it
  // to another card) so the preview follows the selection (#218).
  useEffect(() => {
    const shape = selected !== null ? shapes[selected] : undefined;
    if (shape && shape.ordinal > 0) onSelectOrdinalRef.current?.(shape.ordinal);
  }, [selected, shapes]);

  useEffect(() => {
    if (props.occlusion !== emittedRef.current) {
      emittedRef.current = props.occlusion;
      remainderRef.current = occlusionFieldRemainder(props.occlusion);
      const parsed = parseOcclusions(props.occlusion);
      setShapes(parsed);
      setHideAll(parsed.length ? parsed.some((s) => s.occludeInactive) : true);
      setSelected(null);
      setPolygonPoints([]);
      setPendingText(null);
      setTextDraft('');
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

  const setTool = (next: Tool) => {
    if (next === tool) return;
    setToolState(next);
    setSelected(null);
    setPolygonPoints([]);
    setPolygonHover(null);
    setPendingText(null);
    setTextDraft('');
  };

  const polygonBigEnough = (points: { x: number; y: number }[]) => {
    if (points.length < 3) return false;
    const width = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
    const height = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y));
    // Shoelace area, so collinear points do not make a zero-area card.
    let twiceArea = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      twiceArea += p.x * q.y - q.x * p.y;
    });
    return width >= 0.01 && height >= 0.01 && Math.abs(twiceArea) / 2 >= 0.000025;
  };

  const finishPolygon = (points: { x: number; y: number }[]) => {
    if (!polygonBigEnough(points)) return;
    const ordinal = Math.max(0, ...shapesRef.current.map((s) => s.ordinal)) + 1;
    const next = [
      ...shapesRef.current,
      {
        ordinal,
        type: 'polygon' as const,
        left: Math.min(...points.map((p) => p.x)),
        top: Math.min(...points.map((p) => p.y)),
        points,
        occludeInactive: hideAllRef.current,
      },
    ];
    emit(next);
    setSelected(next.length - 1);
    setPolygonPoints([]);
    setPolygonHover(null);
    stageRef.current?.focus();
  };

  // Cloze delimiters cannot appear in annotation text: the field
  // format ends the shape at the first }}, silently dropping the
  // rest, so they are spaced out as the user types.
  const sanitizeAnnotationText = (text: string) =>
    text.replace(/\}(?=\})/g, '} ').replace(/\{(?=\{)/g, '{ ');

  const addTextAnnotation = () => {
    const text = sanitizeAnnotationText(textDraft).trim();
    if (!pendingText || !text) return;
    const next = [
      ...shapesRef.current,
      {
        ordinal: 0,
        type: 'text' as const,
        left: Math.min(pendingText.x, 0.95),
        top: Math.min(pendingText.y, 0.95),
        text,
        // Anki stores fs normalized by image height; 4% matches the
        // card renderer's default size.
        fontSize: 0.04,
        occludeInactive: hideAllRef.current,
      },
    ];
    emit(next);
    setSelected(next.length - 1);
    setPendingText(null);
    setTextDraft('');
    stageRef.current?.focus();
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

  /** Tap handling for the polygon and text tools, on empty stage or
   * over an existing mask alike. */
  const onToolTap = (point: { x: number; y: number }) => {
    if (tool === 'text') {
      setPendingText(point);
      setSelected(null);
      return;
    }
    if (tool !== 'polygon') return;
    const rect = stageRef.current!.getBoundingClientRect();
    const pxDistance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot((a.x - b.x) * rect.width, (a.y - b.y) * rect.height);
    // Tapping near the first point closes the polygon.
    const points = polygonPointsRef.current;
    if (points.length >= 3 && pxDistance(point, points[0]) < 24) {
      finishPolygon(points);
      return;
    }
    const last = points[points.length - 1];
    if (last && pxDistance(point, last) < 4) return;
    setPolygonPoints([...points, point]);
    setSelected(null);
  };

  const onStagePointerDown = (e: PointerEvent) => {
    if (!imageUrl || e.button > 0 || dragRef.current) return;
    const target = e.target as HTMLElement;
    if (target.closest('.io-mask, .io-handle, .io-rotate-handle')) return;
    const point = stagePoint(e);
    if (tool === 'polygon' || tool === 'text') {
      stageRef.current?.focus();
      onToolTap(point);
      return;
    }
    dragRef.current = { kind: 'draw', pointerId: e.pointerId, shapeType: tool, startX: point.x, startY: point.y };
    stageRef.current!.setPointerCapture(e.pointerId);
    setSelected(null);
  };

  const onMaskPointerDown = (index: number) => (e: PointerEvent) => {
    if (e.button > 0 || dragRef.current) return;
    e.stopPropagation();
    stageRef.current?.focus();
    const point = stagePoint(e);
    if (tool === 'polygon' || tool === 'text') {
      onToolTap(point);
      return;
    }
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

  /** Pointer angle around a shape's left/top corner, in stage pixels:
   * Anki rotates shapes about that corner, and the card renderer and
   * this editor's CSS transform-origin follow it. */
  const pointerAngle = (shape: OcclusionShape, point: { x: number; y: number }) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return (Math.atan2((point.y - shape.top) * rect.height, (point.x - shape.left) * rect.width) * 180) / Math.PI;
  };

  const onRotateHandlePointerDown = (index: number) => (e: PointerEvent) => {
    if (e.button > 0 || dragRef.current) return;
    e.stopPropagation();
    stageRef.current?.focus();
    const shape = shapesRef.current[index];
    dragRef.current = {
      kind: 'rotate',
      pointerId: e.pointerId,
      index,
      grabOffset: pointerAngle(shape, stagePoint(e)) - (shape.angle ?? 0),
    };
    stageRef.current!.setPointerCapture(e.pointerId);
    setSelected(index);
  };

  const onStagePointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) {
      if (tool === 'polygon' && polygonPoints.length) setPolygonHover(stagePoint(e));
      return;
    }
    if (drag.pointerId !== e.pointerId) return;
    const point = stagePoint(e);
    if (drag.kind === 'draw') {
      const left = Math.min(drag.startX, point.x);
      const top = Math.min(drag.startY, point.y);
      const width = Math.abs(point.x - drag.startX);
      const height = Math.abs(point.y - drag.startY);
      setDraft(
        drag.shapeType === 'ellipse'
          ? { ordinal: 0, type: 'ellipse', left, top, rx: width / 2, ry: height / 2, occludeInactive: hideAllRef.current }
          : { ordinal: 0, type: 'rect', left, top, width, height, occludeInactive: hideAllRef.current },
      );
    } else if (drag.kind === 'move') {
      const dx = point.x - drag.lastX;
      const dy = point.y - drag.lastY;
      drag.lastX = point.x;
      drag.lastY = point.y;
      if (dx || dy) {
        const next = shapesRef.current.map((s, i) => (i === drag.index ? moveShape(s, dx, dy) : s));
        emit(next);
      }
    } else if (drag.kind === 'rotate') {
      const shape = shapesRef.current[drag.index];
      const angle = pointerAngle(shape, point) - drag.grabOffset;
      emit(shapesRef.current.map((s, i) => (i === drag.index ? withAngle(s, angle) : s)));
    } else {
      // Resize in the shape's own frame, so a rotated mask grows
      // along its rotated axes rather than the stage's.
      const rect = stageRef.current!.getBoundingClientRect();
      const next = shapesRef.current.map((s, i) => {
        if (i !== drag.index) return s;
        const dxPx = (point.x - s.left) * rect.width;
        const dyPx = (point.y - s.top) * rect.height;
        const rad = -((s.angle ?? 0) * Math.PI) / 180;
        const width = (dxPx * Math.cos(rad) - dyPx * Math.sin(rad)) / rect.width;
        const height = (dxPx * Math.sin(rad) + dyPx * Math.cos(rad)) / rect.height;
        if (s.type === 'ellipse') {
          return { ...s, rx: Math.max(0.005, width / 2), ry: Math.max(0.005, height / 2) };
        }
        return { ...s, width: Math.max(0.01, width), height: Math.max(0.01, height) };
      });
      emit(next);
    }
  };

  const onStagePointerUp = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === 'draw' && draft) {
      const b = bounds(draft);
      if (b.width >= 0.01 && b.height >= 0.01) {
        const ordinal = Math.max(0, ...shapesRef.current.map((s) => s.ordinal)) + 1;
        const next = [...shapesRef.current, { ...draft, ordinal }];
        emit(next);
        setSelected(next.length - 1);
      }
    }
    setDraft(null);
  };

  const onStageKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (polygonPoints.length || pendingText)) {
      e.preventDefault();
      setPolygonPoints([]);
      setPolygonHover(null);
      setPendingText(null);
      return;
    }
    if (e.key === 'Enter' && polygonBigEnough(polygonPoints)) {
      e.preventDefault();
      finishPolygon(polygonPoints);
      return;
    }
    if (selected === null) return;
    if ((e.key === '[' || e.key === ']') && rotatable(shapesRef.current[selected])) {
      e.preventDefault();
      const delta = (e.key === ']' ? 1 : -1) * (e.shiftKey ? 15 : 5);
      emit(
        shapesRef.current.map((s, i) => (i === selected ? withAngle(s, (s.angle ?? 0) + delta) : s)),
      );
      return;
    }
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
            aria-label="Image with masks. Drag on the image to draw a mask, or tap points for a polygon or text annotation."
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
              const b = bounds(shape, textBox?.index === i ? textBox : undefined);
              const width = b.width || 0.05;
              const height = b.height || 0.05;
              const style =
                `left:${b.left * 100}%;top:${b.top * 100}%;width:${width * 100}%;height:${height * 100}%` +
                (shape.angle ? `;transform:rotate(${shape.angle}deg);transform-origin:0 0` : '');
              const label = shape.ordinal > 0 ? `Mask, card ${shape.ordinal}` : 'Annotation';
              if (shape.type === 'polygon') {
                return (
                  <Fragment key={i}>
                  <svg class="io-polygon" viewBox="0 0 100 100" preserveAspectRatio="none">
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
                  {shape.ordinal > 0 && (
                    <span
                      class="io-badge io-polygon-badge"
                      aria-hidden="true"
                      style={`left:calc(${b.left * 100}% + 2px);top:calc(${b.top * 100}% + 2px)`}
                    >
                      {shape.ordinal}
                    </span>
                  )}
                  </Fragment>
                );
              }
              return (
                <div
                  key={i}
                  ref={
                    shape.type === 'text'
                      ? (el: HTMLDivElement | null) => {
                          const stage = stageRef.current;
                          // Only the selected annotation needs its box (for the
                          // rotate handle); measuring every annotation would
                          // ping-pong the state between them.
                          if (!el || i !== selected || !stage || !el.offsetWidth || !stage.clientWidth) return;
                          const width = el.offsetWidth / stage.clientWidth;
                          const height = el.offsetHeight / stage.clientHeight;
                          setTextBox((prev) =>
                            prev?.index === i && Math.abs(prev.width - width) < 0.002 && Math.abs(prev.height - height) < 0.002
                              ? prev
                              : { index: i, width, height },
                          );
                        }
                      : undefined
                  }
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
                    <span class="io-mask-text">{shape.text || 'Text'}</span>
                  ) : (
                    <span class="io-badge">{shape.ordinal}</span>
                  )}
                  {i === selected && (shape.type === 'rect' || shape.type === 'ellipse') && (
                    <span class="io-handle" aria-hidden="true" onPointerDown={onHandlePointerDown(i)} />
                  )}
                </div>
              );
            })}
            {selectedShape && selected !== null && rotatable(selectedShape) &&
              (() => {
                const b = bounds(selectedShape, textBox?.index === selected ? textBox : undefined);
                return (
                  <span
                    class="io-rotate-handle"
                    aria-hidden="true"
                    style={`left:clamp(24px, ${(b.left + b.width / 2) * 100}%, calc(100% - 24px));top:clamp(24px, calc(${b.top * 100}% - 30px), calc(100% - 24px))`}
                    onPointerDown={onRotateHandlePointerDown(selected)}
                  />
                );
              })()}
            {draft &&
              (() => {
                const b = bounds(draft);
                return (
                  <div
                    class={`io-mask draft${draft.type === 'ellipse' ? ' ellipse' : ''}`}
                    style={`left:${b.left * 100}%;top:${b.top * 100}%;width:${b.width * 100}%;height:${b.height * 100}%`}
                  />
                );
              })()}
            {polygonPoints.length > 0 && (
              <svg class="io-polygon" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <polygon
                  class="io-draft-shape"
                  points={[...polygonPoints, ...(polygonHover ? [polygonHover] : [])]
                    .map((p) => `${(p.x * 100).toFixed(4)},${(p.y * 100).toFixed(4)}`)
                    .join(' ')}
                />
                {polygonPoints.map((p, i) => (
                  <circle key={i} class="io-draft-point" cx={p.x * 100} cy={p.y * 100} r={i === 0 ? 1.6 : 1.1} />
                ))}
              </svg>
            )}
            {pendingText && (
              <div
                class="io-mask text draft"
                style={`left:${pendingText.x * 100}%;top:${pendingText.y * 100}%`}
                aria-hidden="true"
              >
                <span class="io-mask-text">{textDraft.trim() || 'Text'}</span>
              </div>
            )}
          </div>
          <div class="io-toolbar">
            <div class="io-mode" role="group" aria-label="Drawing tool">
              {(
                [
                  ['rect', 'Rectangle'],
                  ['ellipse', 'Ellipse'],
                  ['polygon', 'Polygon'],
                  ['text', 'Text'],
                ] as [Tool, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  class={tool === value ? 'active' : ''}
                  aria-pressed={tool === value}
                  onClick={() => setTool(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {tool === 'polygon' && polygonPoints.length > 0 && (
            <div class="io-toolbar">
              <span class="io-selected-label">
                Polygon: {polygonPoints.length} point{polygonPoints.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                class="btn small primary"
                disabled={!polygonBigEnough(polygonPoints)}
                onClick={() => finishPolygon(polygonPoints)}
              >
                Finish polygon
              </button>
              <button
                type="button"
                class="btn small"
                onClick={() => {
                  setPolygonPoints([]);
                  setPolygonHover(null);
                  stageRef.current?.focus();
                }}
              >
                Cancel polygon
              </button>
            </div>
          )}
          {pendingText && (
            <div class="io-toolbar">
              <input
                type="text"
                class="io-text-input"
                aria-label="Annotation text"
                placeholder="Annotation text"
                value={textDraft}
                autoFocus
                onInput={(e) => setTextDraft(sanitizeAnnotationText((e.target as HTMLInputElement).value))}
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTextAnnotation();
                  } else if (e.key === 'Escape') {
                    setPendingText(null);
                    setTextDraft('');
                    stageRef.current?.focus();
                  }
                }}
              />
              <button type="button" class="btn small primary" disabled={!textDraft.trim()} onClick={addTextAnnotation}>
                Add text
              </button>
              <button
                type="button"
                class="btn small"
                onClick={() => {
                  setPendingText(null);
                  setTextDraft('');
                  stageRef.current?.focus();
                }}
              >
                Cancel
              </button>
            </div>
          )}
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
                const shape: OcclusionShape =
                  tool === 'ellipse'
                    ? { ordinal, type: 'ellipse', left: 0.4, top: 0.4, rx: 0.1, ry: 0.05, occludeInactive: hideAll }
                    : tool === 'polygon'
                      ? {
                          ordinal,
                          type: 'polygon',
                          left: 0.4,
                          top: 0.4,
                          points: [
                            { x: 0.4, y: 0.4 },
                            { x: 0.6, y: 0.4 },
                            { x: 0.5, y: 0.55 },
                          ],
                          occludeInactive: hideAll,
                        }
                      : tool === 'text'
                        ? { ordinal: 0, type: 'text', left: 0.4, top: 0.4, text: 'Text', fontSize: 0.04, occludeInactive: hideAll }
                        : { ordinal, type: 'rect', left: 0.4, top: 0.4, width: 0.2, height: 0.1, occludeInactive: hideAll };
                const next = [...shapesRef.current, shape];
                emit(next);
                setSelected(next.length - 1);
                stageRef.current?.focus();
              }}
            >
              {tool === 'text' ? 'Add annotation' : 'Add mask'}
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
              {rotatable(selectedShape) && (
                <>
                  <button
                    type="button"
                    class="btn small"
                    aria-label="Rotate left 15 degrees"
                    onClick={() =>
                      emit(
                        shapesRef.current.map((s, i) =>
                          i === selected ? withAngle(s, (s.angle ?? 0) - 15) : s,
                        ),
                      )
                    }
                  >
                    Rotate −
                  </button>
                  <button
                    type="button"
                    class="btn small"
                    aria-label="Rotate right 15 degrees"
                    onClick={() =>
                      emit(
                        shapesRef.current.map((s, i) =>
                          i === selected ? withAngle(s, (s.angle ?? 0) + 15) : s,
                        ),
                      )
                    }
                  >
                    Rotate +
                  </button>
                </>
              )}
              {selectedShape.type === 'text' && (
                <input
                  type="text"
                  class="io-text-input"
                  aria-label="Annotation text"
                  value={selectedShape.text ?? ''}
                  onFocus={(e) => {
                    annotationTextBeforeEditRef.current = (e.target as HTMLInputElement).value;
                  }}
                  onBlur={() => {
                    if (!(selectedShape.text ?? '').trim() && annotationTextBeforeEditRef.current.trim()) {
                      emit(
                        shapesRef.current.map((s, i) =>
                          i === selected ? { ...s, text: annotationTextBeforeEditRef.current } : s,
                        ),
                      );
                    }
                  }}
                  onInput={(e) =>
                    emit(
                      shapesRef.current.map((s, i) =>
                        i === selected ? { ...s, text: sanitizeAnnotationText((e.target as HTMLInputElement).value) } : s,
                      ),
                    )
                  }
                />
              )}
              <button type="button" class="btn small danger" onClick={deleteSelected}>
                {selectedShape.ordinal > 0 ? 'Delete mask' : 'Delete annotation'}
              </button>
            </div>
          ) : (
            <p class="hint-text">
              {tool === 'polygon'
                ? 'Tap points on the image to outline a mask, then tap the first point or Finish polygon. Each mask becomes a card.'
                : tool === 'text'
                  ? 'Tap the image to place a text annotation. Annotations always show and make no card.'
                  : `Drag on the image to draw a${tool === 'ellipse' ? 'n ellipse' : ' rectangular'} mask, or use Add mask. Each mask becomes a card; tap a mask to move it, resize it, rotate it, or put it on the same card as another mask. Arrow keys move a selected mask, Alt+arrows resize it, [ and ] rotate it.`}
              {cardCount > 0 && ` ${cardCount} card${cardCount === 1 ? '' : 's'} so far.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
