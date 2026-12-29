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

// Image Occlusion note type, written for this app. The templates,
// styling, and script below are original; what they share with Anki
// is the functional contract a note must satisfy to move between the
// two apps, and only that contract is retained:
//
// - the field names and order, the stock-kind marker, and the field
//   tags (see the note type definition below), which Anki's mask
//   editor uses to recognise the type;
// - the `{{cN::image-occlusion:...}}` shape syntax stored in the
//   Occlusion field, rendered through `{{cloze:Occlusion}}` so the
//   reviewer receives one shape element per mask;
// - the element ids `image-occlusion-container`,
//   `image-occlusion-canvas`, and `toggle`, and the CSS variable
//   names declared on the canvas, which the reviewer looks up by
//   name when it sizes the stage and paints the masks;
// - the `anki.imageOcclusion.setup()` call: that is the entry point
//   Anki's reviewer exposes to card templates for drawing masks, so
//   a template that wants masks drawn in Anki has to call it by that
//   name. It is an interface name, retained for interoperability.
//
// Everything else (markup structure, class names, wording, colours,
// layout rules, script structure) is this app's own. This app strips
// card scripts and draws the masks itself (CardView), so the script
// only ever runs in Anki's reviewer; the ids and variables above are
// also what CardView keys off, which is why imported Anki notes and
// notes created here study the same way in both apps.
const IMAGE_OCCLUSION_CSS = `${DEFAULT_CSS}
.io-header { margin-bottom: .5em; font-weight: 600; }
.io-stage { margin-inline: auto; }
#image-occlusion-container { position: relative; margin-inline: auto; }
#image-occlusion-container > img,
#image-occlusion-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
#image-occlusion-canvas {
  --inactive-shape-color: #f9d976;
  --active-shape-color: #ef7d7d;
  --inactive-shape-border: 1px #3a3a3a;
  --active-shape-border: 1px #3a3a3a;
  --highlight-shape-color: rgba(192, 57, 43, 0);
  --highlight-shape-border: 2px #c0392b;
}
.io-error { color: #b3261e; font-size: .85em; }
.io-error:empty { display: none; }
.io-controls { margin-top: .6em; }
.io-controls button { padding: .45em 1.1em; font: inherit; font-size: .85em; border-radius: 999px; cursor: pointer; }
.io-extra { margin-top: .6em; }`;

const IMAGE_OCCLUSION_QFMT = `{{#Header}}<header class="io-header">{{Header}}</header>{{/Header}}
<section class="io-stage">
  <div hidden>{{cloze:Occlusion}}</div>
  <p class="io-error" id="io-error" role="alert"></p>
  <div id="image-occlusion-container">
    {{Image}}
    <canvas id="image-occlusion-canvas" aria-hidden="true"></canvas>
  </div>
</section>
<script>
(function () {
  function report(problem) {
    var slot = document.getElementById('io-error');
    if (slot) slot.textContent = 'The masks for this image could not be drawn. ' + problem;
  }
  try {
    if (!window.anki || !anki.imageOcclusion || typeof anki.imageOcclusion.setup !== 'function') {
      report('This reviewer does not provide image-occlusion support; try a current Anki release.');
      return;
    }
    anki.imageOcclusion.setup();
  } catch (problem) {
    report('Details: ' + problem);
  }
})();
</script>`;

const IMAGE_OCCLUSION_AFMT = `${IMAGE_OCCLUSION_QFMT}
<div class="io-controls"><button id="toggle" type="button">Show/hide masks</button></div>
{{#Back Extra}}<aside class="io-extra">{{Back Extra}}</aside>{{/Back Extra}}`;

/**
 * Fingerprint (FNV-1a over qfmt, afmt, and css) of the built-in
 * Image Occlusion template this app shipped before the template was
 * rewritten above. Collections created by earlier releases still
 * hold that earlier template in their stored note type; on load, a
 * stored built-in whose template still matches this fingerprint
 * exactly (never customised) is updated to the current template, so
 * exports stop carrying the old one. A customised template does not
 * match and is left alone. Only the fingerprint is kept, not the
 * old text.
 */
export const PREVIOUS_IO_TEMPLATE_FINGERPRINT = 0x9e133c66;

/** FNV-1a fingerprint of a note type's template text and styling. */
export function templateFingerprint(qfmt: string, afmt: string, css: string): number {
  const text = `${qfmt}\0${afmt}\0${css}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** True when a stored note type still carries the previous built-in IO template, untouched. */
export function hasPreviousBuiltinIoTemplate(
  nt: Notetype,
  fingerprint: number = PREVIOUS_IO_TEMPLATE_FINGERPRINT,
): boolean {
  if (nt.id !== NT_IMAGE_OCCLUSION || !isBuiltinNotetype(nt) || nt.templates.length !== 1) return false;
  return templateFingerprint(nt.templates[0].qfmt, nt.templates[0].afmt, nt.css) === fingerprint;
}

/** The current built-in IO template and styling, for updating a stored note type in place. */
export function currentBuiltinIoTemplate(
  templateName = 'Image Occlusion',
): { templates: Notetype['templates']; css: string } {
  return {
    templates: [{ name: templateName, qfmt: IMAGE_OCCLUSION_QFMT, afmt: IMAGE_OCCLUSION_AFMT }],
    css: IMAGE_OCCLUSION_CSS,
  };
}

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
