// Headless-Chrome verification for Markdown visual editing, math, tables, checkboxes,
// bold/italic shortcuts, autocomplete inside math, and live git diff + Revert.
export default async function (t) {
  await t.waitFor(async () => (await t.state()).figures > 0, 12000);
  const s = await t.state();
  t.assert(s.math >= 2, `math rendered (${s.math})`);
  t.assert(s.katex >= 4, `KaTeX rendered (${s.katex})`);
  t.assert(s.mathErrors === 0, `no math errors (${s.mathErrors})`);
  t.assert(s.figures === 1, `image figure rendered (${s.figures})`);

  const domCheck = await t.page.evaluate(() => ({
    frontmatter: document.querySelector('.tv-preamble')?.textContent || '',
    h1: document.querySelector('.cm-line.tv-h0')?.textContent || '',
    h2Count: document.querySelectorAll('.cm-line.tv-h1').length,
    tableRows: document.querySelectorAll('.tv-md-table tbody tr').length,
    checks: document.querySelectorAll('input.tv-md-check').length,
    codeLang: document.querySelector('.tv-md-code-lang')?.textContent || '',
    quote: document.querySelectorAll('.cm-line.tv-md-quote').length,
    hr: document.querySelectorAll('hr.tv-md-hr').length,
  }));
  t.assert(domCheck.frontmatter.includes('Frontmatter'), `frontmatter chip shown (${domCheck.frontmatter})`);
  t.assert(domCheck.h1.includes('Empirical Notes'), `H1 rendered (${domCheck.h1})`);
  t.assert(domCheck.h2Count >= 2, `H2 headings rendered (${domCheck.h2Count})`);
  t.assert(domCheck.tableRows === 2, `GFM table rows rendered (${domCheck.tableRows})`);
  t.assert(domCheck.checks === 2, `task checkboxes rendered (${domCheck.checks})`);
  t.assert(domCheck.codeLang === 'python', `code block language shown (${domCheck.codeLang})`);
  t.assert(domCheck.quote >= 1, `blockquote styled (${domCheck.quote})`);
  t.assert(domCheck.hr === 1, `horizontal rule rendered (${domCheck.hr})`);

  await t.shot('markdown-light');

  // Toggle first checkbox directly from the rendered UI.
  await t.page.evaluate(() => {
    const cb = document.querySelector('input.tv-md-check');
    cb.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  });
  await t.sleep(150);
  const toggled = await t.page.evaluate(() => window.__tv.view.state.doc.toString().includes('- [x] Review'));
  t.assert(toggled, 'clicking task checkbox toggles [ ] to [x] in source');

  // Undo checkbox edit and turn on git changes with a small edit to verify diff + Revert rendering.
  await t.page.evaluate(() => {
    const v = window.__tv.view;
    const orig = v.state.doc.toString().replace('- [x] Review', '- [ ] Review');
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: orig } });
  });
  await t.sleep(100);
  await t.page.evaluate(() => {
    const v = window.__tv.view;
    const base = v.state.doc.toString();
    window.postMessage({ type: 'diffBase', text: base }, '*');
  });
  await t.sleep(100);
  await t.page.evaluate(() => {
    const v = window.__tv.view;
    const txt = v.state.doc.toString();
    const at = txt.indexOf('naturally');
    const neutral = txt.indexOf('Empirical Notes');
    v.dispatch({ changes: { from: at, to: at + 9, insert: 'cleanly' }, selection: { anchor: neutral } });
  });
  await t.sleep(200);
  const chg = (await t.state()).changes;
  t.assert(chg.count >= 1 && chg.del.some((d) => d.includes('naturally')) && chg.ins.some((i) => i.includes('cleanly')), `Markdown git diff marks change (${JSON.stringify(chg)})`);

  // Trigger Revert popover over the added word and capture screenshot.
  await t.page.evaluate(() => {
    const ins = document.querySelector('ins.tv-ins[data-chg]');
    const r = ins.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4 };
    ins.dispatchEvent(new MouseEvent('mousemove', opts));
    ins.dispatchEvent(new MouseEvent('mouseover', opts));
  });
  const tipShown = await t.waitFor(() => t.page.evaluate(() => !!document.querySelector('.tv-chg-tip')), 2000);
  t.assert(tipShown, 'Revert popover opens on Markdown diff hover');
  await t.shot('markdown-changes');

  // Click Revert button and verify source returns to 'naturally'.
  await t.page.evaluate(() => {
    const btn = document.querySelector('.tv-chg-revert');
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  });
  await t.sleep(150);
  const reverted = await t.page.evaluate(() => window.__tv.view.state.doc.toString().includes('naturally'));
  t.assert(reverted, 'Revert restores Markdown diff back to original text');

  // Test autocomplete inside Markdown inline math: \fra + Enter -> \frac{}{}.
  await t.page.evaluate(() => {
    const v = window.__tv.view;
    const at = v.state.doc.toString().indexOf('$\\hat{\\beta}');
    v.dispatch({ selection: { anchor: at + 1 }, effects: v.constructor.scrollIntoView(at, { y: 'center' }) });
    v.focus();
  });
  await t.page.keyboard.type('\\fra');
  const acOpen = await t.waitFor(() => t.page.evaluate(() => !!document.querySelector('.cm-tooltip-autocomplete')), 2000);
  t.assert(acOpen, 'Markdown math autocomplete popup opens');
  await t.page.keyboard.press('Enter');
  await t.sleep(100);
  const afterAc = await t.page.evaluate(() => window.__tv.view.state.doc.toString());
  t.assert(afterAc.includes('$\\frac{}{}\\hat{\\beta}') && !afterAc.includes('$\\\\frac'), 'Markdown math autocomplete inserts single-backslash \\frac{}{}');

  // Cell-editable Markdown GFM table end-to-end.
  await t.scrollTo('## Summary Table', 'center');
  await t.sleep(150);

  const mdTableInfo = await t.page.evaluate(() => {
    const wrap = document.querySelector('.tv-tablewrap.tv-editable');
    if (!wrap) return null;
    const ths = wrap.querySelectorAll('th[data-c]');
    const tds = wrap.querySelectorAll('td[data-c]');
    const srcBtn = wrap.querySelector('[data-act="source"]');
    return {
      editable: true,
      thCount: ths.length,
      tdCount: tds.length,
      srcBtnText: srcBtn ? srcBtn.textContent.trim() : null,
    };
  });
  t.assert(
    mdTableInfo && mdTableInfo.editable && mdTableInfo.thCount === 3 && mdTableInfo.tdCount === 6 && mdTableInfo.srcBtnText === '</>',
    `Markdown table is cell-editable with th/td data-c and </> button (${JSON.stringify(mdTableInfo)})`,
  );

  const clickCell = async (sel, matchText) => {
    const box = await t.page.evaluate((sel, matchText) => {
      const el = [...document.querySelectorAll(`.tv-tablewrap.tv-editable ${sel}`)].find((n) => n.textContent.includes(matchText));
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, matchText);
    if (!box) throw new Error(`cell not found: ${sel} "${matchText}"`);
    await t.page.mouse.click(box.x, box.y);
    await t.sleep(150);
  };

  // Click a header cell, edit it, press Tab to step to the next header cell, confirm commit updated source.
  await clickCell('th[data-c]', 'Group');
  const h0Val = await t.page.$eval('.tv-cell-input', (e) => e.value).catch(() => null);
  t.assert(h0Val === 'Group', `header cell opened for editing (${JSON.stringify(h0Val)})`);
  await t.page.keyboard.type('Arm');
  await t.page.keyboard.press('Tab');
  await t.sleep(200);
  const afterHeadTab = await t.page.evaluate(() => ({
    doc: window.__tv.view.state.doc.toString(),
    nextVal: document.querySelector('.tv-cell-input')?.value ?? null,
  }));
  t.assert(afterHeadTab.doc.includes('| Arm | Estimate | p-value |'), 'header cell edit committed to Markdown source');
  t.assert(afterHeadTab.nextVal === 'Estimate', `Tab stepped to next header cell (${JSON.stringify(afterHeadTab.nextVal)})`);
  await t.page.keyboard.press('Escape');
  await t.sleep(100);

  // Click a body cell, type text with a pipe (a|b), press Enter -> source has a\|b and DOM shows a|b.
  await clickCell('td[data-c]', '0.004');
  await t.page.keyboard.type('a|b');
  await t.page.keyboard.press('Enter');
  await t.sleep(200);
  await t.page.keyboard.press('Escape');
  await t.sleep(100);
  const afterPipe = await t.page.evaluate(() => ({
    doc: window.__tv.view.state.doc.toString(),
    cells: [...document.querySelectorAll('.tv-tablewrap.tv-editable td[data-c]')].map((n) => n.textContent.trim()),
  }));
  t.assert(afterPipe.doc.includes('a\\|b'), 'body cell pipe escaped to a\\|b in Markdown source');
  t.assert(afterPipe.cells.includes('a|b'), `rendered body cell displays unescaped a|b (${JSON.stringify(afterPipe.cells)})`);

  // Click a body cell and press Ctrl+Enter -> adds a new row below in source & DOM, type into it, press Enter.
  await clickCell('td[data-c]', 'Control');
  await t.page.keyboard.down('Control');
  await t.page.keyboard.press('Enter');
  await t.page.keyboard.up('Control');
  await t.sleep(200);
  const afterAddRow = await t.page.evaluate(() => ({
    rows: document.querySelectorAll('.tv-tablewrap.tv-editable tbody tr').length,
    openVal: document.querySelector('.tv-cell-input')?.value ?? null,
  }));
  t.assert(afterAddRow.rows === 3 && afterAddRow.openVal === '', `Ctrl+Enter added new row and opened first cell (${JSON.stringify(afterAddRow)})`);
  await t.page.keyboard.type('Placebo');
  await t.page.keyboard.press('Enter');
  await t.sleep(200);
  const afterNewRowCommit = await t.page.evaluate(() => ({
    doc: window.__tv.view.state.doc.toString(),
    rows: document.querySelectorAll('.tv-tablewrap.tv-editable tbody tr').length,
    lastRowFirst: document.querySelectorAll('.tv-tablewrap.tv-editable tbody tr')[2]?.cells[0]?.textContent.trim() || '',
  }));
  t.assert(
    afterNewRowCommit.rows === 3 && afterNewRowCommit.lastRowFirst === 'Placebo' && afterNewRowCommit.doc.includes('| Placebo |'),
    `new Markdown table row committed to source & DOM (${JSON.stringify({ rows: afterNewRowCommit.rows, last: afterNewRowCommit.lastRowFirst })})`,
  );

  // Hover the table so the </> tool button is crisp and capture screenshot.
  const wrapBox = await t.page.evaluate(() => {
    const w = document.querySelector('.tv-tablewrap.tv-editable');
    w.scrollIntoView({ block: 'center' });
    const r = w.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await t.page.mouse.move(wrapBox.x, wrapBox.y);
  await t.shot('markdown-table-edit');

  // Click </> ([data-act="source"]) -> raw Markdown pipe source lines and live preview appear.
  const srcBtnBox = await t.page.evaluate(() => {
    const b = document.querySelector('.tv-tablewrap.tv-editable [data-act="source"]');
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await t.page.mouse.click(srcBtnBox.x, srcBtnBox.y);
  await t.sleep(200);
  const srcView = await t.page.evaluate(() => ({
    srcLines: [...document.querySelectorAll('.tv-src-line')].map((n) => {
      const c = n.cloneNode(true);
      c.querySelectorAll('del.tv-del').forEach((d) => d.remove());
      return c.textContent;
    }),
    hasPreview: !!document.querySelector('.tv-tablewrap.tv-preview .tv-md-table'),
    previewRows: document.querySelectorAll('.tv-tablewrap.tv-preview tbody tr').length,
  }));
  t.assert(
    srcView.srcLines.length === 5 &&
      srcView.srcLines.some((l) => l.includes('| Arm | Estimate | p-value |')) &&
      srcView.srcLines.some((l) => l.includes('a\\|b')) &&
      srcView.srcLines.some((l) => l.includes('| Placebo |')),
    `clicking </> reveals raw Markdown pipe source lines (${JSON.stringify(srcView.srcLines)})`,
  );
  t.assert(srcView.hasPreview && srcView.previewRows === 3, `clicking </> shows live .tv-tablewrap.tv-preview (${JSON.stringify({ hasPreview: srcView.hasPreview, previewRows: srcView.previewRows })})`);
}

