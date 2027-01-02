# TODO

## Next version

*(No open items.)*

## Done (0.9.8)

- [x] **Jump back & forth history after `Ctrl/Cmd+click` on `\ref`/`\cite`/`#heading`** — Implemented in `0.9.8`: `Ctrl/Cmd+click` jumps (including `#heading` inside Markdown tables) push the clicked origin onto a 30-entry back/forward stack mapped via `changes.mapPos()`, display a subtle bottom-right `[ ← L<line> | → | × ]` pill, and support `Alt+←`/`Alt+→` (`Ctrl+-`/`Ctrl+Shift+-` on macOS) and mouse Back/Forward side buttons.
- [x] **Adjustable column width on the fly (margin drag rails)** — Implemented in `0.9.8`: invisible 12 px left/right margin drag rails along `.cm-content` symmetrically resize `--tv-width` (`28rem`..`200rem` Full snap) with a faint hover hairline and live width badge, double-click toggles `Full ↔ 46rem`, narrowing the pane shrinks responsively and auto-hides rails below 520 px, and changes persist to `texEye.maxWidth`.

## Done (0.9.7)

- [x] **Git diff typing jumps & space-token dominance** — Fixed in `0.9.7`: excluded ordinary spaces from Myers token matching and added a Patience-diff unique-anchor pre-pass (preserving unique `\n\n` breaks and line-start alignment) in `src/webview/textdiff.js`, eliminating upstream diff jumps while typing and cutting diff-fuzz p95 latency ~3.7×.
- [x] **KaTeX fallback shims for `\textsc`, `\textsl`, `\mathds`, `\mathbbm`** — Added overridable `BASE_MACROS` in `src/webview/render.js` so equations using these standard LaTeX commands render cleanly instead of falling back to red KaTeX parse errors.

## Done (0.9.6)

- [x] **Git diff missing green highlight right after inline math** — Fixed in `0.9.6`: tightened inline-math `after` gluing in `src/webview/decorate.js` so words/brackets after punctuation (e.g. `($c = 100$).[do we need...]`) are not swallowed into `MathWidget`, and added partial widget-overlap highlighting in `src/webview/changes.js`.
- [x] **Git diff paragraph misalignment & split delete+reinsert from blank-line anchors** — Fixed in `0.9.6`: merged consecutive line-diff hunks across blank-only gaps in `src/webview/textdiff.js` so blank lines never anchor splits across edited neighbors.
- [x] **Active-colored `editor/title` toggle icons (Git diff & Raw source)** — Implemented in `0.9.6`: Git diff (`toggleChanges`) and Raw source (`toggleSource`) stay monochrome gray when inactive and switch to colorful 16×16 light/dark SVGs (`icons/diff-active-{light,dark}.svg`, `icons/source-active-{light,dark}.svg`) when active (`texEye.sourceMode` synced per active panel); other toolbar icons untouched.

## Done (0.9.5)

- [x] **Codebase audit bug fixes, perf wins, CI & test hardening** — Fixed inline math gluing/click reveal, table cell commit-on-save/unmount & `scrollLeft` preservation, overflowing `tv-preview`/table scrollbars, escaped `closeBrackets`, `\renewcommand` 0-arg aliases & colored math macros, nested `tabular`/`$...$` parsing, Markdown math/emphasis/table edge cases, git-diff paragraph-split bars/`data-bar-chg`/block-deletion revert isolation/dual line numbers/`removedCache` caching, multi-file `rootDir` figures & watchers, Windows path/build fixes, keybinding focus guards, dark/HC-light theming, least-privilege split `release.yml`, and expanded unit (172) + browser (265) test coverage.

## Done (0.9.4)

- [x] **Markdown table row/column controls (hover/focus pills)** — Implemented in `0.9.4`: hovering a header cell or editing a cell shows `[+← | × | +→]` above the column; hovering a leftmost body cell or editing a body cell shows `[+↑ | × | +↓]` beside the row (with `+↓` recovery on header-only tables). Atomic single-transaction edits in `src/webview/markdown.js` preserve alignments, escaped pipes, code spans, indent, and outer-pipe style; LaTeX `tabular` stays unchanged.
- [x] **Overflowing display-math horizontal scrollbar hardening** — Hardened in `0.9.4` for Windows 11 overlay/Fluent scrollbars and zoomed views (guarding scrollbar drags against CM6 `selectionchange` without leaking listeners, while keeping formula clicks working even with active prose selection).

## Done (0.9.3)

- [x] **Horizontal scrollbar on wide display equations / tables opens raw source** — Fixed in `0.9.3`: overflowing `.tv-display` and `.tv-tablewrap` widgets ignore `mousedown`/`selectionchange` during scrollbar drags (classic and macOS overlay scrollbars) and reveal source on ordinary clicks without scrolling; `TableWidget` no longer calls `preventDefault()` outside cells/`</>`.
