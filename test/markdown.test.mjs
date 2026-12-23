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

test('GFM table cell offsets match exact source slices for headers, body cells, empty cells, escapes, and code spans', () => {
  const md = [
    '# Intro',
    '',
    '| Name | Code | Escaped | Empty |',
    '|------|------|---------|-------|',
    '| Alice | `a|b` | x \\| y | |',
    '| Bob | ``c|d`` | z\\\\|   |',
    '|| `foo\\` | a \\| b ||',
  ].join('\n');
  const sc = scanMarkdown(md);
  const tbl = sc.tokens.find((t) => t.type === 'md-table');
  assert.ok(tbl);
  assert.ok(tbl.from > 0, 'table starts after intro text');

  // Header cells
  assert.deepEqual(tbl.header, ['Name', 'Code', 'Escaped', 'Empty']);
  assert.equal(tbl.headerCells.length, 4);
  for (let i = 0; i < tbl.headerCells.length; i++) {
    const c = tbl.headerCells[i];
    assert.equal(md.slice(tbl.from + c.from, tbl.from + c.to), c.text);
    assert.equal(c.text, tbl.header[i]);
  }

  // Body cells
  assert.equal(tbl.rowCells.length, 3);
  assert.deepEqual(tbl.rows, [
    ['Alice', '`a|b`', 'x \\| y', ''],
    ['Bob', '``c|d``', 'z\\\\', ''],
    ['', '`foo\\`', 'a \\| b', ''],
  ]);
  for (let r = 0; r < tbl.rowCells.length; r++) {
    for (let i = 0; i < tbl.rowCells[r].length; i++) {
      const c = tbl.rowCells[r][i];
      assert.equal(md.slice(tbl.from + c.from, tbl.from + c.to), c.text);
      assert.equal(c.text, tbl.rows[r][i]);
    }
  }

  // Empty cells (`| |`, `|   |`, and `||`) have from === to and accept clean insertion
  const emptyChecks = [
    [0, 3, 'v1'], // `| |`
    [1, 3, 'v2'], // `|   |`
    [2, 0, 'v3'], // leading `||`
    [2, 3, 'v4'], // trailing `||`
  ];
  for (const [r, i, val] of emptyChecks) {
    const c = tbl.rowCells[r][i];
    assert.equal(c.from, c.to);
    assert.equal(md.slice(tbl.from + c.from, tbl.from + c.to), '');
    const edited = md.slice(0, tbl.from + c.from) + val + md.slice(tbl.from + c.to);
    const tbl2 = scanMarkdown(edited).tokens.find((t) => t.type === 'md-table');
    assert.equal(tbl2.rows[r][i], val);
    const c2 = tbl2.rowCells[r][i];
    assert.equal(edited.slice(tbl2.from + c2.from, tbl2.from + c2.to), val);
  }

  // Escaped `\|` renders cleanly as `|` and code spans preserve `|`
  const html = mdTableHtml(tbl);
  assert.ok(html.includes('x | y'), 'escaped pipe renders as literal pipe');
  assert.ok(html.includes('<code class="tv-md-code">a|b</code>'));
  assert.ok(html.includes('<code class="tv-md-code">c|d</code>'));

  // Every header and body cell carries data-c matching its offsets
  for (const c of tbl.headerCells) {
    assert.ok(html.includes(`data-c="${c.from}:${c.to}"`));
  }
  for (const row of tbl.rowCells) {
    for (const c of row) {
      assert.ok(html.includes(`data-c="${c.from}:${c.to}"`));
    }
  }
});

test('GFM table ragged short rows omit data-c on missing trailing cells', () => {
  const md = [
    '| A | B | C |',
    '|---|---|---|',
    '| only-one |',
    '| two | cells |',
  ].join('\n');
  const tbl = scanMarkdown(md).tokens.find((t) => t.type === 'md-table');
  assert.ok(tbl);
  assert.equal(tbl.rowCells[0].length, 1);
  assert.equal(tbl.rowCells[1].length, 2);
  assert.equal(md.slice(tbl.from + tbl.rowCells[0][0].from, tbl.from + tbl.rowCells[0][0].to), 'only-one');
  assert.equal(md.slice(tbl.from + tbl.rowCells[1][1].from, tbl.from + tbl.rowCells[1][1].to), 'cells');

  const html = mdTableHtml(tbl);
  const tbody = html.slice(html.indexOf('<tbody>'));
  const trs = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  assert.equal(trs.length, 2);
  const row0Tds = [...trs[0].matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
  assert.equal(row0Tds.length, 3);
  assert.ok(row0Tds[0].includes(`data-c="${tbl.rowCells[0][0].from}:${tbl.rowCells[0][0].to}"`));
  assert.ok(!row0Tds[1].includes('data-c='), 'missing cell 1 must omit data-c');
  assert.ok(!row0Tds[2].includes('data-c='), 'missing cell 2 must omit data-c');

  const row1Tds = [...trs[1].matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
  assert.equal(row1Tds.length, 3);
  assert.ok(row1Tds[0].includes('data-c='));
  assert.ok(row1Tds[1].includes('data-c='));
  assert.ok(!row1Tds[2].includes('data-c='), 'missing cell 2 must omit data-c');
});

test('GFM table indented and no-outer-pipe styles produce valid rowAdd, headerEnd, and rowEnds', () => {
  // 1. Indented table with outer pipes
  const indented = [
    '  | Key | Val |',
    '  |-----|-----|',
    '  | k1  | v1  |',
    '  | k2  | v2  |',
  ].join('\n');
  const t1 = scanMarkdown(indented).tokens.find((t) => t.type === 'md-table');
  assert.ok(t1);
  assert.equal(t1.rowAdd, '  |  |  |');
  assert.equal(indented.slice(t1.from + t1.headerCells[0].from, t1.from + t1.headerCells[0].to), 'Key');
  assert.equal(indented.slice(t1.from + t1.rowCells[1][1].from, t1.from + t1.rowCells[1][1].to), 'v2');

  // Insert below header -> lands below separator as new first body row
  const afterHead = indented.slice(0, t1.from + t1.headerEnd) + '\n' + t1.rowAdd + indented.slice(t1.from + t1.headerEnd);
  const t1Head = scanMarkdown(afterHead).tokens.find((t) => t.type === 'md-table');
  assert.equal(t1Head.rows.length, 3);
  assert.deepEqual(t1Head.rows, [['', ''], ['k1', 'v1'], ['k2', 'v2']]);
  assert.equal(t1Head.rowCells[0].length, 2);
  // Typing into the newly inserted row's first cell yields valid markdown
  const ins0 = t1Head.rowCells[0][0];
  const edited0 = afterHead.slice(0, t1Head.from + ins0.from) + 'new' + afterHead.slice(t1Head.from + ins0.to);
  assert.deepEqual(scanMarkdown(edited0).tokens.find((t) => t.type === 'md-table').rows[0], ['new', '']);

  // Insert below row 0 -> lands between row 0 and row 1
  const afterRow0 = indented.slice(0, t1.from + t1.rowEnds[0]) + '\n' + t1.rowAdd + indented.slice(t1.from + t1.rowEnds[0]);
  const t1Mid = scanMarkdown(afterRow0).tokens.find((t) => t.type === 'md-table');
  assert.deepEqual(t1Mid.rows, [['k1', 'v1'], ['', ''], ['k2', 'v2']]);

  // Verify HTML row attributes
  const html1 = mdTableHtml(t1);
  assert.ok(html1.includes(`<thead><tr class="tv-rule-heavy" data-end="${t1.headerEnd}" data-n="2" data-add="  |  |  |">`));
  assert.ok(html1.includes(`data-end="${t1.rowEnds[0]}" data-n="2" data-add="  |  |  |"`));
  assert.ok(html1.includes(`data-end="${t1.rowEnds[1]}" data-n="2" data-add="  |  |  |"`));

  // 2. No-outer-pipe table (and indented no-outer-pipe table)
  const bare = [
    'Name | Score | Grade',
    '--- | :---: | ---:',
    'Ada | 99 | A',
  ].join('\n');
  const t2 = scanMarkdown(bare).tokens.find((t) => t.type === 'md-table');
  assert.ok(t2);
  assert.equal(t2.rowAdd, ' | | ');
  for (const c of t2.headerCells) assert.equal(bare.slice(t2.from + c.from, t2.from + c.to), c.text);
  for (const c of t2.rowCells[0]) assert.equal(bare.slice(t2.from + c.from, t2.from + c.to), c.text);

  const bareAdded = bare.slice(0, t2.from + t2.rowEnds[0]) + '\n' + t2.rowAdd + bare.slice(t2.from + t2.rowEnds[0]);
  const t2After = scanMarkdown(bareAdded).tokens.find((t) => t.type === 'md-table');
  assert.equal(t2After.rows.length, 2);
  assert.deepEqual(t2After.rows[1], ['', '', '']);
  assert.equal(t2After.rowCells[1].length, 3);
  const c2 = t2After.rowCells[1][0];
  const bareTyped = bareAdded.slice(0, t2After.from + c2.from) + 'Grace' + bareAdded.slice(t2After.from + c2.to);
  assert.deepEqual(scanMarkdown(bareTyped).tokens.find((t) => t.type === 'md-table').rows[1], ['Grace', '', '']);

  // Indented no-outer-pipe table
  const bareIndented = [
    '  Col1 | Col2',
    '  --- | ---',
    '  x | y',
  ].join('\n');
  const t3 = scanMarkdown(bareIndented).tokens.find((t) => t.type === 'md-table');
  assert.equal(t3.rowAdd, '   | ');
  const t3Added = bareIndented.slice(0, t3.from + t3.headerEnd) + '\n' + t3.rowAdd + bareIndented.slice(t3.from + t3.headerEnd);
  const t3Rescan = scanMarkdown(t3Added).tokens.find((t) => t.type === 'md-table');
  assert.deepEqual(t3Rescan.rows, [['', ''], ['x', 'y']]);
  assert.equal(t3Rescan.rowCells[0].length, 2);

  // Backwards compatibility: minimal token without range metadata still renders cleanly
  const legacyHtml = mdTableHtml({ header: ['H1'], aligns: ['left'], rows: [['R1']] });
  assert.equal(
    legacyHtml,
    '<table class="tv-table tv-md-table"><thead><tr class="tv-rule-heavy"><th>H1</th></tr></thead><tbody><tr class="tv-rule-light tv-rule-bottom-heavy"><td>R1</td></tr></tbody></table>',
  );
});

