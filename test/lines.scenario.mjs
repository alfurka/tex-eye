// Source line numbers in the margin of examples/paper.tex: every number is a line of the file,
// and it stands beside the row of text that line begins on.
export default async function (t) {
  const { page } = t;
  // the numbers on screen, top to bottom
  const numbers = () => page.$$eval('.tv-lineno', (els) => els.map((e) => {
    const b = e.getBoundingClientRect(), s = getComputedStyle(e);
    return { n: Number(e.textContent), y: (b.top + b.bottom) / 2, left: b.left, right: b.right - parseFloat(s.paddingRight), active: e.classList.contains('tv-lineno-active') };
  }).filter((m) => m.y > 0 && m.y < innerHeight).sort((a, b) => a.y - b.y));
  const lineOf = (needle) => page.evaluate((needle) => { const d = window.__tv.view.state.doc; return d.lineAt(d.toString().indexOf(needle)).number; }, needle);
  // where the element showing `text` is, and the middle of its first row
  const where = (sel, text) => page.$$eval(sel, (els, text) => {
    const e = els.find((x) => x.textContent.includes(text));
    if (!e) return null;
    const r = document.createRange(); r.selectNodeContents(e);
    const first = [...r.getClientRects()].find((b) => b.height > 4), box = e.getBoundingClientRect();
    return { row: (first.top + first.bottom) / 2, top: box.top, bottom: box.bottom, left: first.left };
  }, text);
  const beside = (ns, y, tol = 5) => ns.filter((m) => Math.abs(m.y - y) <= tol);
  const dispatch = (spec) => page.evaluate((spec) => { window.__tv.view.dispatch(spec); }, spec);

  let s = await t.state();
  t.assert(s.errors.length === 0, 'no script errors ' + s.errors.join('; '));
  let ns = await numbers();
  t.assert(ns.length > 15 && ns.every((m, i) => !i || m.n > ns[i - 1].n), `numbers run down the margin in order (${ns.length} in view)`);
  t.assert(ns.every((m, i) => !i || m.y - ns[i - 1].y > 8), 'no two numbers share a row');
  const edge = await page.$eval('.cm-content', (e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
  t.assert(ns.every((m) => m.right <= edge - 4), 'the numbers stand clear of the text');
  await t.shot('lines');

  // a heading sits below the top of its block: the number is beside the heading itself
  let h = await where('.cm-line.tv-h1', 'Introduction');
  let at = beside(ns, h.row);
  t.assert(at.length === 1 && at[0].n === await lineOf('\\section{Introduction}'), `the heading has its number beside it: ${at.map((m) => m.n)}`);

  // a paragraph filled from four source lines: its rows are numbered with those lines
  const first = await lineOf('Whether minimum wages');
  const p = await where('.cm-line', 'Whether minimum wages');
  const inPara = ns.filter((m) => m.y > p.top && m.y < p.bottom);
  t.assert(inPara.length >= 2 && inPara[0].n === first && Math.abs(inPara[0].y - p.row) <= 5 && inPara.every((m) => m.n >= first && m.n <= first + 3),
    `the rows of a paragraph written on four lines carry their numbers: ${inPara.map((m) => m.n)}`);
  const rows = await page.evaluate((list) => list.map((n) => { const v = window.__tv.view, r = v.coordsAtPos(v.state.doc.line(n).from, 1); return (r.top + r.bottom) / 2; }), inPara.map((m) => m.n));
  t.assert(inPara.every((m, i) => Math.abs(m.y - rows[i]) <= 1.5), 'each beside the row its line begins on');

  // a table stands for the lines it is drawn from, and carries the number of the first
  await t.scrollTo('\\input{tables/teens.tex}', 'center');
  await t.sleep(250);
  ns = await numbers();
  const table = await page.$eval('.tv-tablewrap[data-input]', (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; });
  const inTable = ns.filter((m) => m.y > table.top && m.y < table.bottom);
  t.assert(inTable.length === 1 && inTable[0].n === await lineOf('\\input{tables/teens.tex}') && inTable[0].y < table.top + 50, `a table is numbered at its first row: ${inTable.map((m) => m.n)}`);
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await t.sleep(250);

  // the line the cursor is in is marked; where two lines begin on one row, it is the one shown
  await page.focus('.cm-content');
  await t.goto('often find losses', 3);
  await t.sleep(200);
  ns = await numbers();
  t.assert(ns.filter((m) => m.active).length === 1 && ns.find((m) => m.active).n === first + 1, `the cursor's line is marked: ${ns.filter((m) => m.active).map((m) => m.n)}`);
  const blank = await page.evaluate((n) => window.__tv.view.state.doc.line(n).from, first + 4);
  await dispatch({ changes: { from: blank, insert: '\nAlpha beta\ngamma delta.\n' } });
  await t.sleep(250);
  ns = await numbers();
  const two = await where('.cm-line', 'Alpha beta gamma delta.');
  at = two ? beside(ns, two.row) : [];
  t.assert(two && at.length === 1 && at[0].n === first + 5 && !at[0].active, `two short lines on one row show the number of the first: ${at.map((m) => m.n)}`);
  h = await where('.cm-line.tv-h1', 'Results');
  at = beside(ns, h.row);
  t.assert(at.length === 1 && at[0].n === await lineOf('\\section{Results}'), `the numbers below an edit move with it: ${at.map((m) => m.n)}`);
  await t.goto('gamma delta', 2);
  await t.sleep(200);
  ns = await numbers();
  at = beside(ns, (await where('.cm-line', 'gamma delta.')).row);
  t.assert(at.length === 1 && at[0].n === first + 6 && at[0].active, `with the cursor in the second, its number is the one shown: ${at.map((m) => m.n)}`);

  // scrolled, the numbers are those of the lines now in view
  await t.scrollTo('\\section{Additional Results}', 'center');
  await t.sleep(300);
  ns = await numbers();
  h = await where('.cm-line.tv-h', 'Additional Results');
  at = h ? beside(ns, h.row) : [];
  t.assert(at.length === 1 && at[0].n === await lineOf('\\section{Additional Results}'), `after scrolling, a heading further down has its number: ${at.map((m) => m.n)}`);

  // the raw source: every line has its number
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; window.__tv.toggleSource(); });
  await t.sleep(300);
  ns = await numbers();
  const srcLines = await page.$$eval('.cm-line', (els) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight; }).length);
  t.assert(ns.length >= 20 && ns.every((m, i) => !i || m.n === ns[i - 1].n + 1) && Math.abs(ns.length - srcLines) <= 2, `in the raw source every line is numbered (${ns.length} numbers, ${srcLines} lines)`);
  await t.shot('lines-source');
  await page.evaluate(() => window.__tv.toggleSource());
  await t.sleep(250);

  // a narrow pane: the numbers still fit beside the text, and prose wraps without horizontal page overflow even with a wide table
  const vp = page.viewport();
  await page.setViewport({ width: 460, height: 900, deviceScaleFactor: vp.deviceScaleFactor });
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await t.sleep(400);
  ns = await numbers();
  const narrowEdge = await page.$eval('.cm-content', (e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
  t.assert(ns.length > 5 && ns.every((m) => m.left >= 0 && m.right <= narrowEdge - 4), `in a narrow pane the numbers are neither cut off nor over the text (leftmost at ${Math.min(...ns.map((m) => m.left)).toFixed(1)}px)`);
  await t.scrollTo('\\input{tables/teens.tex}', 'center');
  await t.sleep(300);
  const narrowOverflow = await page.evaluate(() => {
    const sc = document.querySelector('.cm-scroller'), ct = document.querySelector('.cm-content');
    return { cw: sc.clientWidth, sw: sc.scrollWidth, ctW: Math.round(ct.getBoundingClientRect().width) };
  });
  t.assert(narrowOverflow.sw <= narrowOverflow.cw + 1 && narrowOverflow.ctW <= narrowOverflow.cw + 1,
    `in a narrow pane with a wide table, prose still wraps without overflowing horizontally (${JSON.stringify(narrowOverflow)})`);
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await t.sleep(250);
  await t.shot('lines-narrow');
  await page.setViewport(vp);
  await t.sleep(300);

  // texVisual.lineNumbers turns them off, and the page gets its margin back
  const config = (lineNumbers) => page.evaluate((lineNumbers) => window.postMessage({ type: 'config', data: { fontSize: 16, maxWidth: 46, fontFamily: '', lineNumbers } }, '*'), lineNumbers);
  await config(false);
  await t.sleep(250);
  t.assert((await numbers()).length === 0 && !(await page.$('.tv-numbered')) && !(await page.$('.tv-linenos')), 'the setting turns the numbers off');
  await config(true);
  await t.sleep(250);
  t.assert((await numbers()).length > 15 && await page.$('.tv-numbered'), 'and on again');

  s = await t.state();
  t.assert(s.errors.length === 0, 'no script errors after all that ' + s.errors.join('; '));
}
