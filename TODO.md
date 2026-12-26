# TODO

## Next version

*(No open items.)*

## Done (0.9.5)

- [x] **Codebase audit bug fixes, perf wins, CI & test hardening** — Fixed inline math gluing/click reveal, table cell commit-on-save/unmount & `scrollLeft` preservation, overflowing `tv-preview`/table scrollbars, escaped `closeBrackets`, `\renewcommand` 0-arg aliases & colored math macros, nested `tabular`/`$...$` parsing, Markdown math/emphasis/table edge cases, git-diff paragraph-split bars/`data-bar-chg`/block-deletion revert isolation/dual line numbers/`removedCache` caching, multi-file `rootDir` figures & watchers, Windows path/build fixes, keybinding focus guards, dark/HC-light theming, least-privilege split `release.yml`, and expanded unit (172) + browser (265) test coverage.

## Done (0.9.4)

- [x] **Markdown table row/column controls (hover/focus pills)** — Implemented in `0.9.4`: hovering a header cell or editing a cell shows `[+← | × | +→]` above the column; hovering a leftmost body cell or editing a body cell shows `[+↑ | × | +↓]` beside the row (with `+↓` recovery on header-only tables). Atomic single-transaction edits in `src/webview/markdown.js` preserve alignments, escaped pipes, code spans, indent, and outer-pipe style; LaTeX `tabular` stays unchanged.
- [x] **Overflowing display-math horizontal scrollbar hardening** — Hardened in `0.9.4` for Windows 11 overlay/Fluent scrollbars and zoomed views (guarding scrollbar drags against CM6 `selectionchange` without leaking listeners, while keeping formula clicks working even with active prose selection).

## Done (0.9.3)

- [x] **Horizontal scrollbar on wide display equations / tables opens raw source** — Fixed in `0.9.3`: overflowing `.tv-display` and `.tv-tablewrap` widgets ignore `mousedown`/`selectionchange` during scrollbar drags (classic and macOS overlay scrollbars) and reveal source on ordinary clicks without scrolling; `TableWidget` no longer calls `preventDefault()` outside cells/`</>`.
