// Renders examples/demo.tex in headless Chrome and checks what a reader would see.
export default async function (t) {
  const { page } = t;
  let s = await t.state();
  t.assert(s.math > 5 && s.mathErrors === 0, `math rendered without KaTeX errors (${s.math} formulas in view)`);
  t.assert(s.fontsLoaded > 0, 'KaTeX fonts loaded');
  t.assert(s.errors.length === 0, 'no script errors ' + s.errors.join('; '));
  t.assert(await page.$eval('.tv-title', (e) => e.textContent).catch(() => '') === 'Cournot Competition in One Page', 'title block rendered from the preamble');
  t.assert(await page.$('.tv-preamble'), 'preamble collapsed');
  t.assert((await page.$$eval('.tv-secnum', (els) => els.map((e) => e.textContent)))[0] === '1', 'section numbered');
  const cites = await page.$$eval('.tv-cite', (els) => els.map((e) => e.textContent));
  t.assert(cites.includes('Cournot (1838)') && cites.includes('Tirole (1988)'), 'citations resolved from \\bibitem: ' + cites.join(', '));

  await t.scrollTo('\\begin{proof}\nSumming', 'center');
  await t.sleep(200);
  const refs = await page.$$eval('.tv-ref', (els) => els.map((e) => e.textContent));
  t.assert(['(1)', '(2)', '(5)', '(6)'].every((r) => refs.includes(r)), 'equation references show live numbers: ' + refs.join(' '));
  // KaTeX puts all the tags of one align into a single element
  const tags = (await page.$$eval('.tv-display .tag', (els) => els.map((e) => e.textContent).join(' '))).replace(/[^()\d ]/g, '');
  t.assert(tags.includes('(4)(5)(6)'), 'align rows numbered: ' + tags);
  const heads = await page.$$eval('.tv-thm-head', (els) => els.map((e) => e.textContent.trim()));
  t.assert(heads.some((h) => h.startsWith('Proposition 1')) && heads.some((h) => h.startsWith('Proof')), 'theorem and proof headings: ' + heads.join(' | '));
  t.assert((await page.$$('.tv-bullet')).length >= 3, 'list items have bullets');

  await t.scrollTo('\\begin{table}', 'center');
  t.assert((await page.$$eval('.tv-table tr', (r) => r.length).catch(() => 0)) === 6, 'tabular rendered as a 6-row table');
  const fig = await t.waitFor(async () => (await t.state()).figures > 0, 15000);
  s = await t.state();
  t.assert(fig, 'PDF figure rendered ' + JSON.stringify(s.figureErrors));
  t.assert((await page.$eval('.tv-caption-label', (e) => e.textContent).catch(() => '')).startsWith('Table 1'), 'caption labelled');

  // editing: cursor inside a display equation shows its source plus a live preview
  await page.focus('.cm-content');
  await t.goto('\\BR(Q_{-i}) = \\max', 3);
  await t.sleep(150);
  t.assert((await page.$$('.tv-src-line')).length === 3 && await page.$('.tv-preview .katex'), 'display math under the cursor shows source and preview');

  // typing a new formula goes to the host document exactly as typed
  await t.goto('This is the model of', 0);
  await page.keyboard.type('Let $x^{2}$ be. ', { delay: 4 });
  await page.evaluate(() => window.__tv.flush());
  await t.sleep(400);
  s = await t.state();
  const host = await page.evaluate(() => window.__host.text);
  t.assert(host.includes('Let $x^{2}$ be. This is the model of'), 'typed text (with auto-closed $ and braces) reached the document');
  t.assert(!s.pending && host.length === s.textLen, 'editor and document in sync');

  // an external change is merged in
  await page.evaluate(() => window.__remote(0, 0, '% edited elsewhere\n'));
  await t.sleep(300);
  t.assert(await page.evaluate(() => window.__tv.view.state.doc.toString() === window.__host.text), 'external edit merged');

  // the title block: a click on the title goes to \title{…} in the preamble, not to \maketitle
  const clickOn = async (sel) => {
    const p = await page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    await page.mouse.click(p.x, p.y);
    await t.sleep(250);
  };
  const shown = () => page.$eval('.cm-content', (e) => e.innerText);
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await t.sleep(250);
  await clickOn('.tv-title');
  let src = await shown();
  t.assert(src.includes('\\title{Cournot Competition in One Page}') && !src.includes('\\maketitle'), 'a click on the title shows \\title{…}, not \\maketitle');
  t.assert(!src.includes('\\usepackage') && (await page.$eval('.tv-preamble', (e) => e.textContent)).startsWith('▸'), 'the rest of the preamble stays folded');
  await page.keyboard.type('On ', { delay: 5 });
  await t.sleep(250);
  t.assert(await page.$eval('.tv-title', (e) => e.textContent) === 'On Cournot Competition in One Page', 'typing there changes the title as drawn');
  await t.shot('demo-title');
  await clickOn('.tv-author');
  src = await shown();
  t.assert(src.includes('\\author{TeX Eye demo}') && !src.includes('\\title{'), 'a click on the authors shows \\author{…} instead');
  await page.keyboard.press('ArrowUp');
  await t.sleep(250);
  t.assert((await shown()).includes('\\usepackage'), 'moving on into the preamble opens all of it');
  await page.evaluate(() => window.__tv.flush());
  await t.sleep(400);
  t.assert(await page.evaluate(() => window.__host.text.includes('\\title{On Cournot') && window.__tv.view.state.doc.toString() === window.__host.text), 'the edited title reached the document');

  // unfolding the preamble and folding it again leaves the title block as it was
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await clickOn('.tv-title');
  await clickOn('.tv-preamble');
  t.assert((await shown()).includes('\\usepackage') && (await page.$eval('.tv-preamble', (e) => e.textContent)).startsWith('▾'), 'the preamble unfolds from its chip');
  await page.evaluate(() => { window.__tv.view.scrollDOM.scrollTop = 0; });
  await t.sleep(200);
  await clickOn('.tv-preamble');
  src = await shown();
  t.assert(!src.includes('\\usepackage') && !src.includes('\\maketitle') && !src.includes('\\title{') && await page.$('.tv-titleblock .tv-title'), 'folded again: no \\maketitle, the title block is there to click');
  await clickOn('.tv-title');
  t.assert((await shown()).includes('\\title{On Cournot'), 'and one click on the title opens \\title{…} again');

  // the cursor on \maketitle itself: the command, with the title block kept under it
  await t.goto('\\maketitle', 3);
  await t.sleep(250);
  t.assert((await shown()).includes('\\maketitle') && await page.$('.tv-titleblock.tv-preview .tv-title'), '\\maketitle under the cursor keeps the title block as a preview');
  await t.shot('demo-maketitle');
  await clickOn('.tv-titleblock.tv-preview .tv-title');
  src = await shown();
  t.assert(src.includes('\\title{On Cournot') && !src.includes('\\maketitle'), 'a click on the title in that preview opens \\title{…}');

  // autocomplete: typing \foot and pressing Enter inserts \footnote{} (never \\footnote{})
  await t.goto('This is the model of', 0);
  await page.keyboard.type('\\foot', { delay: 15 });
  const acOpen = await t.waitFor(() => page.evaluate(() => !!document.querySelector('.cm-tooltip-autocomplete')), 2000);
  t.assert(acOpen, 'autocomplete popup opens for \\foot');
  await t.shot('autocomplete');
  await page.keyboard.press('Enter');
  await t.sleep(150);
  const footCheck = await page.evaluate(() => {
    const v = window.__tv.view, txt = v.state.doc.toString(), head = v.state.selection.main.head;
    return { ok: txt.includes('\\footnote{}This is the model of') && !txt.includes('\\\\footnote{}'), inside: txt.slice(head - 1, head + 1) === '{}' };
  });
  t.assert(footCheck.ok && footCheck.inside, `\\foot + Enter inserts \\footnote{} with cursor inside {} (${JSON.stringify(footCheck)})`);

  // Overflowing horizontal scrollbars: wide display equation & wide editable table.
  const wideEqTerms = Array.from({ length: 40 }, (_, i) => `a_{${i + 1}}`).join(' + ');
  const wideEq = `\nPlain prose beside wide equation for selection checks.\n\\begin{equation}\n${wideEqTerms} = 0\n\\end{equation}\n`;
  await page.evaluate((eq) => {
    const v = window.__tv.view;
    const txt = v.state.doc.toString();
    const at = txt.lastIndexOf('\\end{document}');
    const neutral = txt.indexOf('This is the model of');
    v.dispatch({
      changes: { from: at, to: at, insert: eq },
      selection: { anchor: neutral },
    });
  }, wideEq);
  await t.scrollTo('a_{40}', 'center');
  await t.sleep(250);

  const findWideEq = () => page.evaluate(() => {
    const el = [...document.querySelectorAll('.tv-display:not(.tv-preview)')]
      .find((n) => n.scrollWidth > n.clientWidth && n.textContent.includes('40'));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    window.__wideEqEl = el;
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollLeft: el.scrollLeft,
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      bottom: r.bottom,
    };
  });
  let eqBox = await findWideEq();
  t.assert(eqBox && eqBox.scrollWidth > eqBox.clientWidth, `wide display equation overflows horizontally (${JSON.stringify(eqBox)})`);

  // (a) Horizontal wheel and scrollbar-bottom mousedown+scroll on .tv-display scroll without opening raw source.
  await page.mouse.move(eqBox.left + eqBox.width / 2, eqBox.top + eqBox.height / 2);
  await page.mouse.wheel({ deltaX: 140, deltaY: 0 });
  await t.waitFor(() => page.evaluate(() => (window.__wideEqEl?.scrollLeft || 0) > 0), 2000);
  const afterWheel = await page.evaluate(() => ({
    connected: !!window.__wideEqEl?.isConnected,
    scrollLeft: window.__wideEqEl?.scrollLeft ?? -1,
    hasSrc: [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('a_{40}')),
  }));
  t.assert(
    afterWheel.connected && afterWheel.scrollLeft > 0 && !afterWheel.hasSrc,
    `horizontal wheel scrolls overflowing .tv-display without opening raw source (${JSON.stringify(afterWheel)})`,
  );

  // Scrollbar-bottom mousedown + scroll + horizontal drag + mouseup must keep .tv-display mounted.
  eqBox = await findWideEq();
  await page.mouse.move(eqBox.left + 40, eqBox.bottom - 3);
  await page.mouse.down();
  await t.sleep(80);
  const midDown = await page.evaluate(() => ({
    connected: !!window.__wideEqEl?.isConnected,
    hasSrc: [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('a_{40}')),
  }));
  t.assert(midDown.connected && !midDown.hasSrc, `mousedown on overflowing .tv-display does not immediately reveal source (${JSON.stringify(midDown)})`);
  await page.evaluate(() => { window.__wideEqEl.scrollLeft += 100; });
  await page.mouse.move(eqBox.left + 120, eqBox.bottom - 3, { steps: 4 });
  await page.mouse.up();
  await t.sleep(150);
  const afterDrag = await page.evaluate(() => ({
    connected: !!window.__wideEqEl?.isConnected,
    scrollLeft: window.__wideEqEl?.scrollLeft ?? -1,
    hasSrc: [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('a_{40}')),
  }));
  t.assert(
    afterDrag.connected && afterDrag.scrollLeft > afterWheel.scrollLeft && !afterDrag.hasSrc,
    `scrollbar-bottom mousedown+scroll on .tv-display keeps formula rendered without opening source (${JSON.stringify(afterDrag)})`,
  );

  // Simulate Chromium native scrollbar drag (mousedown + scroll with NO DOM mouseup): moving mouse
  // and clicking normal prose must still fire selectionchange and move the editor cursor (guardSelection must not leak).
  eqBox = await findWideEq();
  const proseTarget = await page.evaluate((bx, by) => {
    const el = window.__wideEqEl;
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: bx, clientY: by }));
    el.scrollLeft += 30;
    window.__selChangeCount = 0;
    window.__onSelCheck = () => { window.__selChangeCount++; };
    document.addEventListener('selectionchange', window.__onSelCheck);
    const line = [...document.querySelectorAll('.cm-line')].find((n) => n.textContent.includes('Plain prose beside wide equation'));
    if (!line) return null;
    const r = line.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + r.height / 2 };
  }, eqBox.left + 40, eqBox.bottom - 3);
  t.assert(!!proseTarget, 'prose line beside wide equation is visible');
  await page.mouse.move(proseTarget.x, proseTarget.y, { steps: 3 });
  await page.mouse.click(proseTarget.x, proseTarget.y);
  await t.sleep(150);
  const afterProseClick = await page.evaluate(() => {
    document.removeEventListener('selectionchange', window.__onSelCheck);
    const v = window.__tv.view;
    const lineText = v.state.doc.lineAt(v.state.selection.main.head).text;
    return {
      selChanges: window.__selChangeCount,
      inProse: lineText.includes('Plain prose beside wide equation'),
      lineText,
    };
  });
  t.assert(
    afterProseClick.selChanges > 0 && afterProseClick.inProse,
    `after scrollbar mousedown+scroll without mouseup, moving/clicking prose fires selectionchange and places cursor (${JSON.stringify(afterProseClick)})`,
  );

  // Single-clicking the bottom scrollbar strip without scrolling (e.g. Windows 11 Fluent / macOS overlay
  // scrollbar thumb or arrow click) must NOT open raw source.
  eqBox = await findWideEq();
  await page.mouse.click(eqBox.left + 8, eqBox.bottom - 3);
  await t.sleep(150);
  const afterBarClick = await page.evaluate(() => ({
    connected: !!window.__wideEqEl?.isConnected,
    hasSrc: [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('a_{40}')),
  }));
  t.assert(
    afterBarClick.connected && !afterBarClick.hasSrc,
    `clicking bottom scrollbar strip without scrolling keeps formula rendered (${JSON.stringify(afterBarClick)})`,
  );

  // (b) Ordinary click on formula body opens raw source + .tv-display.tv-preview EVEN WHEN
  // prose text elsewhere in the editor has a non-collapsed DOM selection; typing updates
  // .tv-display.tv-preview in place via updateDOM while preserving scrollLeft.
  eqBox = await findWideEq();
  const bodyClickY = await page.evaluate(() => {
    const kd = window.__wideEqEl?.querySelector('.katex-display');
    const r = (kd || window.__wideEqEl).getBoundingClientRect();
    return r.top + r.height / 2;
  });
  const proseSelected = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((n) => n.textContent.includes('Plain prose beside wide equation'));
    if (!line || !line.firstChild) return false;
    const range = document.createRange();
    range.setStart(line.firstChild, 0);
    range.setEnd(line.firstChild, Math.min(11, line.firstChild.textContent.length));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return !sel.isCollapsed && sel.toString().length > 0;
  });
  t.assert(proseSelected, 'non-collapsed selection created in prose before clicking overflowing display math');
  await page.mouse.click(eqBox.left + eqBox.width / 2, bodyClickY);
  await t.sleep(200);
  const openedPreview = await page.evaluate(() => {
    const prev = document.querySelector('.tv-display.tv-preview');
    const hasSrc = [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('a_{40}'));
    return {
      hasSrc,
      hasPreview: !!prev,
      overflows: prev ? prev.scrollWidth > prev.clientWidth : false,
    };
  });
  t.assert(
    openedPreview.hasSrc && openedPreview.hasPreview && openedPreview.overflows,
    `clicking overflowing .tv-display with non-collapsed prose selection still opens raw source and preview (${JSON.stringify(openedPreview)})`,
  );

  // Position cursor inside the equation, scroll the preview horizontally, then type to verify in-place updateDOM.
  await t.goto('a_{40} = 0', 6);
  await t.sleep(100);
  const previewScrollBefore = await page.evaluate(() => {
    const prev = document.querySelector('.tv-display.tv-preview');
    window.__widePreviewEl = prev;
    prev.scrollLeft = 140;
    return prev.scrollLeft;
  });
  t.assert(previewScrollBefore > 0, `preview scrolled horizontally before typing (${previewScrollBefore})`);
  await page.keyboard.type(' + a_{41}', { delay: 5 });
  await t.sleep(200);
  const afterPreviewEdit = await page.evaluate(() => {
    const prev = document.querySelector('.tv-display.tv-preview');
    return {
      sameNode: prev === window.__widePreviewEl,
      scrollLeft: prev ? prev.scrollLeft : -1,
      has41: prev ? prev.textContent.includes('41') : false,
    };
  });
  t.assert(
    afterPreviewEdit.sameNode && afterPreviewEdit.scrollLeft === previewScrollBefore && afterPreviewEdit.has41,
    `typing updates .tv-display.tv-preview in place (same DOM node) and preserves scrollLeft (${JSON.stringify(afterPreviewEdit)})`,
  );

  // (c) Wide .tv-tablewrap.tv-editable scrolls horizontally without opening raw source or breaking.
  const wideCols = Array.from({ length: 12 }, (_, i) => `WideColumn${String(i + 1).padStart(2, '0')}`).join(' & ');
  const wideVals = Array.from({ length: 12 }, (_, i) => `LongCellValue${String(i + 1).padStart(2, '0')}`).join(' & ');
  const wideTable = `\n\\begin{tabular}{${'l'.repeat(12)}}\n${wideCols} \\\\\n${wideVals} \\\\\n\\end{tabular}\n`;
  await page.evaluate((tbl) => {
    const v = window.__tv.view;
    const txt = v.state.doc.toString();
    const at = txt.lastIndexOf('\\end{document}');
    const neutral = txt.indexOf('This is the model of');
    v.dispatch({
      changes: { from: at, to: at, insert: tbl },
      selection: { anchor: neutral },
    });
  }, wideTable);
  await t.scrollTo('WideColumn12', 'center');
  await t.sleep(250);

  const findWideTable = () => page.evaluate(() => {
    const el = [...document.querySelectorAll('.tv-tablewrap.tv-editable')]
      .find((n) => n.textContent.includes('WideColumn12'));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    window.__wideTableEl = el;
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollLeft: el.scrollLeft,
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      bottom: r.bottom,
    };
  });
  let tblBox = await findWideTable();
  t.assert(tblBox && tblBox.scrollWidth > tblBox.clientWidth, `wide .tv-tablewrap.tv-editable overflows horizontally (${JSON.stringify(tblBox)})`);

  await page.mouse.move(tblBox.left + tblBox.width / 2, tblBox.top + tblBox.height / 2);
  await page.mouse.wheel({ deltaX: 160, deltaY: 0 });
  await t.waitFor(() => page.evaluate(() => (window.__wideTableEl?.scrollLeft || 0) > 0), 2000);
  tblBox = await findWideTable();
  await page.mouse.move(tblBox.left + 30, tblBox.bottom - 2);
  await page.mouse.down();
  await page.evaluate(() => { window.__wideTableEl.scrollLeft += 80; });
  await page.mouse.move(tblBox.left + 100, tblBox.bottom - 2, { steps: 3 });
  await page.mouse.up();
  await t.sleep(150);
  const afterTableScroll = await page.evaluate(() => ({
    connected: !!window.__wideTableEl?.isConnected,
    scrollLeft: window.__wideTableEl?.scrollLeft ?? -1,
    hasSrc: [...document.querySelectorAll('.tv-src-line')].some((n) => n.textContent.includes('WideColumn12')),
    hasInput: !!document.querySelector('.tv-cell-input'),
  }));
  t.assert(
    afterTableScroll.connected && afterTableScroll.scrollLeft > 0 && !afterTableScroll.hasSrc && !afterTableScroll.hasInput,
    `wide .tv-tablewrap.tv-editable scrolls horizontally without opening raw source or cell editor (${JSON.stringify(afterTableScroll)})`,
  );

  // Clicking glued inline math `($x$)` reveals source.
  await page.evaluate(() => {
    const v = window.__tv.view, txt = v.state.doc.toString();
    const at = txt.lastIndexOf('\\end{document}');
    v.dispatch({
      changes: { from: at, to: at, insert: '\nGlued math ($x$) and escape probe .\n' },
      selection: { anchor: txt.indexOf('This is the model of') },
    });
  });
  await t.scrollTo('Glued math ($x$)', 'center');
  await t.sleep(200);
  const gluedPt = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('Glued math'));
    const math = line && line.querySelector('.tv-math');
    if (!math) return null;
    const r = math.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  t.assert(!!gluedPt, 'glued inline math ($x$) rendered');
  if (gluedPt) {
    await page.mouse.click(gluedPt.x, gluedPt.y);
    await t.sleep(150);
    const revealed = await page.evaluate(() => {
      const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('Glued math'));
      return line ? line.textContent : '';
    });
    t.assert(revealed.includes('($x$)'), `clicking glued inline math ($x$) reveals source (${JSON.stringify(revealed)})`);
  }

  // Typing `\$` does not auto-close to `\$$`.
  await t.goto('escape probe .', 'escape probe '.length);
  await t.sleep(100);
  await page.keyboard.type('\\$', { delay: 10 });
  await t.sleep(150);
  const escapedLine = await page.evaluate(() => {
    const txt = window.__tv.view.state.doc.toString();
    const i = txt.indexOf('escape probe ');
    return txt.slice(i, txt.indexOf('\n', i));
  });
  t.assert(escapedLine === 'escape probe \\$.', `typing \\$ does not produce \\$$ (${JSON.stringify(escapedLine)})`);

  // Dark-mode detection: vscode-dark -> dark; vscode-high-contrast + vscode-high-contrast-light -> light; vscode-high-contrast -> dark.
  const themeCheck = async (cls) => {
    await page.evaluate((c) => { document.body.className = c; }, cls);
    await t.sleep(80);
    return page.evaluate(() => ({
      cmDark: window.__tv.view.state.facet(window.__tv.view.constructor.darkTheme),
      scheme: getComputedStyle(document.body).colorScheme,
    }));
  };
  const tDark = await themeCheck('vscode-dark');
  const tHcLight = await themeCheck('vscode-high-contrast vscode-high-contrast-light');
  const tHcDark = await themeCheck('vscode-high-contrast');
  const tLight = await themeCheck('vscode-light');
  t.assert(
    tDark.cmDark && tDark.scheme === 'dark'
      && !tHcLight.cmDark && tHcLight.scheme !== 'dark'
      && tHcDark.cmDark && tHcDark.scheme === 'dark'
      && !tLight.cmDark && tLight.scheme !== 'dark',
    `dark-mode detection toggles cleanly (${JSON.stringify({ tDark, tHcLight, tHcDark, tLight })})`,
  );

  // Reference jump back/forth history: Ctrl+click ref -> floating pill, mapPos on edits,
  // pill click, Alt+ArrowRight, mouse side button 3, and dismiss.
  await t.scrollTo('\\begin{proof}\nSumming', 'center');
  await t.sleep(200);
  const refInfo = await page.evaluate(() => {
    const v = window.__tv.view;
    // Place caret far away (line 1) to verify origin uses the clicked ref, not an unrelated caret.
    v.dispatch({ selection: { anchor: 0 } });
    const el = [...document.querySelectorAll('.tv-ref')].find((e) => e.textContent === '(1)');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const pos = v.posAtDOM(el);
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      originLine: v.state.doc.lineAt(pos).number,
      barShownBefore: !!document.querySelector('.tv-jump-bar.tv-jump-show'),
    };
  });
  t.assert(refInfo && !refInfo.barShownBefore, `jump bar hidden before any Ctrl+click (${JSON.stringify(refInfo)})`);
  await page.keyboard.down('Control');
  await page.mouse.click(refInfo.x, refInfo.y);
  await page.keyboard.up('Control');
  await t.sleep(200);
  const afterJump = await page.evaluate(() => {
    const v = window.__tv.view;
    const bar = document.querySelector('.tv-jump-bar');
    const back = bar && bar.querySelector('[data-act="back"]');
    const fwd = bar && bar.querySelector('[data-act="fwd"]');
    return {
      shown: !!(bar && bar.classList.contains('tv-jump-show')),
      backText: back ? back.textContent : '',
      backDisabled: back ? back.disabled : true,
      fwdDisabled: fwd ? fwd.disabled : false,
      line: v.state.doc.lineAt(v.state.selection.main.head).number,
      lineText: v.state.doc.lineAt(v.state.selection.main.head).text,
    };
  });
  t.assert(
    afterJump.shown && afterJump.backText === `← L${refInfo.originLine}` && !afterJump.backDisabled && afterJump.fwdDisabled && afterJump.line !== refInfo.originLine,
    `Ctrl+click on (1) jumps to target and shows ← L${refInfo.originLine} (${JSON.stringify(afterJump)})`,
  );

  // Inserting a newline at doc start maps stored origin line forward by +1.
  await page.evaluate(() => {
    const v = window.__tv.view;
    v.dispatch({ changes: { from: 0, to: 0, insert: '% jump-shift\n' } });
  });
  await t.sleep(100);
  const shiftedLabel = await page.$eval('.tv-jump-bar [data-act="back"]', (e) => e.textContent);
  const expectedOriginLine = refInfo.originLine + 1;
  t.assert(shiftedLabel === `← L${expectedOriginLine}`, `jump history maps line across edits (${shiftedLabel})`);

  // Click ← button to jump back, then Alt+ArrowRight to go forward, then mouse Back button 3, then × dismiss.
  const backPt = await page.$eval('.tv-jump-bar [data-act="back"]', (e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(backPt.x, backPt.y);
  await t.sleep(200);
  const afterBack = await page.evaluate(() => {
    const v = window.__tv.view;
    return {
      line: v.state.doc.lineAt(v.state.selection.main.head).number,
      backDisabled: document.querySelector('.tv-jump-bar [data-act="back"]').disabled,
      fwdDisabled: document.querySelector('.tv-jump-bar [data-act="fwd"]').disabled,
    };
  });
  t.assert(
    afterBack.line === expectedOriginLine && afterBack.backDisabled && !afterBack.fwdDisabled,
    `clicking ← returns to L${expectedOriginLine} and enables → (${JSON.stringify(afterBack)})`,
  );

  await page.keyboard.down('Alt');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Alt');
  await t.sleep(150);
  const afterFwdKey = await page.evaluate(() => ({
    line: window.__tv.view.state.doc.lineAt(window.__tv.view.state.selection.main.head).number,
    jumpBack: window.__tv.debugState().jumpBack,
    jumpFwd: window.__tv.debugState().jumpFwd,
  }));
  t.assert(
    afterFwdKey.line !== expectedOriginLine && afterFwdKey.jumpBack === 1 && afterFwdKey.jumpFwd === 0,
    `Alt+ArrowRight jumps forward (${JSON.stringify(afterFwdKey)})`,
  );

  await page.evaluate(() => {
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 3 }));
  });
  await t.sleep(150);
  const afterMouseBack = await page.evaluate(() => window.__tv.view.state.doc.lineAt(window.__tv.view.state.selection.main.head).number);
  t.assert(afterMouseBack === expectedOriginLine, `mouse Back button (button 3) jumps back to L${expectedOriginLine} (got L${afterMouseBack})`);

  const dismissPt = await page.$eval('.tv-jump-bar [data-act="dismiss"]', (e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(dismissPt.x, dismissPt.y);
  await t.sleep(120);
  const afterDismiss = await page.evaluate(() => ({
    shown: !!document.querySelector('.tv-jump-bar.tv-jump-show'),
    jumpBack: window.__tv.debugState().jumpBack,
    jumpFwd: window.__tv.debugState().jumpFwd,
  }));
  t.assert(!afterDismiss.shown && afterDismiss.jumpBack === 0 && afterDismiss.jumpFwd === 0, `× dismisses jump bar (${JSON.stringify(afterDismiss)})`);

  // Margin column-width drag rails: drag wider, verify badge + persisted setMaxWidth, double-click Full <-> Default,
  // and verify responsive shrinking + rail auto-hide on narrow panes.
  const railBefore = await page.evaluate(() => {
    const rail = document.querySelector('.tv-width-rail-r');
    const r = rail ? rail.getBoundingClientRect() : null;
    const cw = document.querySelector('.cm-content').getBoundingClientRect().width;
    return {
      visible: !!(rail && getComputedStyle(rail).display !== 'none' && r && r.width > 0),
      x: r ? r.left + r.width / 2 : 0,
      y: r ? r.top + Math.min(200, r.height / 2) : 0,
      cw,
      maxWidth: window.__tv.debugState().maxWidth,
    };
  });
  t.assert(railBefore.visible && railBefore.maxWidth === 46, `right width rail visible at default 46rem (${JSON.stringify(railBefore)})`);

  await page.mouse.move(railBefore.x, railBefore.y);
  await page.mouse.down();
  await page.mouse.move(railBefore.x + 56, railBefore.y, { steps: 6 });
  await t.sleep(80);
  const midDrag = await page.evaluate(() => {
    const badge = document.querySelector('.tv-width-badge');
    return {
      badgeShown: !!(badge && badge.classList.contains('tv-badge-show')),
      badgeText: badge ? badge.textContent : '',
      cw: document.querySelector('.cm-content').getBoundingClientRect().width,
      maxWidth: window.__tv.debugState().maxWidth,
    };
  });
  await page.mouse.up();
  await t.sleep(120);
  const afterDragWidth = await page.evaluate(() => {
    const badge = document.querySelector('.tv-width-badge');
    const saved = window.__host.log.filter((m) => m.type === 'setMaxWidth').at(-1);
    return {
      badgeShown: !!(badge && badge.classList.contains('tv-badge-show')),
      maxWidth: window.__tv.debugState().maxWidth,
      saved,
    };
  });
  t.assert(
    midDrag.badgeShown && midDrag.cw > railBefore.cw + 40 && midDrag.maxWidth > 46
      && !afterDragWidth.badgeShown && afterDragWidth.saved && afterDragWidth.saved.maxWidth === afterDragWidth.maxWidth,
    `dragging margin rail widens column, shows live badge, and posts setMaxWidth (${JSON.stringify({ midDrag, afterDragWidth })})`,
  );

  // Double-click right rail toggles Full (200) <-> Default (46).
  const dblRail = async () => {
    const pt = await page.$eval('.tv-width-rail-r', (e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + Math.min(200, r.height / 2) };
    });
    await page.mouse.click(pt.x, pt.y, { count: 2 });
    await t.sleep(150);
    return page.evaluate(() => window.__tv.debugState().maxWidth);
  };
  const afterDbl1 = await dblRail();
  const afterDbl2 = await dblRail();
  t.assert(afterDbl1 === 200 && afterDbl2 === 46, `double-clicking rail toggles Full (200) <-> Default (46) (${afterDbl1} -> ${afterDbl2})`);

  // Narrow viewport (< 520px): content shrinks to fit pane and rails auto-hide.
  const origVp = page.viewport();
  await page.setViewport({ width: 460, height: 900, deviceScaleFactor: 1 });
  await t.sleep(200);
  const narrowCheck = await page.evaluate(() => ({
    cw: Math.round(document.querySelector('.cm-content').getBoundingClientRect().width),
    railDisplay: getComputedStyle(document.querySelector('.tv-width-rail-r')).display,
  }));
  await page.setViewport(origVp);
  await t.sleep(150);
  t.assert(narrowCheck.cw <= 460 && narrowCheck.railDisplay === 'none', `narrow pane shrinks content and hides width rails (${JSON.stringify(narrowCheck)})`);

  t.assert((await t.state()).errors.length === 0, 'no script errors after horizontal scroll, jump, and width tests');
}

