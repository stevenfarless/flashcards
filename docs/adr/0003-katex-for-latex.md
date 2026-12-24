# 0003: KaTeX, lazy-loaded, renders LaTeX math

Date: 2026-12-24
Status: accepted

## Context

Anki renders TeX in fields with bundled MathJax: `\(` `\)` inline,
`\[` `\]` display, mhchem included for `\ce`, dollar delimiters
literal. The legacy `[latex]`/`[$]`/`[$$]` forms instead run a local
TeX install on desktop Anki and generate images; no browser app can
do that. This app had no math rendering at all (#41). Constraints:
fully offline PWA, strict CSP with no eval, card HTML sanitized by
DOMPurify and isolated in a shadow root, GPLv3 licensing, and a
bundle non-math users should not pay for.

MathJax 4 (Apache-2.0) is the parity-maximal engine but is several
times KaTeX's size and loads component files dynamically, which
fights the service-worker precache. KaTeX (MIT) is one synchronous
renderer (~259 KB minified, ~78 KB gzip) plus CSS and woff2 fonts,
renders HTML+MathML with no eval, and covers most MathJax TeX; its
mhchem contrib covers `\ce`.

## Decision

Use KaTeX 0.19.1, dynamically imported (with mhchem and its CSS as
an inline string) only when a rendered card contains a math
delimiter. The chunk and the woff2 fonts are service-worker
precached, so math works offline; woff/ttf fallbacks are emitted
but not precached. `@font-face` rules are registered once on the
document (they do not register from a shadow root); the rest of
KaTeX's CSS goes into the card shadow root.

Math is found in the text nodes of the already-DOMPurify-sanitized
card DOM (`pre`/`code` skipped, no joining across block boundaries,
`<br>` inside a span is a space), so source cannot inject markup.
KaTeX runs with `trust: false`; its generated HTML/MathML is
inserted as generated because DOMPurify would strip the MathML and
inline styles it needs. Invalid or unsupported TeX falls back to
the original delimited source as plain text. Legacy `[latex]` forms
unwrap `math`/`displaymath` environments and otherwise render as
display math, best-effort; full-LaTeX preambles fall back to source.

## Consequences

- Non-math users download none of KaTeX in the main bundle; the
  precache grows by roughly 570 KB (JS, CSS, woff2 fonts) so math
  is offline-capable from install.
- TeX that MathJax accepts but KaTeX does not (some extensions,
  `\require`, custom macros from template scripts, which stay
  forbidden) shows as source instead of typesetting. That is the
  accepted parity gap; widening it means revisiting this ADR.
- No CSP change: KaTeX needs only `style-src 'unsafe-inline'` and
  `font-src 'self'`, both already present.
