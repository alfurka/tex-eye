# TODO

## Next version

*(No open items.)*

## Done (0.9.4)

- [x] **Markdown table row/column controls (hover/focus pills)** — Implemented in `0.9.4`: hovering a header cell or editing a cell shows `[+← | × | +→]` above the column; hovering a leftmost body cell or editing a body cell shows `[+↑ | × | +↓]` beside the row (with `+↓` recovery on header-only tables). Atomic single-transaction edits in `src/webview/markdown.js` preserve alignments, escaped pipes, code spans, indent, and outer-pipe style; LaTeX `tabular` stays unchanged.
- [x] **Overflowing display-math horizontal scrollbar hardening** — Hardened in `0.9.4` for Windows 11 overlay/Fluent scrollbars and zoomed views (guarding scrollbar drags against CM6 `selectionchange` without leaking listeners, while keeping formula clicks working even with active prose selection).

## Done (0.9.3)

- [x] **Horizontal scrollbar on wide display equations / tables opens raw source** — Fixed in `0.9.3`: overflowing `.tv-display` and `.tv-tablewrap` widgets ignore `mousedown`/`selectionchange` during scrollbar drags (classic and macOS overlay scrollbars) and reveal source on ordinary clicks without scrolling; `TableWidget` no longer calls `preventDefault()` outside cells/`</>`.
