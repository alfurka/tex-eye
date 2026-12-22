# TODO

## Next version

- [ ] **Horizontal scrollbar on wide display equations / tables opens raw source**
  - **Symptom:** Clicking or dragging the horizontal scrollbar (`overflow-x: auto`) on a wide rendered display equation (`.tv-display`) or non-editable table (`.tv-tablewrap`, e.g. Markdown GFM tables) places the editor cursor inside the block and immediately expands it to raw source instead of scrolling.
  - **Cause:** Both use `HtmlWidget` (`src/webview/decorate.js`), whose `ignoreEvent()` unconditionally returns `false`. CodeMirror therefore handles `mousedown` on the widget's native scrollbar track/thumb and moves the selection into the replaced range. (Editable LaTeX `TableWidget` is unaffected because its `ignoreEvent()` returns `true`.)
  - **Fix direction:** Do **not** rely solely on `e.clientY - rect.top > el.clientHeight`, because macOS "When scrolling" overlay scrollbars occupy 0 px of layout space (`clientHeight === offsetHeight`). Instead, when an `HtmlWidget` overflows horizontally (`el.scrollWidth > el.clientWidth`), ignore `mousedown` in `ignoreEvent(e)` so CodeMirror never steals classic or overlay scrollbar drags, and move the cursor into the block on `click` only when `el.scrollLeft` did not change since `mousedown` and `e.clientY - rect.top < el.clientHeight` (Blink suppresses `click` on scrollbar captures; non-overflowing widgets stay untouched). Can also verify overlay scrollbars in Linux headless Chrome via `--enable-features=OverlayScrollbar`.
