# TODO

## Done (0.9.3)

- [x] **Horizontal scrollbar on wide display equations / tables opens raw source** — Fixed in `0.9.3`: overflowing `.tv-display` and `.tv-tablewrap` widgets ignore `mousedown`/`selectionchange` during scrollbar drags (classic and macOS overlay scrollbars) and reveal source on ordinary clicks without scrolling; `TableWidget` no longer calls `preventDefault()` outside cells/`</>`.
