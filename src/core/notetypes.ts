import { SCHEMA_VERSION, newUuid, type Notetype } from './types';
import { ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION } from './imageOcclusion';

/** Stable cross-device uid for a built-in notetype (fixed ids 1-6 are shared across devices). */
const builtinUid = (id: number) => `builtin-notetype-${id}`;

/**
 * True for the seeded built-in note types (Basic, Cloze, and friends).
 * They are defaults the app re-seeds on load when missing, so they
 * cannot be deleted; see Collection.deleteNotetype.
 */
export function isBuiltinNotetype(nt: Pick<Notetype, 'id' | 'uid'>): boolean {
  return nt.uid === builtinUid(nt.id);
}

export const DEFAULT_CSS = `.card {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 20px;
  text-align: center;
  color: black;
  background-color: white;
}`;

const CLOZE_CSS = `${DEFAULT_CSS}
.cloze { font-weight: bold; color: blue; }
.nightMode .cloze { color: lightblue; }`;

const EXTRA_CSS = `.card {
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 19px;
  line-height: 1.5;
  text-align: left;
  color: black;
  background-color: white;
}
.front { font-weight: 600; }
.extra { margin-top: 1em; padding: .6em .8em; border-left: 3px solid #8888; opacity: .85; font-size: .9em; }
.cloze { font-weight: bold; color: blue; }
.nightMode .cloze { color: lightblue; }`;

// Fixed ids so built-in notetypes are shared across imports.
export const NT_BASIC = 1;
export const NT_REVERSED = 2;
export const NT_CLOZE = 3;
export const NT_BASIC_EXTRA = 4;
export const NT_CLOZE_TEXT = 5;
export const NT_IMAGE_OCCLUSION = 6;

// Anki's stock Image Occlusion templates and styling (rslib
// image_occlusion/notetype.rs + notetype.css), so notes created here
// open in Anki's mask editor and imported notes study the same. The
// script is Anki's reviewer hook; this app strips card scripts and
// draws the masks itself (CardView), so it never runs here.
const IMAGE_OCCLUSION_CSS = `#image-occlusion-canvas {
  --inactive-shape-color: #ffeba2;
  --active-shape-color: #ff8e8e;
  --inactive-shape-border: 1px #212121;
  --active-shape-border: 1px #212121;
  --highlight-shape-color: #ff8e8e00;
  --highlight-shape-border: 1px #ff8e8e;
}
${DEFAULT_CSS}`;

const IMAGE_OCCLUSION_QFMT = `{{#Header}}<div>{{Header}}</div>{{/Header}}
<div style="display: none">{{cloze:Occlusion}}</div>
<div id="err"></div>
<div id="image-occlusion-container">
    {{Image}}
    <canvas id="image-occlusion-canvas"></canvas>
</div>
<script>
try {
    anki.imageOcclusion.setup();
} catch (exc) {
    document.getElementById("err").innerHTML = \`Error loading image occlusion. Is your Anki version up to date?<br><br>\${exc}\`;
}
</script>
`;

const IMAGE_OCCLUSION_AFMT = `${IMAGE_OCCLUSION_QFMT}
<div><button id="toggle">Toggle Masks</button></div>
{{#Back Extra}}<div>{{Back Extra}}</div>{{/Back Extra}}
`;

export function builtinNotetypes(now: number): Notetype[] {
  return [
    {
      id: NT_BASIC,
      uid: builtinUid(NT_BASIC),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Basic',
      kind: 'standard',
      fields: ['Front', 'Back'],
      templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' }],
      css: DEFAULT_CSS,
      sortField: 0,
      mod: now,
    },
    {
      id: NT_REVERSED,
      uid: builtinUid(NT_REVERSED),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Basic (and reversed card)',
      kind: 'standard',
      fields: ['Front', 'Back'],
      templates: [
        { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' },
        { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}' },
      ],
      css: DEFAULT_CSS,
      sortField: 0,
      mod: now,
    },
    {
      id: NT_CLOZE,
      uid: builtinUid(NT_CLOZE),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Cloze',
      kind: 'cloze',
      fields: ['Text', 'Back Extra'],
      templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Back Extra}}' }],
      css: CLOZE_CSS,
      sortField: 0,
      mod: now,
    },
    {
      id: NT_BASIC_EXTRA,
      uid: builtinUid(NT_BASIC_EXTRA),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Basic (with extra)',
      kind: 'standard',
      fields: ['Front', 'Back', 'Extra'],
      templates: [
        {
          name: 'Card 1',
          qfmt: '<div class="front">{{Front}}</div>',
          afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}\n{{#Extra}}<div class="extra">{{Extra}}</div>{{/Extra}}',
        },
      ],
      css: EXTRA_CSS,
      sortField: 0,
      mod: now,
    },
    {
      id: NT_CLOZE_TEXT,
      uid: builtinUid(NT_CLOZE_TEXT),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Cloze (with extra)',
      kind: 'cloze',
      fields: ['Text', 'Back Extra', 'Extra'],
      templates: [
        {
          name: 'Cloze',
          qfmt: '{{cloze:Text}}',
          afmt: '{{cloze:Text}}\n{{#Back Extra}}<hr id=answer>{{Back Extra}}{{/Back Extra}}\n{{#Extra}}<div class="extra">{{Extra}}</div>{{/Extra}}',
        },
      ],
      css: EXTRA_CSS,
      sortField: 0,
      mod: now,
    },
    {
      id: NT_IMAGE_OCCLUSION,
      uid: builtinUid(NT_IMAGE_OCCLUSION),
      rev: 1,
      v: SCHEMA_VERSION,
      name: 'Image Occlusion',
      kind: 'cloze',
      fields: ['Occlusion', 'Image', 'Header', 'Back Extra', 'Comments'],
      templates: [{ name: 'Image Occlusion', qfmt: IMAGE_OCCLUSION_QFMT, afmt: IMAGE_OCCLUSION_AFMT }],
      css: IMAGE_OCCLUSION_CSS,
      sortField: 0,
      originalStockKind: ORIGINAL_STOCK_KIND_IMAGE_OCCLUSION,
      fieldTags: [0, 1, 2, 3, 4],
      mod: now,
    },
  ];
}

/**
 * A blank note type created from scratch, with Anki's Basic defaults:
 * Front/Back fields and one card template showing Front, then Back.
 */
export function blankNotetype(id: number, name: string, now: number): Notetype {
  return {
    id,
    uid: newUuid(),
    rev: 1,
    v: SCHEMA_VERSION,
    name,
    kind: 'standard',
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' }],
    css: DEFAULT_CSS,
    sortField: 0,
    mod: now,
  };
}

/**
 * Default field mapping when changing notes to another note type:
 * new field i takes old field map[i], or starts blank when map[i] is
 * null. Matching is by field name first (exact match wins, then the
 * first case-insensitive match, mirroring how templates resolve field
 * names), then by position. A source field already claimed by a name
 * match is not reused by the position fallback, so reordered fields
 * do not silently duplicate content into a later field.
 */
export function defaultFieldMap(sourceFields: string[], targetFields: string[]): (number | null)[] {
  const used = new Set<number>();
  const map: (number | null)[] = targetFields.map(() => null);
  targetFields.forEach((name, i) => {
    let src = sourceFields.findIndex((f, j) => !used.has(j) && f === name);
    if (src < 0) src = sourceFields.findIndex((f, j) => !used.has(j) && f.toLowerCase() === name.toLowerCase());
    if (src >= 0) {
      map[i] = src;
      used.add(src);
    }
  });
  targetFields.forEach((_, i) => {
    if (map[i] === null && i < sourceFields.length && !used.has(i)) {
      map[i] = i;
      used.add(i);
    }
  });
  return map;
}

/**
 * Default card-template mapping when changing notes to another note
 * type: new template i keeps the scheduling of the card generated by
 * old template map[i], or starts as a new card when map[i] is null.
 * The default keeps the same ordinal where one exists.
 */
export function defaultCardMap(sourceTemplates: number, targetTemplates: number): (number | null)[] {
  return Array.from({ length: targetTemplates }, (_, i) => (i < sourceTemplates ? i : null));
}
