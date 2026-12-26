// Changes since a commit: what the host sends as the committed text is compared with what is typed, and the
// difference is marked on the page (src/webview/changes.js).
export default async function ({ page, goto, assert, sleep, shot, state, waitFor }) {
  const base = await page.evaluate(() => window.__tv.view.state.doc.toString());
  const send = (text) => page.evaluate((text) => window.postMessage({ type: 'diffBase', text }, '*'), text);
  const change = (from, to) => page.evaluate((from, to) => {
    const v = window.__tv.view, at = v.state.doc.toString().indexOf(from);
    if (at < 0) throw Error('Missing source: ' + from);
    v.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
  }, from, to);
  const ch = async () => { await sleep(120); return (await state()).changes; };
  const away = () => goto('The end.');
  const command = (name) => page.evaluate((name) => window.postMessage({ type: 'command', name }, '*'), name);
  const lineOf = (needle) => page.evaluate((needle) => { const v = window.__tv.view; return v.state.doc.lineAt(v.state.doc.toString().indexOf(needle)).number; }, needle);

  await away();
  let c = await ch();
  assert(!c.base && c.count === 0 && !c.ins.length && !c.del.length && !c.bars.length, 'nothing is marked before a commit is given');
  await send(base);
  c = await ch();
  assert(c.base && c.count === 0 && !c.bars.length, 'nor when the file is as it was committed');

  // words replaced in a sentence
  await change('significantly improves', 'is positively associated with');
  c = await ch();
  assert(c.del.join('|') === 'significantly improves' && c.ins.join('|') === 'is positively associated with',
    'replaced words: the old ones struck through, the new ones marked: ' + JSON.stringify([c.del, c.ins]));
  const l1 = await lineOf('The results suggest');
  assert(c.lines.join() === l1 + ':mod' && c.bars.join() === 'mod', 'and a bar beside that line: ' + c.lines + ' ' + c.bars);
  const order = await page.evaluate(() => { const d = document.querySelector('del.tv-del'), i = document.querySelector('ins.tv-ins'); return !!(d.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING) && d.closest('.cm-line') === i.closest('.cm-line'); });
  assert(order, 'the struck words stand before the new ones, in the same paragraph');
  const gap = await page.evaluate(() => {
    const d = document.querySelector('del.tv-del'), i = document.querySelector('ins.tv-ins');
    return i.getClientRects()[0].left - [...d.getClientRects()].at(-1).right;
  });
  assert(gap >= 2, 'replaced words have a visible gap between struck and added text: ' + gap);
  await shot('changes-words');

  // typing goes on being compared
  await change('labour market outcomes', 'labour market outcomes for women');
  c = await ch();
  assert(c.ins.includes(' for women') || c.ins.includes('for women'), 'what is typed next is marked as it is typed: ' + JSON.stringify(c.ins));
  await change(' for women', '');
  c = await ch();
  assert(c.count === 1, 'and unmarked when it is taken back');

  // a sentence removed, a sentence added
  await change(' A sentence that will go.', '');
  await change('A sentence to keep.', 'A sentence to keep. And a new one.');
  c = await ch();
  assert(c.del.some((d) => d.includes('A sentence that will go')), 'a removed sentence stays readable, struck through: ' + JSON.stringify(c.del));
  assert(c.ins.some((i) => i.includes('And a new one')), 'an added sentence is marked, in whole words: ' + JSON.stringify(c.ins));

  // the same paragraph wrapped another way is not a change
  const before = c.count;
  await change('A last sentence\nthat is wrapped over\nthree lines of the source.', 'A last sentence that is\nwrapped over three lines\nof the source.');
  c = await ch();
  assert(c.count === before, 'a paragraph wrapped another way is the same paragraph: ' + c.count + ' changes, ' + before + ' before');
  await change('wrapped over three lines\nof the source.', 'wrapped over three lines\n\nof the source.');
  c = await ch();
  assert(c.count === before + 1 && c.ins.includes('¶'), 'a paragraph split in two shows where: ' + JSON.stringify(c.ins));
  await change('wrapped over three lines\n\nof the source.', 'wrapped over three lines\nof the source.');

  // inside a formula: the formula is marked as a whole while it is drawn, its source shows the change
  await change('$\\beta = 0.5$', '$\\beta = 0.7$');
  await away();
  c = await ch();
  assert(c.mod.length === 1 && /was: .*5/.test(c.mod[0]) && /7/.test(c.mod[0]), 'a change inside a drawn formula marks the formula, and says what it was: ' + JSON.stringify(c.mod));
  assert(await page.evaluate(() => !!document.querySelector('.tv-mod .katex')), 'the mark is around the formula itself');
  await goto('\\beta = 0.7', 3);
  c = await ch();
  assert(c.mod.length === 0 && c.ins.includes('0.7') && c.del.includes('0.5'), 'with the cursor in it, its source shows what changed, the number as a whole: ' + JSON.stringify([c.ins, c.del]));
  await away();

  // inside a table and a display: the bar in the margin is what tells
  await change('Treated & 0.12', 'Treated & 0.15');
  await change('\\varepsilon_{it}.', '\\varepsilon_{it} + \\gamma_t.');
  c = await ch();
  const lt = await lineOf('Treated & 0.15'), le = await lineOf('\\varepsilon_{it} + \\gamma_t');
  assert(c.lines.includes(lt + ':mod') && c.lines.includes(le + ':mod'), 'a table cell and a display equation that changed are counted: ' + c.lines);
  const blocks = await page.evaluate(() => {
    const v = window.__tv.view, bars = [...v.dom.querySelectorAll('.tv-chgbar')].map((b) => b.getBoundingClientRect());
    const beside = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return bars.some((b) => b.top >= r.top - 2 && b.bottom <= r.bottom + 2 && b.height > r.height / 2 && b.right <= r.left + 60); };
    return [beside(v.dom.querySelector('.tv-tablewrap')), beside(v.dom.querySelector('.tv-display'))];
  });
  assert(blocks[0] && blocks[1], 'each has a bar beside it, as tall as it is: ' + blocks);
  await shot('changes-all');

  // from one change to the next, and back
  await goto('\\section{Results}', 0);
  const stops = [];
  for (let k = 0; k < 3; k++) { await command('nextChange'); await sleep(60); stops.push(await page.evaluate(() => window.__tv.view.state.selection.main.head)); }
  assert(stops[0] < stops[1] && stops[1] < stops[2], 'the next change, and the next: ' + stops);
  await command('previousChange'); await sleep(60);
  assert(await page.evaluate(() => window.__tv.view.state.selection.main.head) === stops[1], 'and back to the one before');
  await away();

  // dual line numbers: shown when diff is active, omitted on purely added lines, shifted accurately below
  const dualLines = () => page.evaluate(() => {
    const news = [...document.querySelectorAll('.tv-lineno')].map((e) => { const r = e.getBoundingClientRect(); return { n: Number(e.textContent), y: (r.top + r.bottom) / 2, left: r.left, right: r.right }; });
    const olds = [...document.querySelectorAll('.tv-lineno-old')].map((e) => { const r = e.getBoundingClientRect(); return { n: Number(e.textContent), y: (r.top + r.bottom) / 2, left: r.left, right: r.right }; });
    return { news, olds, hasCls: !!document.querySelector('.tv-diff-numbered') };
  });
  let dl = await dualLines();
  assert(dl.hasCls && dl.olds.length > 5 && dl.olds.every((o) => {
    const pair = dl.news.find((n) => Math.abs(n.y - o.y) < 3);
    return pair && o.right < pair.left - 2;
  }), 'dual line numbers sit cleanly to the left of current line numbers without overlap');
  // insert a new paragraph above "The end." and confirm the added paragraph has no old number while "The end." keeps its old number (30) at new line 32
  await change('The end.', 'Added paragraph one.\n\nThe end.');
  await sleep(150);
  dl = await dualLines();
  const endNew = await lineOf('The end.');
  const endPair = dl.news.find((n) => n.n === endNew);
  const endOld = endPair && dl.olds.find((o) => Math.abs(o.y - endPair.y) < 3);
  const addedPair = dl.news.find((n) => n.n === endNew - 2);
  const addedOld = addedPair && dl.olds.find((o) => Math.abs(o.y - addedPair.y) < 3);
  assert(endNew === 32 && endOld && endOld.n === 30 && !addedOld,
    `dual line numbers shift accurately on additions (end: old=${endOld && endOld.n}, new=${endNew}; addedOld=${addedOld && addedOld.n})`);

  // hover over a highlighted change shows the Revert popover, and clicking Revert restores only that change
  const insPt = await page.evaluate(() => {
    const el = [...document.querySelectorAll('ins.tv-ins')].find((e) => e.textContent.includes('is positively associated with'));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  assert(!!insPt, 'found highlighted insertion to hover');
  await page.mouse.move(insPt.x, insPt.y);
  await sleep(250);
  const tipVisible = await page.evaluate(() => !!document.querySelector('.tv-chg-tip .tv-chg-revert'));
  assert(tipVisible, 'hovering over a highlighted change opens the Revert popover');
  await shot('changes-revert');

  // typing while the mouse rests over a change closes the popover and does not re-open it until the mouse moves
  await page.evaluate(() => {
    const v = window.__tv.view, at = v.state.doc.toString().indexOf('is positively associated with');
    v.dispatch({ changes: { from: at + 'is positively associated with'.length, insert: '!' } });
  });
  await sleep(260);
  assert(await page.evaluate(() => !document.querySelector('.tv-chg-tip')), 'typing while hovering does not immediately re-open the Revert popover');
  await page.evaluate(() => {
    const v = window.__tv.view, at = v.state.doc.toString().indexOf('is positively associated with!');
    v.dispatch({ changes: { from: at + 'is positively associated with'.length, to: at + 'is positively associated with!'.length, insert: '' } });
  });
  await sleep(120);
  await page.mouse.move(insPt.x + 2, insPt.y);
  await sleep(250);
  assert(await page.evaluate(() => !!document.querySelector('.tv-chg-tip .tv-chg-revert')), 'moving the mouse after typing opens the Revert popover again');

  const revPt = await page.$eval('.tv-chg-tip .tv-chg-revert', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(revPt.x, revPt.y);
  await sleep(150);
  const docAfterHoverRevert = await page.evaluate(() => window.__tv.view.state.doc.toString());
  assert(docAfterHoverRevert.includes('significantly improves') && !docAfterHoverRevert.includes('is positively associated with') && docAfterHoverRevert.includes('Added paragraph one.'),
    'clicking Revert restores only that single change and leaves other changes intact');

  // hover over a pure deletion (<del>) opens the Revert popover and restores the deleted sentence
  const delPt = await page.evaluate(() => {
    const el = [...document.querySelectorAll('del.tv-del')].find((e) => e.textContent.includes('A sentence that will go'));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  assert(!!delPt, 'found struck-through deletion to hover');
  await page.mouse.move(delPt.x, delPt.y);
  await sleep(250);
  assert(await page.evaluate(() => !!document.querySelector('.tv-chg-tip .tv-chg-revert')), 'hovering over a deletion opens the Revert popover');
  const delRevPt = await page.$eval('.tv-chg-tip .tv-chg-revert', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(delRevPt.x, delRevPt.y);
  await sleep(150);
  assert(await page.evaluate(() => window.__tv.view.state.doc.toString().includes('A sentence that will go.')), 'clicking Revert on a deletion restores the deleted sentence');

  // clicking a margin diff bar beside a modified display equation opens the Revert popover and reverts it
  const eqBarPt = await page.evaluate(() => {
    const eq = document.querySelector('.tv-display');
    if (!eq) return null;
    eq.scrollIntoView({ block: 'center' });
    const er = eq.getBoundingClientRect();
    const bar = [...document.querySelectorAll('.tv-chgbar')].find((b) => { const r = b.getBoundingClientRect(); return r.top >= er.top - 4 && r.bottom <= er.bottom + 4; });
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  assert(!!eqBarPt, 'found margin diff bar beside display equation');
  await page.mouse.click(eqBarPt.x, eqBarPt.y);
  await sleep(150);
  assert(await page.evaluate(() => !!document.querySelector('.tv-chg-tip .tv-chg-revert')), 'clicking a margin bar opens the Revert popover');
  const eqRevPt = await page.$eval('.tv-chg-tip .tv-chg-revert', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(eqRevPt.x, eqRevPt.y);
  await sleep(150);
  assert(await page.evaluate(() => !window.__tv.view.state.doc.toString().includes('\\gamma_t')), 'reverting from the display equation margin bar restores the equation');

  // revertChange command reverts the change at the cursor after gotoChange
  await goto('Added paragraph one.', 0);
  await command('revertChange');
  await sleep(150);
  assert(await page.evaluate(() => !window.__tv.view.state.doc.toString().includes('Added paragraph one.')), 'revertChange command reverts the change under the cursor');

  // the raw source shows the same changes
  await change('significantly improves', 'is positively associated with');
  await page.evaluate(() => window.__tv.toggleSource());
  c = await ch();
  assert(c.ins.includes('is positively associated with') && c.del.includes('significantly improves') && c.mod.length === 0, 'in the raw source every change shows as text: ' + JSON.stringify(c.ins));
  await page.evaluate(() => window.__tv.toggleSource());

  // a commit: what is on the page is now what was committed
  await send(await page.evaluate(() => window.__tv.view.state.doc.toString()));
  c = await ch();
  assert(c.base && c.count === 0 && !c.ins.length && !c.del.length && !c.bars.length && !c.mod.length, 'after a commit nothing is marked');
  await change('The end.', 'The very end.');
  c = await ch();
  assert(c.count === 1 && c.ins.join('').trim() === 'very', 'and the next edit is the first change again: ' + JSON.stringify(c.ins));
  // deleting a whole \item before another \item renders as its own block above the kept item, with its own red bar
  await change('The very end.',
    '\\begin{itemize}\n' +
    '\\item \\textbf{Degree drift (Proposition 1):} Topology moments cancel classical measurement error under any social norm.\n' +
    '\\item \\textbf{Overidentification test:} Sample recentering shrinks the asymptotic score variance of modified 2SLS, so a network-clustered Hansen $J$ test ($J_4$) stays valid without first-step adjustment.\n' +
    '\\item \\textbf{Degree-fixed-effects remedy (Proposition 2):} Extending covariance-only GMM to stochastic networks removes first-order degree drift.\n' +
    '\\end{itemize}\n\nThe end.');
  await send(await page.evaluate(() => window.__tv.view.state.doc.toString()));
  await change('\\item \\textbf{Overidentification test:} Sample recentering shrinks the asymptotic score variance of modified 2SLS, so a network-clustered Hansen $J$ test ($J_4$) stays valid without first-step adjustment.\n', '');
  await away();
  c = await ch();
  const itemGeom = await page.evaluate(() => {
    const del = document.querySelector('del.tv-del.tv-del-block');
    const kept = [...document.querySelectorAll('.cm-line.tv-li-first')].find((el) => el.textContent.includes('Degree-fixed-effects remedy'));
    if (!del || !kept) return { ok: false, del: !!del, kept: !!kept };
    del.scrollIntoView({ block: 'center' });
    const dr = del.getBoundingClientRect();
    const kr = kept.getBoundingClientRect();
    const bullet = kept.querySelector('.tv-bullet');
    const strong = kept.querySelector('.tv-b');
    const br = bullet && bullet.getBoundingClientRect();
    const sr = strong && strong.getBoundingClientRect();
    const delBullet = del.querySelector('.tv-bullet');
    const dbr = delBullet && delBullet.getBoundingClientRect();
    const bar = [...document.querySelectorAll('.tv-chgbar-del')].find((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= dr.top - 4 && r.bottom <= dr.bottom + 4;
    });
    const barR = bar && bar.getBoundingClientRect();
    return {
      ok: true,
      separate: !kept.contains(del) && dr.bottom <= kr.top + 2,
      bulletSameRow: !!(br && sr && Math.abs(br.top - sr.top) < 8 && br.right <= sr.left + 2),
      bulletsAligned: !!(br && dbr && Math.abs(br.left - dbr.left) < 2),
      barOnlyOnDel: !!(barR && barR.bottom <= kr.top + 4),
      barChg: bar ? bar.dataset.barChg : null,
      barCenter: barR ? { x: barR.left + barR.width / 2, y: barR.top + barR.height / 2 } : null,
    };
  });
  await shot('changes-deleted-item');
  assert(itemGeom.ok && itemGeom.separate && itemGeom.bulletSameRow && itemGeom.bulletsAligned && itemGeom.barOnlyOnDel && itemGeom.barChg != null,
    'deleted \\item sits cleanly above kept \\item with aligned bullets, data-bar-chg, and red bar only on deleted block: ' + JSON.stringify(itemGeom));

  // Modify the line directly below the deleted \item and click its amber bar: Revert must revert ONLY the modified line.
  await change('removes first-order degree drift', 'eliminates first-order degree drift');
  await away();
  await page.evaluate(() => {
    const kept = [...document.querySelectorAll('.cm-line.tv-li-first')].find((el) => el.textContent.includes('Degree-fixed-effects remedy'));
    if (kept) kept.scrollIntoView({ block: 'center' });
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const modBarPt = await waitFor(() => page.evaluate(() => {
    const kept = [...document.querySelectorAll('.cm-line.tv-li-first')].find((el) => el.textContent.includes('Degree-fixed-effects remedy'));
    if (!kept) return null;
    const kr = kept.getBoundingClientRect();
    const bar = [...document.querySelectorAll('.tv-chgbar-mod')].find((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= kr.top - 4 && r.bottom <= kr.bottom + 4;
    });
    if (!bar) return null;
    const br = bar.getBoundingClientRect();
    return { x: br.left + br.width / 2, y: br.top + br.height / 2 };
  }), 3000);
  assert(!!modBarPt, 'amber margin bar shown on modified line below deleted \\item');
  if (modBarPt) {
    await page.mouse.click(modBarPt.x, modBarPt.y);
    await waitFor(() => page.$('.tv-chg-tip .tv-chg-revert'), 2000);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const modRevPt = await page.$eval('.tv-chg-tip .tv-chg-revert', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.click(modRevPt.x, modRevPt.y);
    await sleep(150);
    const afterModRev = await page.evaluate(() => window.__tv.view.state.doc.toString());
    assert(
      afterModRev.includes('removes first-order degree drift') && !afterModRev.includes('Overidentification test'),
      'clicking amber bar below deleted \\item reverts ONLY the modified line and leaves deleted \\item intact',
    );
  }

  // Re-locate the deleted-item red bar and click Revert to restore the deleted \item.
  await page.evaluate(() => {
    const del = document.querySelector('del.tv-del.tv-del-block');
    if (del) del.scrollIntoView({ block: 'center' });
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const redBarPt = await page.evaluate(() => {
    const del = document.querySelector('del.tv-del.tv-del-block');
    if (!del) return null;
    const dr = del.getBoundingClientRect();
    const bar = [...document.querySelectorAll('.tv-chgbar-del')].find((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= dr.top - 4 && r.bottom <= dr.bottom + 4;
    });
    if (!bar) return null;
    const br = bar.getBoundingClientRect();
    return { x: br.left + br.width / 2, y: br.top + br.height / 2, barChg: bar.dataset.barChg };
  });
  assert(!!(redBarPt && redBarPt.barChg != null), 'deleted-block red bar still has data-bar-chg after reverting sibling line');
  await page.mouse.click(redBarPt.x, redBarPt.y);
  await waitFor(() => page.$('.tv-chg-tip .tv-chg-revert'), 2000);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const itemRevPt = await page.$eval('.tv-chg-tip .tv-chg-revert', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(itemRevPt.x, itemRevPt.y);
  await sleep(150);
  assert(await page.evaluate(() => window.__tv.view.state.doc.toString().includes('Overidentification test')),
    'clicking Revert from the deleted-item margin bar restores the deleted \\item');

  // Inserting `[do we need bias ratio?]` directly after inline math `($c = 100$).` (no space) must highlight the entire bracketed note in green.
  const mathNoteBase = 'Table note with ($c = 100$).\n\nThe end.\n';
  await page.evaluate((txt) => {
    const v = window.__tv.view;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: txt }, selection: { anchor: 0 } });
  }, mathNoteBase);
  await send(mathNoteBase);
  await change('($c = 100$).', '($c = 100$).[do we need bias ratio?]');
  await away();
  const mathNoteIns = await page.evaluate(() => [...document.querySelectorAll('ins.tv-ins')].map((n) => n.textContent));
  assert(
    mathNoteIns.some((s) => s.includes('[do we need bias ratio?]')),
    'insertion immediately after ($c = 100$). highlights the entire [do ...] note in green: ' + JSON.stringify(mathNoteIns),
  );

  // Splitting a paragraph with a blank line while the following paragraph is also edited shows a paragraph split ¶ without deleting/reinserting the second sentence.
  const splitBase = 'First sentence here. Second sentence moves cleanly.\n\nFollowing paragraph stays below.\n\nThe end.\n';
  await page.evaluate((txt) => {
    const v = window.__tv.view;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: txt }, selection: { anchor: 0 } });
  }, splitBase);
  await send(splitBase);
  await page.evaluate(() => {
    const v = window.__tv.view;
    const next = 'First sentence here.\n\nSecond sentence moves cleanly.\n\nFollowing paragraph stays below[note].\n\nThe end.\n';
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: next }, selection: { anchor: 0 } });
  });
  await away();
  const splitCheck = await page.evaluate(() => ({
    breaks: document.querySelectorAll('ins.tv-ins-break').length,
    dels: [...document.querySelectorAll('del.tv-del')].map((n) => n.textContent),
    ins: [...document.querySelectorAll('ins.tv-ins:not(.tv-ins-break)')].map((n) => n.textContent),
  }));
  assert(
    splitCheck.breaks === 1 && splitCheck.dels.length === 0 && splitCheck.ins.join('') === '[note]',
    'paragraph split above edited neighbor renders one ¶ break with zero red deletions: ' + JSON.stringify(splitCheck),
  );

  await send(null);
  c = await ch();
  dl = await dualLines();
  assert(!c.base && !c.ins.length && !c.bars.length && !dl.hasCls && dl.olds.length === 0, 'turned off, the page and single line numbers are back as they were');
  assert((await state()).errors.length === 0, 'no script errors');
}
