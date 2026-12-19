import type { Notetype } from './types';

/**
 * Image occlusion, in Anki's built-in format (Anki 23.10+). The masks
 * live in the note's Occlusion field as cloze deletions whose content
 * is a shape: `{{c1::image-occlusion:rect:left=.2325:top=.1104:width=.1371:height=.0412}}`.
 * Coordinates are fractions of the image size. Shapes sharing a cloze
 * number form one card; ordinal 0 is an always-shown annotation (text)
 * and generates no card. `:oi=1` on a shape means inactive masks stay
 * covered ("Hide All, Guess One"); without it only the active mask is
 * covered ("Hide One, Guess One"). Verified against ankitects/anki
 * (rslib/src/image_occlusion/, ts/routes/image-occlusion/).
 */

/** Anki `StockNotetype.OriginalStockKind` value for Image Occlusion. */
export const ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION = 6;

export type OcclusionShapeType = 'rect' | 'ellipse' | 'polygon' | 'text';

export interface OcclusionShape {
  /** Cloze number; shapes with the same number are one card. 0 = annotation. */
  ordinal: number;
  type: OcclusionShapeType;
  /** Fraction of image width/height (polygon: bounding-box origin). */
  left: number;
  top: number;
  /** Degrees, clockwise. Rect/ellipse/text only; absent means 0. */
  angle?: number;
  /** rect */
  width?: number;
  height?: number;
  /** ellipse: radii as fractions of image width/height */
  rx?: number;
  ry?: number;
  /** polygon: vertices as fractions of image width/height */
  points?: { x: number; y: number }[];
  /** text annotation */
  text?: string;
  scale?: number;
  fontSize?: number;
  /** Custom mask colour; absent is Anki's default mask colour. */
  fill?: string;
  /** Hide All, Guess One: inactive masks stay covered. */
  occludeInactive: boolean;
  /** Properties this app does not understand, preserved verbatim. */
  extraProps?: [string, string | null][];
}

/**
 * True for Anki's Image Occlusion note type: cloze kind, marked with
 * the stock kind when imported/created here, or carrying the stock
 * Occlusion/Image field pair (older packages and clones made before
 * Anki recorded the stock kind).
 */
export function isImageOcclusionNotetype(
  nt: Pick<Notetype, 'kind' | 'fields' | 'originalStockKind' | 'fieldTags'>,
): boolean {
  if (nt.kind !== 'cloze') return false;
  if (nt.originalStockKind === ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION) return true;
  // A different stock kind vetoes: Anki's stock Cloze also tags its
  // fields (Text 0, Back Extra 1), so tags alone do not mean IO.
  if (nt.originalStockKind) return false;
  // Tag-based recognition needs the full IO tag set; IO types have at
  // least four fields (Occlusion, Image, Header, Back Extra).
  if (nt.fieldTags && [0, 1, 2, 3].every((tag) => nt.fieldTags!.includes(tag))) return true;
  return (
    nt.fields.length >= 2 &&
    nt.fields[0].toLowerCase() === 'occlusion' &&
    nt.fields[1].toLowerCase() === 'image'
  );
}

/**
 * Which field holds the masks (tag 0) and which the image (tag 1).
 * Identity follows the Anki field tag when present, then the stock
 * field name, then the stock position — never the same index twice,
 * so a renamed or reordered type still edits the right fields.
 */
export function imageOcclusionFieldIndexes(
  nt: Pick<Notetype, 'fields' | 'fieldTags'>,
): { occlusion: number; image: number } {
  const byTag = (tag: number) => nt.fieldTags?.indexOf(tag) ?? -1;
  const byName = (name: string) => nt.fields.findIndex((f) => f.toLowerCase() === name);
  let occlusion = byTag(0);
  if (occlusion < 0) occlusion = byName('occlusion');
  if (occlusion < 0) occlusion = 0;
  let image = byTag(1);
  if (image < 0) image = byName('image');
  if (image < 0 || image === occlusion) image = occlusion === 1 ? 0 : 1;
  return { occlusion, image };
}

const SHAPE_TYPES = new Set<string>(['rect', 'ellipse', 'polygon', 'text']);

/** Split on unescaped `:`, as Anki's parser does (`\:` and `\\` escape). */
function splitOnUnescapedColon(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ':') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function unescapeValue(value: string): string {
  return value.replace(/\\([\\:])/g, '$1');
}

function escapeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/:/g, '\\:');
}

function num(value: string | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parses one shape body (the text after `image-occlusion:`), returning
 * undefined for an unknown shape type, as Anki's reviewer ignores
 * shapes it does not know.
 */
const KNOWN_PROPS: Record<string, Set<string>> = {
  rect: new Set(['left', 'top', 'angle', 'fill', 'width', 'height', 'oi']),
  ellipse: new Set(['left', 'top', 'angle', 'fill', 'rx', 'ry', 'oi']),
  polygon: new Set(['left', 'top', 'angle', 'fill', 'points', 'oi']),
  text: new Set(['left', 'top', 'angle', 'fill', 'text', 'scale', 'fs', 'oi']),
};

export function parseOcclusionShape(ordinal: number, body: string): OcclusionShape | undefined {
  const cut = body.indexOf(':');
  const type = cut === -1 ? body : body.slice(0, cut);
  if (!type) return undefined;
  const props = new Map<string, string>();
  const extraProps: [string, string | null][] = [];
  if (cut !== -1) {
    for (const part of splitOnUnescapedColon(body.slice(cut + 1))) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const name = part.slice(0, eq);
        const value = unescapeValue(part.slice(eq + 1));
        props.set(name, value);
        // Unknown shape types keep every property; known types keep
        // the ones this app does not model for that type.
        if (!KNOWN_PROPS[type]?.has(name)) extraProps.push([name, value]);
      } else if (part) {
        extraProps.push([part, null]);
      }
    }
  }
  const shape: OcclusionShape = {
    ordinal,
    type: type as OcclusionShapeType,
    left: num(props.get('left')),
    top: num(props.get('top')),
    occludeInactive: props.get('oi') === '1',
    ...(extraProps.length ? { extraProps } : {}),
  };
  // Anki stores angle as ten-thousandths of a full turn.
  const angleSteps = props.get('angle');
  if (angleSteps !== undefined && angleSteps !== '') {
    const steps = num(angleSteps) % 10000;
    if (steps) shape.angle = (steps / 10000) * 360;
  }
  if (props.get('fill')) shape.fill = props.get('fill');
  if (type === 'rect') {
    shape.width = num(props.get('width'));
    shape.height = num(props.get('height'));
  } else if (type === 'ellipse') {
    shape.rx = num(props.get('rx'));
    shape.ry = num(props.get('ry'));
  } else if (type === 'polygon') {
    shape.points = (props.get('points') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((pair) => {
        const [x, y] = pair.split(',');
        return { x: num(x), y: num(y) };
      });
  } else {
    shape.text = props.get('text') ?? '';
    if (props.get('scale')) shape.scale = num(props.get('scale'));
    if (props.get('fs')) shape.fontSize = num(props.get('fs'));
  }
  return shape;
}

/** Every mask in an Occlusion field value, in field order. */
export function parseOcclusions(field: string): OcclusionShape[] {
  const shapes: OcclusionShape[] = [];
  for (const m of field.matchAll(/\{\{c(\d+)::image-occlusion:([\s\S]*?)\}\}/g)) {
    const shape = parseOcclusionShape(Number(m[1]), m[2]);
    if (shape) shapes.push(shape);
  }
  return shapes;
}

/**
 * Anki's float formatting for shape coordinates: four fraction digits,
 * trailing zeros and a leading zero stripped (`0.2325` -> `.2325`),
 * so a note round-trips through Anki's editor unchanged.
 */
export function floatToDisplay(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '.0000';
  return value.toFixed(4).replace(/^0+|0+$/g, '');
}

/** One shape as Anki writes it, e.g. `{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4:oi=1}}<br>`. */
export function serializeOcclusion(shape: OcclusionShape): string {
  if (!SHAPE_TYPES.has(shape.type)) {
    // Unknown shape type: write its properties back as parsed, with
    // left/top/oi reflecting any move or mode change in the editor.
    const pairs = (shape.extraProps ?? []).map(([k, v]): [string, string | null] => {
      if (k === 'left') return [k, floatToDisplay(shape.left)];
      if (k === 'top') return [k, floatToDisplay(shape.top)];
      if (k === 'oi') return [k, shape.occludeInactive ? '1' : '0'];
      return [k, v];
    });
    if (!pairs.some(([k]) => k === 'left')) pairs.unshift(['left', floatToDisplay(shape.left)]);
    if (!pairs.some(([k]) => k === 'top')) pairs.splice(1, 0, ['top', floatToDisplay(shape.top)]);
    if (!pairs.some(([k]) => k === 'oi') && shape.occludeInactive) pairs.push(['oi', '1']);
    const body = pairs.map(([k, v]) => (v === null ? `:${k}` : `:${k}=${escapeValue(v)}`)).join('');
    return `{{c${shape.ordinal}::image-occlusion:${shape.type}${body}}}<br>`;
  }
  const pairs: [string, string][] = [
    ['left', floatToDisplay(shape.left)],
    ['top', floatToDisplay(shape.top)],
  ];
  if (shape.angle) {
    const steps = Math.round(((shape.angle % 360) / 360) * 10000) % 10000;
    if (steps) pairs.push(['angle', String(steps)]);
  }
  if (shape.type === 'rect') {
    pairs.push(['width', floatToDisplay(shape.width ?? 0)], ['height', floatToDisplay(shape.height ?? 0)]);
  } else if (shape.type === 'ellipse') {
    pairs.push(['rx', floatToDisplay(shape.rx ?? 0)], ['ry', floatToDisplay(shape.ry ?? 0)]);
  } else if (shape.type === 'polygon') {
    pairs.push([
      'points',
      (shape.points ?? []).map((p) => `${floatToDisplay(p.x)},${floatToDisplay(p.y)}`).join(' '),
    ]);
  } else {
    pairs.push(['text', shape.text ?? '']);
    if (shape.scale) pairs.push(['scale', floatToDisplay(shape.scale)]);
    if (shape.fontSize) pairs.push(['fs', floatToDisplay(shape.fontSize)]);
  }
  if (shape.fill) pairs.push(['fill', shape.fill]);
  for (const [k, v] of shape.extraProps ?? []) pairs.push([k, v ?? '']);
  if (shape.occludeInactive) pairs.push(['oi', '1']);
  const body = pairs.map(([k, v]) => `:${k}=${escapeValue(v)}`).join('');
  return `{{c${shape.ordinal}::image-occlusion:${shape.type}${body}}}<br>`;
}

/** The whole Occlusion field value for a set of masks. */
export function serializeOcclusions(shapes: OcclusionShape[]): string {
  return shapes.map(serializeOcclusion).join('');
}

/** The `src` of the first image in an Image field value, if any. */
export function imageFieldSrc(field: string): string | undefined {
  const m = field.match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const src = m?.[1] ?? m?.[2] ?? m?.[3];
  return src || undefined;
}

/**
 * Non-shape content in an Occlusion field (plain text, other cloze
 * deletions, markup), with the shape deletions and their `<br>`
 * separators removed. The mask editor preserves this verbatim across
 * edits instead of silently discarding it.
 */
export function occlusionFieldRemainder(field: string): string {
  // Remove each parseable shape deletion and the <br> separator Anki
  // writes after it. Everything else — internal line breaks, other
  // cloze deletions, even unparseable shape markup — survives.
  return field
    .replace(/\{\{c\d+::image-occlusion:[^:}]+(?::[\s\S]*?)?\}\}(?:<br\s*\/?>)?/g, '')
    .replace(/^(?:<br\s*\/?>|\s)+|(?:<br\s*\/?>|\s)+$/gi, '');
}
