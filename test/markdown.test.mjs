// Markdown scanner, inline renderer, GFM tables, and git-diff / Revert integration tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { scanMarkdown, mdInlineToHtml, mdTableHtml } from '../src/webview/markdown.js';
import { diffField, setDiffBase, changeList, revertChange, removedHtml } from '../src/webview/changes.js';

test('frontmatter sets bodyFrom and headings parse with levels and optional closing hashes', () => {
  const md = '---\ntitle: Notes\nauthor: Ali\n---\n# Title #\n## Sub\n###### Tiny\n';
  const sc = scanMarkdown(md);
  assert.equal(md.slice(sc.bodyFrom), '# Title #\n## Sub\n###### Tiny\n');
  const heads = sc.tokens.filter((t) => t.type === 'md-heading');
  assert.equal(heads.length, 3);
  assert.deepEqual(heads.map((h) => [h.level, md.slice(h.inner.from, h.inner.to)]), [
    [1, 'Title'],
    [2, 'Sub'],
    [6, 'Tiny'],
  ]);
});

test('inline formatting honors underscore word boundaries, code spans, and escapes', () => {
  const md = 'Plain foo_bar_baz, *em*, **bold**, ***both***, ~~old~~, `a *b* $c$`, and \\*lit\\*.';
  const sc = scanMarkdown(md);
  const styles = sc.tokens.filter((t) => t.type === 'style').map((t) => [t.kind, md.slice(t.inner.from, t.inner.to)]);
  assert.deepEqual(styles, [
    ['em', 'em'],
    ['b', 'bold'],
    ['bi', 'both'],
    ['strike', 'old'],
    ['md-code', 'a *b* $c$'],
  ]);
  const math = sc.tokens.filter((t) => t.type === 'math');
  assert.equal(math.length, 0, 'math inside code span must be ignored');
  assert.equal(sc.tokens.filter((t) => t.type === 'md-escape').length, 2);
});

test('math detects inline $...$, \\(...\\), and block $$...$$ while ignoring currency', () => {
  const md = 'Cost is $5 and $10 today.\nFormula $x^2 + y^2 = r^2$ and \\(a_i\\).\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n';
  const sc = scanMarkdown(md);
  const math = sc.tokens.filter((t) => t.type === 'math');
  assert.equal(math.length, 3);
  assert.deepEqual(math.map((m) => [m.display, m.tex.trim()]), [
    [false, 'x^2 + y^2 = r^2'],
    [false, 'a_i'],
    [true, '\\int_0^1 x\\,dx = \\frac{1}{2}'],
  ]);
});

test('fenced code blocks ignore headings, math, and formatting inside them', () => {
  const md = '```python\n# not a heading\nx = $a$\n**not bold**\n```\n# Real\n';
  const sc = scanMarkdown(md);
  const blocks = sc.tokens.filter((t) => t.type === 'md-codeblock');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].lang, 'python');
  const heads = sc.tokens.filter((t) => t.type === 'md-heading');
  assert.equal(heads.length, 1);
  assert.equal(md.slice(heads[0].inner.from, heads[0].inner.to), 'Real');
  assert.equal(sc.tokens.filter((t) => t.type === 'math').length, 0);
});

test('links, autolinks, images, lists, task checkboxes, blockquotes, and hr', () => {
  const md = [
    '> Quoted **text**',
    '- [ ] Todo item',
    '- [x] Done item',
    '1. First',
    '---',
    'See [Docs](https://example.com) and <https://a.test> and ![Plot](fig.png).',
  ].join('\n');
  const sc = scanMarkdown(md);
  assert.equal(sc.tokens.filter((t) => t.type === 'md-quote').length, 1);
  const items = sc.tokens.filter((t) => t.type === 'md-item');
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, 'task');
  assert.equal(items[0].checked, false);
  assert.equal(items[1].checked, true);
  assert.equal(items[2].kind, 'ol');
  assert.equal(items[2].marker, '1.');
  assert.equal(sc.tokens.filter((t) => t.type === 'md-hr').length, 1);
  assert.equal(sc.tokens.filter((t) => t.type === 'md-link').length, 1);
  assert.equal(sc.tokens.filter((t) => t.type === 'md-autolink').length, 1);
  assert.equal(sc.tokens.filter((t) => t.type === 'md-image').length, 1);
});

test('GFM pipe tables parse alignments and render safely without injecting raw HTML', () => {
  const md = [
    '| Name | Score | Ratio |',
    '|:-----|:-----:|------:|',
    '| **A** | $1+1$ | <script>alert(1)</script> |',
  ].join('\n');
  const sc = scanMarkdown(md);
  const tbl = sc.tokens.find((t) => t.type === 'md-table');
  assert.ok(tbl);
  assert.deepEqual(tbl.aligns, ['left', 'center', 'right']);
  const html = mdTableHtml(tbl);
  assert.ok(html.includes('<strong>A</strong>'));
  assert.ok(html.includes('katex'));
  assert.ok(html.includes('text-align:center') && html.includes('text-align:right'));
  assert.ok(!html.includes('<script>'), 'raw HTML must be escaped');
  assert.ok(html.includes('&lt;script&gt;'));
});

test('mdInlineToHtml renders removed Markdown snippets, and git diff / Revert work on Markdown', () => {
  const ctx = { lang: 'md', mdInlineToHtml };
  assert.equal(removedHtml('was **important**', ctx), 'was <strong>important</strong>');
  let st = EditorState.create({ doc: '# Title\n\nUpdated text.\n', extensions: [diffField] })
    .update({ effects: setDiffBase.of('# Title\n\nOriginal text.\n') }).state;
  const cs = changeList(st);
  assert.deepEqual(cs.map((c) => [c.del, c.ins]), [['Original', 'Updated']]);
  st = st.update({ selection: { anchor: cs[0].from + 1 } }).state;
  const view = { get state() { return st; }, dispatch(tr) { st = st.update(tr).state; }, focus() {} };
  assert.equal(revertChange(view), true);
  assert.equal(st.doc.toString(), '# Title\n\nOriginal text.\n');
});
