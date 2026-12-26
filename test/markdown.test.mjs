// Markdown scanner, inline renderer, GFM tables, and git-diff / Revert integration tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import {
  scanMarkdown, mdInlineToHtml, mdTableHtml,
  mdTableInsertRow, mdTableDeleteRow, mdTableInsertCol, mdTableDeleteCol,
} from '../src/webview/markdown.js';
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

function parseTable(md) {
  const tok = scanMarkdown(md).tokens.find((t) => t.type === 'md-table');
  assert.ok(tok, `expected md-table in:\n${md}`);
  return { tok, src: md.slice(tok.from, tok.to) };
}

function applyTableEdit(src, edit) {
  assert.ok(edit, 'expected non-null edit');
  return src.slice(0, edit.from) + edit.insert + src.slice(edit.to);
}

test('mdTableInsertRow inserts above/below header and body rows with single-line edits and guards', () => {
  const md = [
    '| Name | Score | Ratio |',
    '|:-----|:-----:|------:|',
    '| Ada  | 99    | 0.99  |',
    '| Bob  | 85    | 0.85  |',
  ].join('\n');
  const { tok, src } = parseTable(md);

  // Guards
  assert.equal(mdTableInsertRow(src, tok, 0, 'above'), null, 'cannot insert above header');
  assert.equal(mdTableInsertRow(src, tok, -1, 'below'), null);
  assert.equal(mdTableInsertRow(src, tok, 3, 'below'), null);
  assert.equal(mdTableInsertRow(src, tok, 1, 'left'), null);

  // Insert below header -> new body row 0 (DOM row 1)
  const belowHead = mdTableInsertRow(src, tok, 0, 'below');
  assert.equal(belowHead.from, belowHead.to, 'single-line insertion must be pure insert');
  assert.deepEqual(belowHead.focus, { r: 1, c: 0 });
  const outHead = applyTableEdit(src, belowHead);
  assert.equal(outHead.split('\n')[0], '| Name | Score | Ratio |');
  assert.equal(outHead.split('\n')[3], '| Ada  | 99    | 0.99  |');
  const tHead = parseTable(outHead).tok;
  assert.deepEqual(tHead.header, ['Name', 'Score', 'Ratio']);
  assert.deepEqual(tHead.aligns, ['left', 'center', 'right']);
  assert.deepEqual(tHead.rows, [
    ['', '', ''],
    ['Ada', '99', '0.99'],
    ['Bob', '85', '0.85'],
  ]);

  // Insert above first body row (rowIndex = 1) -> same insertion offset as below header
  const above1 = mdTableInsertRow(src, tok, 1, 'above');
  assert.equal(above1.from, tok.headerEnd);
  assert.deepEqual(above1.focus, { r: 1, c: 0 });
  assert.deepEqual(parseTable(applyTableEdit(src, above1)).tok.rows, [
    ['', '', ''],
    ['Ada', '99', '0.99'],
    ['Bob', '85', '0.85'],
  ]);

  // Insert below first body row (rowIndex = 1) -> between Ada and Bob
  const below1 = mdTableInsertRow(src, tok, 1, 'below');
  assert.deepEqual(below1.focus, { r: 2, c: 0 });
  assert.deepEqual(parseTable(applyTableEdit(src, below1)).tok.rows, [
    ['Ada', '99', '0.99'],
    ['', '', ''],
    ['Bob', '85', '0.85'],
  ]);

  // Insert above last body row (rowIndex = 2) -> between Ada and Bob
  const above2 = mdTableInsertRow(src, tok, 2, 'above');
  assert.deepEqual(above2.focus, { r: 2, c: 0 });
  assert.deepEqual(parseTable(applyTableEdit(src, above2)).tok.rows, [
    ['Ada', '99', '0.99'],
    ['', '', ''],
    ['Bob', '85', '0.85'],
  ]);

  // Insert below last body row (rowIndex = 2) -> appended at end
  const below2 = mdTableInsertRow(src, tok, 2, 'below');
  assert.deepEqual(below2.focus, { r: 3, c: 0 });
  assert.deepEqual(parseTable(applyTableEdit(src, below2)).tok.rows, [
    ['Ada', '99', '0.99'],
    ['Bob', '85', '0.85'],
    ['', '', ''],
  ]);

  // Header-only table (0 body rows): insert below header creates first body row
  const emptyBody = '| A | B |\n|---|---:|';
  const { tok: emptyTok, src: emptySrc } = parseTable(emptyBody);
  const addFirst = mdTableInsertRow(emptySrc, emptyTok, 0, 'below');
  assert.deepEqual(addFirst.focus, { r: 1, c: 0 });
  const tFirst = parseTable(applyTableEdit(emptySrc, addFirst)).tok;
  assert.deepEqual(tFirst.header, ['A', 'B']);
  assert.deepEqual(tFirst.aligns, ['left', 'right']);
  assert.deepEqual(tFirst.rows, [['', '']]);

  // CRLF line endings preserved cleanly
  const crlf = '| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n';
  const { tok: crTok, src: crSrc } = parseTable(crlf);
  const crEdit = mdTableInsertRow(crSrc, crTok, 1, 'below');
  assert.ok(crEdit.insert.startsWith('\r\n'));
  const crDoc = crlf.slice(0, crTok.from + crEdit.from) + crEdit.insert + crlf.slice(crTok.from + crEdit.to);
  assert.ok(!crDoc.includes('\r\r\n') && !/(?<!\r)\n/.test(crDoc), 'must preserve pure CRLF');
  assert.deepEqual(parseTable(crDoc).tok.rows, [['1', '2'], ['', '']]);
});

test('mdTableDeleteRow deletes first, middle, last, and only body rows while guarding header', () => {
  const md = [
    '# Report',
    '',
    '| Col1 | Col2 |',
    '|:-----|-----:|',
    '| r1a  | r1b  |',
    '| r2a  | r2b  |',
    '| r3a  | r3b  |',
    '',
    'Footer text.',
  ].join('\n');
  const { tok, src } = parseTable(md);

  // Guards
  assert.equal(mdTableDeleteRow(src, tok, 0), null, 'cannot delete header row');
  assert.equal(mdTableDeleteRow(src, tok, -1), null);
  assert.equal(mdTableDeleteRow(src, tok, 4), null);

  // Delete first body row (rowIndex = 1)
  const del1 = mdTableDeleteRow(src, tok, 1);
  assert.equal(del1.insert, '');
  assert.deepEqual(del1.focus, { r: 1, c: 0 });
  const doc1 = md.slice(0, tok.from + del1.from) + md.slice(tok.from + del1.to);
  assert.ok(doc1.startsWith('# Report\n\n| Col1 | Col2 |\n|:-----|-----:|\n| r2a  | r2b  |\n'));
  assert.ok(doc1.endsWith('\n\nFooter text.'));
  const t1 = parseTable(doc1).tok;
  assert.deepEqual(t1.header, ['Col1', 'Col2']);
  assert.deepEqual(t1.aligns, ['left', 'right']);
  assert.deepEqual(t1.rows, [['r2a', 'r2b'], ['r3a', 'r3b']]);

  // Delete middle body row (rowIndex = 2)
  const del2 = mdTableDeleteRow(src, tok, 2);
  assert.deepEqual(del2.focus, { r: 2, c: 0 });
  const t2 = parseTable(applyTableEdit(src, del2)).tok;
  assert.deepEqual(t2.rows, [['r1a', 'r1b'], ['r3a', 'r3b']]);

  // Delete last body row (rowIndex = 3) -> focus clamps to remaining last row (2)
  const del3 = mdTableDeleteRow(src, tok, 3);
  assert.deepEqual(del3.focus, { r: 2, c: 0 });
  const doc3 = md.slice(0, tok.from + del3.from) + md.slice(tok.from + del3.to);
  assert.ok(doc3.endsWith('| r2a  | r2b  |\n\nFooter text.'));
  assert.deepEqual(parseTable(doc3).tok.rows, [['r1a', 'r1b'], ['r2a', 'r2b']]);

  // Delete the only body row -> leaves valid header+sep table with focus on header (r: 0)
  const single = '| H1 | H2 |\n|:---:|---:|\n| only | row |';
  const { tok: sTok, src: sSrc } = parseTable(single);
  const delOnly = mdTableDeleteRow(sSrc, sTok, 1);
  assert.deepEqual(delOnly.focus, { r: 0, c: 0 });
  const afterOnly = applyTableEdit(sSrc, delOnly);
  assert.equal(afterOnly, '| H1 | H2 |\n|:---:|---:|');
  const tOnly = parseTable(afterOnly).tok;
  assert.deepEqual(tOnly.header, ['H1', 'H2']);
  assert.deepEqual(tOnly.aligns, ['center', 'right']);
  assert.deepEqual(tOnly.rows, []);

  // CRLF deletion preserves surrounding CRLF cleanly
  const crlf = '| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n';
  const { tok: crTok, src: crSrc } = parseTable(crlf);
  const crDel1 = mdTableDeleteRow(crSrc, crTok, 1);
  const crDoc1 = crlf.slice(0, crTok.from + crDel1.from) + crlf.slice(crTok.from + crDel1.to);
  assert.equal(crDoc1, '| A | B |\r\n|---|---|\r\n| 3 | 4 |\r\n');
  assert.deepEqual(parseTable(crDoc1).tok.rows, [['3', '4']]);
});

test('mdTableInsertCol inserts left/right preserving alignments, escapes, code spans, ragged rows, indent, and pipe styles', () => {
  const md = [
    '| Name | Code | Escaped |',
    '|:-----|:----:|--------:|',
    '| Alice | `a|b` | x \\| y |',
    '| Bob | ``c|d`` | z\\\\|',
  ].join('\n');
  const { tok, src } = parseTable(md);

  // Guards
  assert.equal(mdTableInsertCol(src, tok, -1, 'left'), null);
  assert.equal(mdTableInsertCol(src, tok, 3, 'right'), null);
  assert.equal(mdTableInsertCol(src, tok, 0, 'above'), null);

  // Insert left at start (col 0) with activeRow = 2
  const leftStart = mdTableInsertCol(src, tok, 0, 'left', 2);
  assert.deepEqual(leftStart.focus, { r: 2, c: 0 });
  const tLS = parseTable(applyTableEdit(src, leftStart)).tok;
  assert.deepEqual(tLS.header, ['', 'Name', 'Code', 'Escaped']);
  assert.deepEqual(tLS.aligns, ['left', 'left', 'center', 'right']);
  assert.deepEqual(tLS.rows, [
    ['', 'Alice', '`a|b`', 'x \\| y'],
    ['', 'Bob', '``c|d``', 'z\\\\'],
  ]);

  // Insert right in middle (col 1 -> insertAt 2) with out-of-range activeRow clamped
  const rightMid = mdTableInsertCol(src, tok, 1, 'right', 99);
  assert.deepEqual(rightMid.focus, { r: 2, c: 2 });
  const tRM = parseTable(applyTableEdit(src, rightMid)).tok;
  assert.deepEqual(tRM.header, ['Name', 'Code', '', 'Escaped']);
  assert.deepEqual(tRM.aligns, ['left', 'center', 'left', 'right']);
  assert.deepEqual(tRM.rows, [
    ['Alice', '`a|b`', '', 'x \\| y'],
    ['Bob', '``c|d``', '', 'z\\\\'],
  ]);

  // Insert left in middle (col 1 -> insertAt 1)
  const leftMid = mdTableInsertCol(src, tok, 1, 'left', 1);
  assert.deepEqual(leftMid.focus, { r: 1, c: 1 });
  const tLM = parseTable(applyTableEdit(src, leftMid)).tok;
  assert.deepEqual(tLM.header, ['Name', '', 'Code', 'Escaped']);
  assert.deepEqual(tLM.aligns, ['left', 'left', 'center', 'right']);
  assert.deepEqual(tLM.rows[0], ['Alice', '', '`a|b`', 'x \\| y']);

  // Insert right at end (col 2 -> insertAt 3)
  const rightEnd = mdTableInsertCol(src, tok, 2, 'right', 0);
  assert.deepEqual(rightEnd.focus, { r: 0, c: 3 });
  const tRE = parseTable(applyTableEdit(src, rightEnd)).tok;
  assert.deepEqual(tRE.header, ['Name', 'Code', 'Escaped', '']);
  assert.deepEqual(tRE.aligns, ['left', 'center', 'right', 'left']);
  assert.deepEqual(tRE.rows[0], ['Alice', '`a|b`', 'x \\| y', '']);

  // Ragged short rows padded cleanly before splicing
  const ragged = [
    '| A | B | C |',
    '|:---|:---:|---:|',
    '| only-one |',
    '| two | cells |',
  ].join('\n');
  const { tok: rTok, src: rSrc } = parseTable(ragged);
  const rIns = mdTableInsertCol(rSrc, rTok, 2, 'left', 1);
  const tRagged = parseTable(applyTableEdit(rSrc, rIns)).tok;
  assert.deepEqual(tRagged.header, ['A', 'B', '', 'C']);
  assert.deepEqual(tRagged.aligns, ['left', 'center', 'left', 'right']);
  assert.deepEqual(tRagged.rows, [
    ['only-one', '', '', ''],
    ['two', 'cells', '', ''],
  ]);

  // Indented table preserves leading indent on every line
  const indented = [
    '  | Key | Val |',
    '  |:----|----:|',
    '  | k1  | v1  |',
  ].join('\n');
  const { tok: iTok, src: iSrc } = parseTable(indented);
  const iOut = applyTableEdit(iSrc, mdTableInsertCol(iSrc, iTok, 0, 'right'));
  for (const line of iOut.split('\n')) assert.ok(line.startsWith('  |'), `expected indent preserved: ${line}`);
  const tInd = parseTable(iOut).tok;
  assert.deepEqual(tInd.header, ['Key', '', 'Val']);
  assert.deepEqual(tInd.aligns, ['left', 'left', 'right']);
  assert.deepEqual(tInd.rows, [['k1', '', 'v1']]);

  // No-outer-pipe table: middle insert keeps bare style; start/end inserts re-parse cleanly
  const bare = [
    'Name | Score | Grade',
    '--- | :---: | ---:',
    'Ada | 99 | A',
  ].join('\n');
  const { tok: bTok, src: bSrc } = parseTable(bare);
  const bMidOut = applyTableEdit(bSrc, mdTableInsertCol(bSrc, bTok, 0, 'right'));
  assert.ok(!bMidOut.split('\n')[0].startsWith('|') && !bMidOut.split('\n')[0].endsWith('|'));
  const tBMid = parseTable(bMidOut).tok;
  assert.deepEqual(tBMid.header, ['Name', '', 'Score', 'Grade']);
  assert.deepEqual(tBMid.aligns, ['left', 'left', 'center', 'right']);
  assert.deepEqual(tBMid.rows, [['Ada', '', '99', 'A']]);

  const bStartOut = applyTableEdit(bSrc, mdTableInsertCol(bSrc, bTok, 0, 'left'));
  const tBStart = parseTable(bStartOut).tok;
  assert.deepEqual(tBStart.header, ['', 'Name', 'Score', 'Grade']);
  assert.deepEqual(tBStart.aligns, ['left', 'left', 'center', 'right']);
  assert.deepEqual(tBStart.rows, [['', 'Ada', '99', 'A']]);

  const bEndOut = applyTableEdit(bSrc, mdTableInsertCol(bSrc, bTok, 2, 'right'));
  const tBEnd = parseTable(bEndOut).tok;
  assert.deepEqual(tBEnd.header, ['Name', 'Score', 'Grade', '']);
  assert.deepEqual(tBEnd.aligns, ['left', 'center', 'right', 'left']);
  assert.deepEqual(tBEnd.rows, [['Ada', '99', 'A', '']]);

  // CRLF preservation on column insert
  const crlf = '| A | B |\r\n|:---|---:|\r\n| 1 | 2 |';
  const { tok: cTok, src: cSrc } = parseTable(crlf);
  const cOut = applyTableEdit(cSrc, mdTableInsertCol(cSrc, cTok, 0, 'right'));
  assert.ok(cOut.includes('\r\n') && !/(?<!\r)\n/.test(cOut));
  const tCr = parseTable(cOut).tok;
  assert.deepEqual(tCr.header, ['A', '', 'B']);
  assert.deepEqual(tCr.aligns, ['left', 'left', 'right']);
  assert.deepEqual(tCr.rows, [['1', '', '2']]);
});

test('mdTableDeleteCol deletes columns cleanly, guards 1-col tables, and preserves alignments and code spans', () => {
  const md = [
    '| Name | Code | Escaped |',
    '|:-----|:----:|--------:|',
    '| Alice | `a|b` | x \\| y |',
    '| Bob | ``c|d`` | z\\\\|',
  ].join('\n');
  const { tok, src } = parseTable(md);

  // Guards
  assert.equal(mdTableDeleteCol(src, tok, -1), null);
  assert.equal(mdTableDeleteCol(src, tok, 3), null);

  // Delete start col (0)
  const delStart = mdTableDeleteCol(src, tok, 0, 1);
  assert.deepEqual(delStart.focus, { r: 1, c: 0 });
  const tStart = parseTable(applyTableEdit(src, delStart)).tok;
  assert.deepEqual(tStart.header, ['Code', 'Escaped']);
  assert.deepEqual(tStart.aligns, ['center', 'right']);
  assert.deepEqual(tStart.rows, [
    ['`a|b`', 'x \\| y'],
    ['``c|d``', 'z\\\\'],
  ]);

  // Delete middle col (1)
  const delMid = mdTableDeleteCol(src, tok, 1, 2);
  assert.deepEqual(delMid.focus, { r: 2, c: 1 });
  const tMid = parseTable(applyTableEdit(src, delMid)).tok;
  assert.deepEqual(tMid.header, ['Name', 'Escaped']);
  assert.deepEqual(tMid.aligns, ['left', 'right']);
  assert.deepEqual(tMid.rows, [
    ['Alice', 'x \\| y'],
    ['Bob', 'z\\\\'],
  ]);

  // Delete end col (2) -> focus col clamps to cols - 2 (1)
  const delEnd = mdTableDeleteCol(src, tok, 2, 0);
  assert.deepEqual(delEnd.focus, { r: 0, c: 1 });
  const tEnd = parseTable(applyTableEdit(src, delEnd)).tok;
  assert.deepEqual(tEnd.header, ['Name', 'Code']);
  assert.deepEqual(tEnd.aligns, ['left', 'center']);
  assert.deepEqual(tEnd.rows, [
    ['Alice', '`a|b`'],
    ['Bob', '``c|d``'],
  ]);

  // Guard 1-col table: cannot delete the last remaining column
  const oneCol = '| Solo |\n|:----:|\n| val  |';
  const { tok: oTok, src: oSrc } = parseTable(oneCol);
  assert.equal(oTok.header.length, 1);
  assert.equal(mdTableDeleteCol(oSrc, oTok, 0), null, 'cannot delete the last column');

  // Deleting 2-col no-outer-pipe table down to 1 col still yields a valid 1-col GFM table
  const bare2 = 'Left | Right\n:--- | ---:\na | b';
  const { tok: b2Tok, src: b2Src } = parseTable(bare2);
  const b2Del = mdTableDeleteCol(b2Src, b2Tok, 0, 1);
  assert.deepEqual(b2Del.focus, { r: 1, c: 0 });
  const tBare1 = parseTable(applyTableEdit(b2Src, b2Del)).tok;
  assert.deepEqual(tBare1.header, ['Right']);
  assert.deepEqual(tBare1.aligns, ['right']);
  assert.deepEqual(tBare1.rows, [['b']]);
  assert.equal(mdTableDeleteCol(applyTableEdit(b2Src, b2Del), tBare1, 0), null);

  // Ragged short row + delete middle col
  const ragged = [
    '| A | B | C |',
    '|---|:---:|---:|',
    '| only-one |',
  ].join('\n');
  const { tok: rTok, src: rSrc } = parseTable(ragged);
  const tRag = parseTable(applyTableEdit(rSrc, mdTableDeleteCol(rSrc, rTok, 1))).tok;
  assert.deepEqual(tRag.header, ['A', 'C']);
  assert.deepEqual(tRag.aligns, ['left', 'right']);
  assert.deepEqual(tRag.rows, [['only-one', '']]);
});

test('mdTableInsertCol and mdTableDeleteCol pad odd trailing backslash before newly introduced pipes', () => {
  const bare = [
    'A | B',
    '--- | ---',
    '1 | end\\',
    '2 | pair\\\\',
  ].join('\n');
  const { tok, src } = parseTable(bare);

  // Inserting a column to the right places a pipe after `end\`: must pad so `|` is not escaped.
  const insOut = applyTableEdit(src, mdTableInsertCol(src, tok, 1, 'right'));
  const tIns = parseTable(insOut).tok;
  assert.deepEqual(tIns.header, ['A', 'B', '']);
  assert.deepEqual(tIns.rows, [
    ['1', 'end\\', ''],
    ['2', 'pair\\\\', ''],
  ]);

  // Deleting col 0 in a 2-col bare table wraps the lone remaining column in outer pipes: must pad `end\`.
  const delOut = applyTableEdit(src, mdTableDeleteCol(src, tok, 0));
  assert.ok(delOut.includes('| end\\ |'), `closing pipe not escaped: ${delOut}`);
  const tDel = parseTable(delOut).tok;
  assert.deepEqual(tDel.header, ['B']);
  assert.deepEqual(tDel.rows, [['end\\'], ['pair\\\\']]);
});

test('asymmetric outer-pipe separator rows support scanning and row/col mutations', () => {
  const cases = [
    { md: 'A | B\n|:---|---:\n1 | 2', aligns: ['left', 'right'] },
    { md: 'A | B\n:---|:---:|\n1 | 2', aligns: ['left', 'center'] },
  ];
  for (const { md, aligns } of cases) {
    const { tok, src } = parseTable(md);
    assert.deepEqual(tok.header, ['A', 'B']);
    assert.deepEqual(tok.aligns, aligns);
    assert.deepEqual(tok.rows, [['1', '2']]);

    // Row insert + delete
    const rowIns = applyTableEdit(src, mdTableInsertRow(src, tok, 1, 'below'));
    const tRowIns = parseTable(rowIns).tok;
    assert.deepEqual(tRowIns.rows, [['1', '2'], ['', '']]);
    const rowDel = applyTableEdit(rowIns, mdTableDeleteRow(rowIns, tRowIns, 2));
    assert.deepEqual(parseTable(rowDel).tok.rows, [['1', '2']]);

    // Col insert + delete
    const colIns = applyTableEdit(src, mdTableInsertCol(src, tok, 0, 'right'));
    const tColIns = parseTable(colIns).tok;
    assert.deepEqual(tColIns.header, ['A', '', 'B']);
    assert.deepEqual(tColIns.aligns, [aligns[0], 'left', aligns[1]]);
    assert.deepEqual(tColIns.rows, [['1', '', '2']]);

    const colDel = applyTableEdit(colIns, mdTableDeleteCol(colIns, tColIns, 1));
    const tColDel = parseTable(colDel).tok;
    assert.deepEqual(tColDel.header, ['A', 'B']);
    assert.deepEqual(tColDel.aligns, aligns);
    assert.deepEqual(tColDel.rows, [['1', '2']]);
  }
});

test('inline emphasis/links skip $...$, currency $ skips code spans, CRLF HR scans, and table rules hold', () => {
  // Emphasis and links skip inline math delimiters (* and ] inside $...$).
  const emSrc = '*Let $f^*$ be dual* and **$A^{**}$** and [$[a,b)$](https://a.com)';
  const em = scanMarkdown(emSrc);
  const innerOf = (t) => emSrc.slice(t.inner.from, t.inner.to);
  assert.deepEqual(em.tokens.filter((x) => x.type === 'style' && x.kind === 'em').map(innerOf), ['Let $f^*$ be dual']);
  assert.deepEqual(em.tokens.filter((x) => x.type === 'style' && x.kind === 'b').map(innerOf), ['$A^{**}$']);
  assert.deepEqual(em.tokens.filter((x) => x.type === 'md-link').map((x) => [innerOf(x), x.url]), [['$[a,b)$', 'https://a.com']]);
  assert.deepEqual(em.tokens.filter((x) => x.type === 'math').map((x) => x.tex), ['f^*', 'A^{**}', '[a,b)']);

  // Single-dash separator `| - | - |` is valid; mismatched header/separator column counts are rejected.
  const oneDash = scanMarkdown('| A | B |\n| - | - |\n| 1 | 2 |').tokens.filter((t) => t.type === 'md-table');
  assert.equal(oneDash.length, 1);
  assert.deepEqual(oneDash[0].rows, [['1', '2']]);
  const mismatch = scanMarkdown('| A | B | C |\n| - | - |\n| 1 | 2 | 3 |').tokens.filter((t) => t.type === 'md-table');
  assert.equal(mismatch.length, 0);

  // Currency `$5` before inline code `` `$foo` `` must not swallow the code span into a math token.
  const curSrc = 'Price is $5 (`$foo`)';
  const cur = scanMarkdown(curSrc);
  assert.equal(cur.tokens.filter((t) => t.type === 'math').length, 0);
  assert.deepEqual(cur.tokens.filter((t) => t.type === 'style' && t.kind === 'md-code').map((t) => curSrc.slice(t.inner.from, t.inner.to)), ['$foo']);

  // CRLF `# Title\r\n---\r\n` scans heading and HR cleanly.
  const crlfSrc = '# Title\r\n---\r\n';
  const crlf = scanMarkdown(crlfSrc);
  assert.deepEqual(crlf.tokens.map((t) => t.type), ['md-heading', 'md-hr']);
  assert.equal(crlfSrc.slice(crlf.tokens[0].inner.from, crlf.tokens[0].inner.to), 'Title');

  // Table body stops on blockquote, list item, and display math even when those lines contain `|`.
  for (const stopper of ['> quote | pipe', '- item | pipe', '1. num | pipe', '$$|x|$$']) {
    const md = `| A | B |\n| - | - |\n| 1 | 2 |\n${stopper}\n`;
    const tbl = scanMarkdown(md).tokens.find((t) => t.type === 'md-table');
    assert.deepEqual(tbl.rows, [['1', '2']], `table must stop before: ${stopper}`);
  }
});
