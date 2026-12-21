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
}
