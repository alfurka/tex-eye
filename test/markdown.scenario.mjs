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
    const wrap = document.querySelector('.tv-tablewrap.tv-md-wrap.tv-editable');
    if (!wrap) return null;
    const ths = wrap.querySelectorAll('th[data-c]');
    const tds = wrap.querySelectorAll('td[data-c]');
    const srcBtn = wrap.querySelector('[data-act="source"]');
    return {
      editable: true,
      thCount: ths.length,
      tdCount: tds.length,
      srcBtnText: srcBtn ? srcBtn.textContent.trim() : null,
      scrollHeight: wrap.scrollHeight,
      clientHeight: wrap.clientHeight,
    };
  });
  t.assert(
    mdTableInfo && mdTableInfo.editable && mdTableInfo.thCount === 3 && mdTableInfo.tdCount === 6 && mdTableInfo.srcBtnText === '</>',
    `Markdown table is cell-editable with th/td data-c and </> button (${JSON.stringify(mdTableInfo)})`,
  );
  t.assert(
    mdTableInfo && mdTableInfo.scrollHeight <= mdTableInfo.clientHeight + 1,
    `no spurious vertical scrollbar on .tv-tablewrap.tv-md-wrap before hover (${JSON.stringify({ sh: mdTableInfo?.scrollHeight, ch: mdTableInfo?.clientHeight })})`,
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

  // Move cursor out of raw source so the Markdown table re-renders as .tv-tablewrap.tv-md-wrap.
  await t.goto('## Summary Table', 0, 'center');
  await t.sleep(200);

  const hoverMdCell = async (sel, idx = 0) => {
    const box = await t.page.evaluate((sel, idx) => {
      const wrap = document.querySelector('.tv-tablewrap.tv-md-wrap');
      if (!wrap) return null;
      wrap.scrollIntoView({ block: 'center' });
      const el = wrap.querySelectorAll(sel)[idx];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, idx);
    if (!box) throw new Error(`md table cell not found: ${sel}[${idx}]`);
    await t.page.mouse.move(box.x, box.y);
    await t.sleep(150);
    return box;
  };

  const clickPillBtn = async (pillSel, act) => {
    const box = await t.page.evaluate((pillSel, act) => {
      const btn = document.querySelector(`.tv-tablewrap.tv-md-wrap ${pillSel} button[data-act="${act}"]`);
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: btn.disabled };
    }, pillSel, act);
    if (!box) throw new Error(`pill button not found: ${pillSel} [data-act="${act}"]`);
    if (box.disabled) throw new Error(`pill button unexpectedly disabled: ${pillSel} [data-act="${act}"]`);
    await t.page.mouse.click(box.x, box.y);
    await t.sleep(200);
  };

  // Hover rightmost header cell -> col pill appears above it and stays clear of </> (.tv-table-tools).
  await hoverMdCell('th[data-c]', 2);
  const colPillGeom = await t.page.evaluate(() => {
    const wrap = document.querySelector('.tv-tablewrap.tv-md-wrap');
    const th = wrap?.querySelectorAll('th[data-c]')[2];
    const pill = wrap?.querySelector('.tv-tbl-col-pill.tv-pill-show');
    const tools = wrap?.querySelector('.tv-table-tools');
    if (!th || !pill || !tools) return null;
    const pr = pill.getBoundingClientRect(), thr = th.getBoundingClientRect(), tr = tools.getBoundingClientRect();
    const overlapsTools = pr.right > tr.left && pr.left < tr.right && pr.bottom > tr.top && pr.top < tr.bottom;
    return { above: pr.bottom <= thr.top + 2, overlapsTools, pr, thr, tr };
  });
  t.assert(
    colPillGeom && colPillGeom.above && !colPillGeom.overlapsTools,
    `col pill appears above header cell without overlapping </> (${JSON.stringify(colPillGeom)})`,
  );

  // Hover leftmost body cell -> row pill appears to the left and does NOT overlap cell text.
  await hoverMdCell('tbody tr td:first-child', 1);
  const rowPillGeom = await t.page.evaluate(() => {
    const wrap = document.querySelector('.tv-tablewrap.tv-md-wrap');
    const td = wrap?.querySelectorAll('tbody tr td:first-child')[1];
    const pill = wrap?.querySelector('.tv-tbl-row-pill.tv-pill-show');
    if (!td || !pill) return null;
    const pr = pill.getBoundingClientRect(), tdr = td.getBoundingClientRect();
    return { leftOfCell: pr.right <= tdr.left + 1, pr, tdr };
  });
  t.assert(
    rowPillGeom && rowPillGeom.leftOfCell,
    `row pill appears to the left of body cell without overlapping text (${JSON.stringify(rowPillGeom)})`,
  );

  // Focus a clean leftmost body cell so both col and row pills are visible, then capture screenshot.
  await clickCell('td[data-c]', 'Control');
  const bothPills = await t.page.evaluate(() => ({
    colShown: !!document.querySelector('.tv-tablewrap.tv-md-wrap .tv-tbl-col-pill.tv-pill-show'),
    rowShown: !!document.querySelector('.tv-tablewrap.tv-md-wrap .tv-tbl-row-pill.tv-pill-show'),
  }));
  t.assert(bothPills.colShown && bothPills.rowShown, `both col and row pills shown while editing body cell (${JSON.stringify(bothPills)})`);
  await t.shot('markdown-table-pills');

  // Leave unsaved text in .tv-cell-input and click +↓ directly -> unsaved edit must commit BEFORE row insert.
  await t.page.keyboard.type('Control-Edited');
  await clickPillBtn('.tv-tbl-row-pill', 'add-row-below');
  const afterUnsavedRowAdd = await t.page.evaluate(() => {
    const rows = [...document.querySelectorAll('.tv-tablewrap.tv-md-wrap tbody tr')];
    return {
      rowCount: rows.length,
      docHasEdit: window.__tv.view.state.doc.toString().includes('| Control-Edited |'),
      row1Text: rows[1]?.cells[0]?.textContent.trim() || '',
      openVal: document.querySelector('.tv-cell-input')?.value ?? null,
    };
  });
  t.assert(
    afterUnsavedRowAdd.rowCount === 4 && afterUnsavedRowAdd.docHasEdit && afterUnsavedRowAdd.row1Text === 'Control-Edited' && afterUnsavedRowAdd.openVal === '',
    `clicking +↓ commits unsaved cell edit before inserting row (${JSON.stringify(afterUnsavedRowAdd)})`,
  );
  await t.page.keyboard.press('Escape');
  await t.sleep(100);

  // Click +→ on header col 1, type header text, commit; then click × to delete that column cleanly.
  await hoverMdCell('th[data-c]', 1);
  await clickPillBtn('.tv-tbl-col-pill', 'add-col-right');
  const afterColAddOpen = await t.page.evaluate(() => ({
    thCount: document.querySelectorAll('.tv-tablewrap.tv-md-wrap th[data-c]').length,
    openVal: document.querySelector('.tv-cell-input')?.value ?? null,
  }));
  t.assert(
    afterColAddOpen.thCount === 4 && afterColAddOpen.openVal === '',
    `+→ inserts new column and opens new header cell (${JSON.stringify(afterColAddOpen)})`,
  );
  await t.page.keyboard.type('SE');
  await t.page.keyboard.press('Enter');
  await t.sleep(150);
  await t.page.keyboard.press('Escape');
  await t.sleep(100);
  const afterColCommit = await t.page.evaluate(() => window.__tv.view.state.doc.toString());
  t.assert(afterColCommit.includes('| Arm | Estimate | SE | p-value |'), 'typed header committed into new column');

  await hoverMdCell('th[data-c]', 2);
  await clickPillBtn('.tv-tbl-col-pill', 'del-col');
  const afterColDel = await t.page.evaluate(() => ({
    thCount: document.querySelectorAll('.tv-tablewrap.tv-md-wrap th[data-c]').length,
    doc: window.__tv.view.state.doc.toString(),
  }));
  t.assert(
    afterColDel.thCount === 3 && afterColDel.doc.includes('| Arm | Estimate | p-value |') && !afterColDel.doc.includes('| SE |'),
    `× deletes column cleanly (${JSON.stringify({ thCount: afterColDel.thCount })})`,
  );

  // Delete all body rows down to header-only (0 body rows), hover header col 0 -> only +↓ enabled; click +↓ to restore a row.
  for (let i = 0; i < 4; i++) {
    await hoverMdCell('tbody tr td:first-child', 0);
    await clickPillBtn('.tv-tbl-row-pill', 'del-row');
  }
  const zeroRows = await t.page.evaluate(() => document.querySelectorAll('.tv-tablewrap.tv-md-wrap tbody tr').length);
  t.assert(zeroRows === 0, `deleted all body rows down to header-only table (${zeroRows})`);

  await hoverMdCell('th[data-c]', 0);
  const headerOnlyRowPill = await t.page.evaluate(() => {
    const pill = document.querySelector('.tv-tablewrap.tv-md-wrap .tv-tbl-row-pill.tv-pill-show');
    if (!pill) return null;
    return {
      aboveDisabled: !!pill.querySelector('button[data-act="add-row-above"]')?.disabled,
      delDisabled: !!pill.querySelector('button[data-act="del-row"]')?.disabled,
      belowDisabled: !!pill.querySelector('button[data-act="add-row-below"]')?.disabled,
    };
  });
  t.assert(
    headerOnlyRowPill && headerOnlyRowPill.aboveDisabled && headerOnlyRowPill.delDisabled && !headerOnlyRowPill.belowDisabled,
    `header-only table shows row pill with only +↓ enabled (${JSON.stringify(headerOnlyRowPill)})`,
  );
  await clickPillBtn('.tv-tbl-row-pill', 'add-row-below');
  const restoredRow = await t.page.evaluate(() => ({
    rows: document.querySelectorAll('.tv-tablewrap.tv-md-wrap tbody tr').length,
    openVal: document.querySelector('.tv-cell-input')?.value ?? null,
  }));
  t.assert(restoredRow.rows === 1 && restoredRow.openVal === '', `+↓ restores a body row on header-only table (${JSON.stringify(restoredRow)})`);
  await t.page.keyboard.press('Escape');
  await t.sleep(100);

  // Delete columns down to 1 column -> verify col × becomes disabled.
  for (let i = 0; i < 2; i++) {
    await hoverMdCell('th[data-c]', 0);
    await clickPillBtn('.tv-tbl-col-pill', 'del-col');
  }
  await hoverMdCell('th[data-c]', 0);
  const oneColState = await t.page.evaluate(() => ({
    thCount: document.querySelectorAll('.tv-tablewrap.tv-md-wrap th[data-c]').length,
    delDisabled: !!document.querySelector('.tv-tablewrap.tv-md-wrap .tv-tbl-col-pill.tv-pill-show button[data-act="del-col"]')?.disabled,
  }));
  t.assert(
    oneColState.thCount === 1 && oneColState.delDisabled,
    `col × becomes disabled when 1 column remains (${JSON.stringify(oneColState)})`,
  );

  // Top heavy border renders on <th> cells (not only <td>).
  const thBorderTop = await t.page.evaluate(() => {
    const th = document.querySelector('.tv-tablewrap.tv-md-wrap th');
    if (!th) return null;
    const cs = getComputedStyle(th);
    return { style: cs.borderTopStyle, width: parseFloat(cs.borderTopWidth) };
  });
  t.assert(thBorderTop && thBorderTop.style === 'solid' && thBorderTop.width >= 1, `top heavy border renders on <th> (${JSON.stringify(thBorderTop)})`);

  // **$x$** and [$x$](https://example.com) render cleanly without leaking `*` or `(https://...)`.
  const mdMod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await t.page.evaluate(() => {
    const v = window.__tv.view;
    const end = v.state.doc.length;
    v.dispatch({
      changes: { from: end, to: end, insert: '\n\nMath emphasis **$x$** and math link [$x$](https://example.com) here.\n\n**bold**\n\nColA | ColB\n--- | ---\n1 | 2\n' },
      selection: { anchor: 0 },
    });
  });
  await t.scrollTo('Math emphasis', 'center');
  await t.sleep(200);
  const mathWrap = await t.page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('Math emphasis'));
    if (!line) return null;
    return {
      text: line.textContent,
      boldKatex: !!line.querySelector('.tv-b .katex'),
      linkKatex: !!line.querySelector('.tv-link .katex'),
      leaksStar: line.textContent.includes('*'),
      leaksUrl: line.textContent.includes('https://example.com'),
    };
  });
  t.assert(
    mathWrap && mathWrap.boldKatex && mathWrap.linkKatex && !mathWrap.leaksStar && !mathWrap.leaksUrl,
    `**$x$** and [$x$](https://example.com) render cleanly without leaking delimiters (${JSON.stringify(mathWrap)})`,
  );

  // Mod-i on **bold** produces ***bold***.
  await t.page.evaluate(() => {
    const v = window.__tv.view, txt = v.state.doc.toString();
    const at = txt.lastIndexOf('**bold**') + 2;
    v.dispatch({ selection: { anchor: at, head: at + 4 } });
    v.focus();
  });
  await t.page.keyboard.down(mdMod);
  await t.page.keyboard.press('i');
  await t.page.keyboard.up(mdMod);
  await t.sleep(150);
  const boldItalicDoc = await t.page.evaluate(() => window.__tv.view.state.doc.toString());
  t.assert(boldItalicDoc.includes('***bold***'), 'Mod-i on **bold** produces ***bold***');

  // Clearing an edge header cell of a pipe-less table preserves column count.
  await t.scrollTo('ColA | ColB', 'center');
  await t.sleep(200);
  await clickCell('th[data-c]', 'ColA');
  await t.page.keyboard.down(mdMod);
  await t.page.keyboard.press('a');
  await t.page.keyboard.up(mdMod);
  await t.page.keyboard.press('Backspace');
  await t.page.keyboard.press('Enter');
  await t.sleep(200);
  await t.page.keyboard.press('Escape');
  await t.sleep(100);
  const bareCols = await t.page.evaluate(() => {
    const wraps = [...document.querySelectorAll('.tv-tablewrap.tv-md-wrap')];
    const last = wraps.at(-1);
    return {
      thCount: last ? last.querySelectorAll('th[data-c]').length : 0,
      headers: last ? [...last.querySelectorAll('th[data-c]')].map((el) => el.textContent.trim()) : [],
    };
  });
  t.assert(
    bareCols.thCount === 2 && bareCols.headers[0] === '' && bareCols.headers[1] === 'ColB',
    `clearing edge header cell of pipe-less table preserves 2 columns (${JSON.stringify(bareCols)})`,
  );
}

