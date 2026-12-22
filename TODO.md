# TODO

## Next version

- [ ] **Horizontal scrollbar on wide display equations / tables opens raw source**
  - **Symptom:** Clicking or dragging the horizontal scrollbar (`overflow-x: auto`) on a wide rendered display equation (`.tv-display`) or non-editable table (`.tv-tablewrap`, e.g. Markdown GFM tables) places the editor cursor inside the block and immediately expands it to raw source instead of scrolling.
  - **Cause:** Both use `HtmlWidget` (`src/webview/decorate.js`), whose `ignoreEvent()` unconditionally returns `false`. CodeMirror therefore handles `mousedown` on the widget's native scrollbar track/thumb and moves the selection into the replaced range. (Editable LaTeX `TableWidget` is unaffected because its `ignoreEvent()` returns `true`.)
  - **Fix direction:** In `HtmlWidget.ignoreEvent(e)` (or on scrollable block widgets), ignore pointer/mouse events that hit the horizontal scrollbar area (`el.scrollWidth > el.clientWidth` and `e.clientY - el.getBoundingClientRect().top > el.clientHeight`, plus `wheel`/`scroll` if needed) so users can drag or click the scrollbar without moving the cursor into the formula/table.
