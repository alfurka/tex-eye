# TODO

## Next version

- [ ] **Markdown table row/column controls (hover/focus pills)**
  - **UX:** Keep `</>` alone in the top-right corner. Hovering a header cell `(0, c)` (or editing any cell in col `c`) shows a compact column pill `[+← | × | +→]` above `(0, c)` (`×` disabled when `cols === 1`). Hovering a leftmost body cell `(r, 0)` for `r >= 1` (or editing any cell in row `r`) shows a compact row pill `[+↑ | × | +↓]` beside `(r, 0)` (no row pill on header `r = 0`, avoiding any `(0, 0)` corner clash).
  - **Implementation notes:**
    - Pure atomic table mutations in `src/webview/markdown.js` (single CM6 transaction for 1-step undo): insert/delete row (single-line diff, protecting header/separator), insert/delete column via `splitCellsRaw` (honoring escaped `\|`, pipes in `` `code` `` spans, ragged rows, column alignments, indent, and outer-pipe style).
    - Flush positioning + ~120 ms hover hide delay to prevent mouse-travel flicker; reserve top padding (or outer wrapper with `-scrollLeft` sync) so `overflow-x: auto` on `.tv-tablewrap` never clips the pills; commit any open `.tv-cell-input` before running structural mutations.
    - Scope to Markdown GFM tables only (keep LaTeX `tabular` unchanged to stay safe around `\multicolumn`/`\cmidrule`/row macros).

## Done (0.9.3)

- [x] **Horizontal scrollbar on wide display equations / tables opens raw source** — Fixed in `0.9.3`: overflowing `.tv-display` and `.tv-tablewrap` widgets ignore `mousedown`/`selectionchange` during scrollbar drags (classic and macOS overlay scrollbars) and reveal source on ordinary clicks without scrolling; `TableWidget` no longer calls `preventDefault()` outside cells/`</>`.
