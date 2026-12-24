/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { findMath, hasMath, renderMath } from '../src/ui/math';
import { sanitize } from '../src/ui/CardView';

// LaTeX rendering (#41) against Anki's behavior: MathJax delimiters
// \(...\) inline and \[...\] display, mhchem \ce, dollar delimiters
// literal, legacy [latex]/[$]/[$$] rendered best-effort, pre/code
// skipped, invalid TeX shown as source, and no XSS from math source.

function card(html: string): { host: HTMLDivElement; card: HTMLDivElement; shadow: ShadowRoot } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = sanitize(html);
  shadow.appendChild(el);
  return { host, card: el, shadow };
}

describe('findMath delimiter parsing', () => {
  it('finds inline and display MathJax delimiters', () => {
    const spans = findMath('a \\(x^2\\) b \\[\\frac{1}{2}\\] c');
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ tex: 'x^2', display: false });
    expect(spans[1]).toMatchObject({ tex: '\\frac{1}{2}', display: true });
  });

  it('leaves dollar delimiters literal, as Anki does', () => {
    expect(findMath('costs $x^2$ and $$y$$ total')).toEqual([]);
    expect(hasMath('costs $5 and $6')).toBe(false);
  });

  it('unwraps the legacy [$], [$$] and [latex] forms', () => {
    expect(findMath('[$]x[/$]')[0]).toMatchObject({ tex: 'x', display: false });
    expect(findMath('[$$]x[/$$]')[0]).toMatchObject({ tex: 'x', display: true });
    expect(findMath('[latex]\\begin{math}x\\end{math}[/latex]')[0]).toMatchObject({
      tex: 'x',
      display: false,
    });
    expect(findMath('[latex]\\begin{displaymath}x\\end{displaymath}[/latex]')[0]).toMatchObject({
      tex: 'x',
      display: true,
    });
    expect(findMath('[latex]\\sum_k k[/latex]')[0]).toMatchObject({
      tex: '\\sum_k k',
      display: true,
    });
  });

  it('leaves unclosed and empty delimiters literal', () => {
    expect(findMath('an opener \\(x^2 with no close')).toEqual([]);
    expect(findMath('empty \\(\\) here')).toEqual([]);
    // A stray opener pairs with the next closer, as in MathJax.
    expect(findMath('\\( stray \\(x\\)')[0].tex).toBe(' stray \\(x');
  });
});

describe('renderMath', () => {
  it('typesets inline and display math (Anki fixture)', async () => {
    const { card: el, shadow } = card(
      'The circle \\(x^2 + y^2 = r^2\\).<br>\\[\\sum_{k=1}^{\\infty} \\frac{1}{k^2} = \\frac{\\pi^2}{6}\\]',
    );
    await renderMath(el, shadow);
    const inline = el.querySelector('.math-inline .katex');
    const display = el.querySelector('.math-display .katex-display, .math-display .katex');
    expect(inline).not.toBeNull();
    expect(display).not.toBeNull();
    // MathML is present for screen readers, and the source is gone.
    expect(el.querySelector('math')).not.toBeNull();
    expect(el.textContent).not.toContain('\\(');
    expect(el.textContent).toContain('The circle');
    // KaTeX stylesheet landed in the shadow root.
    // (?inline CSS is empty under vitest; the build check verifies the
    // real stylesheet and font URLs land in dist.)
    expect(shadow.querySelector('style[data-katex]')).not.toBeNull();
  });

  it('renders mhchem chemistry like Anki MathJax', async () => {
    const { card: el, shadow } = card('\\(\\ce{H2O}\\)');
    await renderMath(el, shadow);
    expect(el.querySelector('.math-inline .katex')).not.toBeNull();
    expect(el.querySelector('.math-error')).toBeNull();
  });

  it('renders legacy forms and math split by <br>', async () => {
    const { card: el, shadow } = card('[$]\\sqrt{x}[/$] and \\[a +<br>b\\]');
    await renderMath(el, shadow);
    expect(el.querySelectorAll('.katex')).toHaveLength(2);
    expect(el.querySelector('.math-error')).toBeNull();
  });

  it('skips pre and code content, as MathJax does', async () => {
    const { card: el, shadow } = card('<code>\\(x\\)</code><pre>\\[y\\]</pre>\\(z\\)');
    await renderMath(el, shadow);
    expect(el.querySelectorAll('.katex')).toHaveLength(1);
    expect(el.querySelector('code')?.textContent).toBe('\\(x\\)');
    expect(el.querySelector('pre')?.textContent).toBe('\\[y\\]');
  });

  it('does not join math across block boundaries', async () => {
    const { card: el, shadow } = card('<div>\\(x</div><div>y\\)</div>');
    await renderMath(el, shadow);
    expect(el.querySelector('.katex')).toBeNull();
    expect(el.textContent).toContain('\\(x');
  });

  it('falls back to the delimited source on invalid TeX', async () => {
    const { card: el, shadow } = card('before \\(\\frac{1}\\) after \\(x\\)');
    await renderMath(el, shadow);
    const error = el.querySelector('.math-error');
    expect(error?.textContent).toBe('\\(\\frac{1}\\)');
    // The valid span after it still renders; study never breaks.
    expect(el.querySelector('.math-inline .katex')).not.toBeNull();
    expect(el.textContent).toContain('before');
    expect(el.textContent).toContain('after');
  });

  it('cannot be turned into XSS by hostile TeX', async () => {
    const { card: el, shadow } = card(
      '\\(\\href{javascript:alert(1)}{x}\\) \\(\\htmlClass{evil}{y}\\) ' +
        '\\(<img src=x onerror=alert(1)>\\)',
    );
    await renderMath(el, shadow);
    expect(el.querySelector('script')).toBeNull();
    // The <img> is field HTML that DOMPurify already sanitized before
    // math ran; its event handler must be gone.
    expect(el.querySelector('img')?.getAttribute('onerror')).toBeNull();
    // trust:false renders \href as red literal text; the source may
    // appear in the inert MathML annotation, but never as an href.
    expect(el.innerHTML).not.toContain('href="javascript:');
    expect(el.innerHTML).not.toContain('onerror');
    expect(el.querySelector('a')).toBeNull();
    expect(el.querySelector('.evil')).toBeNull();
  });

  it('is a no-op on a card without math', async () => {
    const { card: el, shadow } = card('plain $5 text');
    await renderMath(el, shadow);
    expect(el.textContent).toBe('plain $5 text');
    expect(shadow.querySelector('style[data-katex]')).toBeNull();
  });
});
