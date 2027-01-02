# Changelog

## 0.9.8

- **Jump back & forth after `Ctrl/Cmd+click` on references**: clicking a `\ref`, `\eqref`, `\cref`,
  `\cite`, or Markdown `#heading` link (including links inside Markdown tables) now records your
  origin line and scroll position and reveals a compact floating `[ ← L<line> | → | × ]` bar in the
  bottom-right corner (hidden at rest, muted until hovered). Navigate back/forward via the bar,
  `Alt+←` / `Alt+→` (`Ctrl+-` / `Ctrl+Shift+-` on macOS), or mouse Back/Forward side buttons; stored
  positions track document edits automatically.
- **Adjustable column width by dragging the margins**: hover near the left or right edge of the
  text column to reveal a subtle resize rail and drag symmetrically between `28 rem` and full pane
  width (with a live width badge and edge snap to `Full`), or double-click either edge to toggle
  between `Full` and the default `46 rem`. Your chosen width saves to `texEye.maxWidth`, and
  narrowing the VS Code pane continues to shrink the view responsively (hiding the rails on narrow
  panes).

## 0.9.7

- **Stable git diff while typing (space-free Patience diff)**: excluded ordinary spaces from Myers
  token matching and added a Patience-diff unique-anchor pre-pass in `textDiff()`. Spaces inside
  inserted notes can no longer outvote real words or paragraph breaks, typing downstream no longer
  flips equal-cost ties in earlier paragraphs, and live diff p95 latency on rapid edits drops
  significantly.
- **KaTeX fallback shims for `\textsc`, `\textsl`, `\mathds`, and `\mathbbm`**: seeded overridable
  default macros in `render.js` so valid LaTeX equations using these commands (e.g.
  `\operatorname{MSE}(\textsc{close-exog})`, `\mathds{1}`, `\mathbbm{1}`) render cleanly instead of
  falling back to red KaTeX parse errors.

## 0.9.6

- **Git diff alignment fix (blank-line anchors)**: stopped blank-only lines from anchoring
  line-level hunk splits in `textDiff()`. Splitting a paragraph with a blank line while the
  following paragraph is also edited now renders a clean `¶` paragraph split instead of deleting
  and re-inserting the moved sentence, and inserting a multi-paragraph block above an edited
  paragraph keeps the moved paragraph aligned instead of shredding it against unrelated lines.
- **Git diff highlighting right after inline math**: tightened inline-math trailing punctuation
  gluing so words or bracketed notes inserted immediately after punctuation (e.g.
  `($c = 100$).[note ...]`) are never swallowed into the math widget, and marked inline replace
  widgets partially overlapped by insertions so glued punctuation edits are never silently unstyled.
- **State-colored toolbar icons (Git diff & Raw source)**: the Git diff and Raw source (`</>`)
  editor title buttons stay monochrome gray when inactive and switch to colorful theme-aware SVG
  icons when active (green/red diff panes when showing changes, blue/purple `</>` when viewing raw
  source), leaving the other toolbar buttons unchanged.

## 0.9.5

- **Editor, table & scrollbar fixes**:
  - Preserved in-progress table cell edits on `Cmd/Ctrl+S` save, source-mode toggle, tab switch, and viewport unmount; guarded overflowing table scrollbars against accidental cell edits and preserved horizontal `scrollLeft` across cell commits.
  - Prevented overflowing live-preview (`tv-preview`) scrollbar drags from collapsing source mid-drag and kept the selection guard armed while dragging.
  - Fixed inline math punctuation gluing corrupting `**$x$**` / `[$x$](url)` in Markdown, fixed `Decoration.mark` wrappers around inline math, and made clicks on glued inline math (`($x$)`, right half of `$x$.`) reveal source cleanly.
  - Stopped `closeBrackets` from corrupting escaped LaTeX delimiters (`\$`, `\{`, `\(`, `\[`); fixed `Mod-i` on `**bold**` in Markdown and guarded `smartEnter` inside fenced code blocks, frontmatter, spaced HRs, and LaTeX `%` comments.
  - Fixed Markdown table top heavy booktabs rules (`th`), `</>` vs pill overlap on wide/small-font tables, edge-header clearing on pipe-less tables, `Cmd/Ctrl+click` on links (`https://`, `mailto:`, `#heading`) inside tables, and right-click/keyboard behavior on task checkboxes and TikZ diagrams.
- **LaTeX, Markdown & autocomplete fixes**:
  - Fixed `\renewcommand` 0-arg KaTeX aliases (`\hat` → `\widehat`, `\vec` → `\mathbf`), forward-referencing macros, and custom/mixed `xcolor` colors inside parameterized math macros.
  - Fixed nested environments inside `tabular` cells, nested `$...$` inside `\text{...}`, `\verb|\end{...}|` environment closing, `%` comments inside `\cite`/`\cref`/`\label`, Markdown emphasis/links skipping `$...$`, `| - | - |` separators, and backtick code spans inside `$` currency text.
  - Filtered Markdown math autocomplete to math-valid commands (guarding closing `\)`/`\]`), added final `${}` tabstops with `Tab` accept and duplicate-brace prevention, broadened BibLaTeX `\cite` variants, and added `.aux` fallback for `\ref` details.
- **Git diff, multi-file projects & Windows fixes**:
  - Fixed missing margin bars on paragraph splits, fixed `data-bar-chg` on deleted-block bars, prevented reverting a modified line/block from sweeping adjacent standalone block deletions, fixed dual line-number duplication on mid-line multi-line inserts / EOF newlines, and preserved nested Markdown deleted list indentation.
  - Fixed multi-file subfiles resolving root-relative figures and watching `rootDir` (plus case-insensitive asset extensions, Markdown percent-encoded/fragment image URLs, and `latex-workshop.latex.auxDir`).
  - Fixed Windows `%RELATIVE_DIR%` root fallback, `winQuote` escaping, case-insensitive `lib/project.js` / `.git` watcher deduplication, `git.path` array lookup, `dubious ownership` reporting, cross-panel edit queue serialization, and `buildCommand` queue draining.
  - Fixed keybinding focus guards (`Ctrl+Alt+B`, `Alt+F5`), High Contrast Light detection, `.tv-math-tip` / search close button / missing-figure theming, and 3+ equal subfigure row wrapping.
- **Performance, security & CI**:
  - Fixed `removedCache` 0% hit rate across keystrokes, eliminated full-chapter preamble re-parsing in child `.tex` files, linearized `tabularModel()` from $O((RC)^2)$ to $O(RC)$, cleared detached DOM refs in `MathWidget`/`HtmlWidget`, prevented unbundled TikZ fonts from killing the WASM worker, narrowed webview CSP `script-src`, and split `release.yml` into least-privilege jobs.

## 0.9.4

- **Markdown table row & column controls (hover/focus pills)**: hovering a header cell or editing a
  cell shows a compact `[+← | × | +→]` column pill above the column; hovering a leftmost body cell
  or editing a body cell shows a compact `[+↑ | × | +↓]` row pill beside the row (plus `+↓`
  recovery when all body rows are deleted). Commits any open cell edit before structural changes,
  uses single-transaction atomic edits (1-step undo), and preserves column alignments, escaped
  pipes, inline code spans, trailing backslashes, indentation, and outer-pipe style. LaTeX
  `tabular` tables remain unchanged.
- **Overflowing display-math scrollbar fix (Windows 11 / zoomed views)**: hardened scrollbar click
  and drag handling on wide `.tv-display` equations so clicking or dragging Windows 11 Fluent
  overlay scrollbars or zoomed scrollbars scrolls cleanly without opening raw source, while
  ordinary clicks on the equation still open source (even with an active prose selection) and
  subsequent clicks in prose work immediately after a scrollbar drag.

## 0.9.3

- **Cell-editable Markdown tables + `</>` source toggle**: Markdown GFM pipe tables now use the
  same in-place cell editor as LaTeX tables—click any header or body cell to edit directly
  (`Tab`/`Shift+Tab`, `Enter`/`Shift+Enter`, `ArrowUp`/`ArrowDown`, `Cmd/Ctrl+Enter` to insert a
  row below, `Escape` to cancel), with automatic pipe escaping outside inline backtick code spans
  and trailing-backslash protection. A subtle `</>` button in the top-right corner (or
  `Cmd/Ctrl+click`) opens the raw source with a live rendered preview underneath.
- **Horizontal scrollbars on wide equations and tables**: dragging or clicking the horizontal
  scrollbar on wide display equations (`.tv-display`) or wide LaTeX/Markdown tables
  (`.tv-tablewrap`) now scrolls cleanly across classic (Windows/Linux) and overlay (macOS)
  scrollbars without opening raw source, while an ordinary click on the equation still opens
  source as before.
- **Rendering speed & scroll stability**:
  - Switched non-revealed inline and display math to lazy `toDOM()` KaTeX rendering (`MathWidget`)
    so off-screen formulas are not eagerly rendered on file open or preamble macro edits.
  - Added in-place `updateDOM()` for live math/table previews (avoiding DOM teardown and preserving
    horizontal scroll position while typing).
  - Cached rendered bibliography author strings in `citeInfo()` and dynamically split static vs
    ref/cite-dependent table caches so adding sections or labels no longer invalidates ref-free
    tables.
  - Added aspect-ratio and measured-height caching for figures, display equations, and tables to
    reduce scroll jumping in long documents (reset automatically on layout config changes).

## 0.9.2

- **Whole-line deleted blocks in git diffs**: deleting a full list item or standalone line now
  renders as its own struck-through block above the following line (preserving list bullet
  alignment and scoping the red margin bar to the deleted block only) instead of merging inline
  into the next item and leaving its bullet trailing at the end of the deleted text.
- **README badges**: replaced the retired Shields.io VS Code Marketplace badges with live
  `vsmarketplacebadges.dev` badges and added live Open VSX version and download badges.

## 0.9.1

- Updated `README.md` and the extension description for both LaTeX and Markdown support.
- Added automated **Open VSX** publishing via OIDC trusted publishing to the release workflow so
  every tagged release updates GitHub Releases, VS Code Marketplace, and Open VSX together.

## 0.9.0

- **Markdown visual editor & preview**: added optional custom editor support for `*.md` and
  `*.markdown` files (VS Code's default Markdown editor and `Ctrl+Shift+V` shortcut stay untouched).
  Supports collapsible YAML frontmatter, ATX headings, italic/bold/bold-italic/strikethrough
  (underscore word-boundary safe), inline and fenced code blocks, currency-safe KaTeX math
  (`$...$`, `\(...\)`, `$$...$$`, `\[...\]`), links and autolinks, local images/PDFs, lists and
  clickable task checkboxes, blockquotes, horizontal rules, booktabs-style GFM pipe tables (raw
  HTML escaped), `Cmd/Ctrl+B` and `Cmd/Ctrl+I` shortcuts, list continuation on `Enter`, math-only
  LaTeX command autocomplete, and live git diffs with dual line numbers and per-change **Revert**.
- **Autocomplete fix**: fixed command snippet templates emitting doubled backslashes
  (`\foot` → `\\footnote{}` and every other placeholder command); `\newcommand` and
  `\renewcommand` now insert `\newcommand{\name}{}` and `\renewcommand{\name}{}` with `name`
  selected for typing over.
- **Keybinding guards**: added `!terminalFocus && !inputFocus` to `texEye.editAsText`
  (`Ctrl+Shift+V`) so it never hijacks terminal paste, and `!isInDiffEditor` to `texEye.open` /
  `texEye.openToSide`. Restricted `texEye.build` in the command palette to `.tex` files.

## 0.8.1

Follow-up bug and speed fixes on top of 0.8.0 (only items still present after 0.8.0's audit).

- **UTF-8 BOM in git diffs**: stripped a leading byte order mark (`U+FEFF`) when reading the
  committed file (`lib/git.js`) and in `setDiffBase` (`changes.js`), so line 1 is no longer
  falsely marked changed and **Revert** cannot write `U+FEFF` into the file.
- **Line-level diff & time budget**: lowered the line-level diff threshold (`textdiff.js`) so
  deleting a line and adding one nearby keeps the unchanged line in between (and its old line
  number), and added a shared overall deadline (`budget = 1000` ms) across diff steps.
- **Windows `.cmd`/`.bat` recipe tools**: wrapped `.cmd`/`.bat` commands through `cmd.exe` with
  quoted arguments (`spawnSpec`/`winQuote` in `lib/build.js`) so batch-wrapped TeX tools start on
  Windows.
- **Host sync, builds & Windows paths**: guarded overlapping `refreshExternal` calls with
  `refreshSeq` so older results cannot overwrite newer ones; deferred `buildOnSave` inside
  `latex-workshop.latex.autoBuild.interval` instead of dropping the last save (cleared when a
  manual build starts); marked read-only/closed/out-of-bounds edit rejections `fatal` with a
  one-time warning so the webview drops unrecoverable pending edits instead of retrying; filtered
  `onDocSaved` to refresh only related panels; and normalized path comparisons with `pathKey` for
  Windows drive-letter casing.
- **Speed & display-math preview**: tracked open `\color` scopes linearly in `latex.js` (4× faster
  on documents with 200 top-level `\color` switches, 53.5 → 13.6 ms), cached the last parsed
  preamble across keystrokes without leaking body `\definecolor`/`\title`, and moved display-math
  last-good previews per state with `MapMode.TrackAfter` remapping so deleting an equation never
  bleeds its preview onto another equation shifted into its old offset.

## 0.8.0

- **Diff engine & Changes UI**: fixed windowed diffing on >80 KB documents (`snapLineEnd` no longer
  scans to EOF), prevented `wholeWords()` from drifting across dropped whitespace diffs, made
  `canonicalize()` idempotent, made `settle()` linear-time, cached `baseStr`/`changedLines`/`removedHtml`,
  fixed multi-line `%` comments and trailing backslashes in removed fragments, fixed `colorsw`
  brace diffs, fixed `changesInRange` boundary overlap on margin bar clicks, moved Revert hover
  state per-view so `tipHovered` can't stick, stopped hover from clobbering pinned popovers, and
  resolved `gotoChange` groups after revealing `tv-mod` widgets.
- **Editor & Webview performance / UX**: prevented `decoField` from rebuilding the entire document
  on hover/scroll/unrelated effects or same-touch cursor moves; staged `parseField` so `.aux`/`.bib`
  and asset updates avoid full rescans; switched `lines.js` to a single `O(N + C)` diff cursor and
  scaled dual line-number gutter widths with `texEye.fontSize`; fixed `onReject` retry spin loop
  with bounded backoff, window focus stealing from Find / table cell editors, math/diff tooltips
  rendering behind the Find panel (while staying under autocomplete), `tableCache`/`refsCache`
  invalidation, editable table conflict checks & focus loss, theorem optional-arg math glue,
  `citeText` double-escaping, and completion whitespace/escaped-backslash/stale-external handling.
- **LaTeX scanner, numbering, renderer & color**: fixed `\the<counter>` corrupting `\textbf`/`\theta`,
  backslash-parity `%` comments (`\\%`), `\verb|%|` comment scanning, `\tag{...}` in single-row
  and braced displays, `\input` prototype/duplicate-include safety, `\appendix`/`\numberwithin`/
  `\counterwithin*`/`\subcaption`/`\captionof`/`eqnarray`/`splitRows`/`softBreaks` edge cases,
  shared KaTeX `macros` isolation from `\gdef`, bounded LRU math cache, exponential macro expansion
  & `*{rep}` DoS caps, tabular row-macro escapes/empty first cells/`\verb`, and `color.js`
  non-finite/clamping/negative-HSB fixes.
- **Extension host, project/build/git, figures & TikZ**: fixed `.git` watcher disposal race,
  HTML/CSP `<script>` escaping & CSPRNG nonce, `openRelative` path containment (while preserving
  relative `\input`/`\include` targets), `buildOnSave` active-editor check, `toggleChanges` double
  refresh, multi-root `workspaceDir`, payload validation, and redundant `findRoot` calls; replaced
  BibTeX regex scanning with a single-pass brace/quote-aware parser (`@string`/`#`/`()`/comments)
  and added racy-safe `mtime`/`ctime`/`size`/`ino` caching; fixed `lib/build.js` `%OUTDIR%/../aux`
  expansion & BOM magic comments and `lib/git.js` locale-independent diagnostics / missing-dir /
  `validRef` handling; fixed `FigureWidget` in-flight invalidation races, case-insensitive &
  post-eviction asset invalidation, per-figure keys, `pdf.js` canvas caps & cleanup, enabled
  `texEye.tikzPreview` by default with quiet fallback to editable source and a subtle notice when
  a picture cannot be rendered, cached TikZ `tex_files` across renders, and fixed TikZ cold-start
  timeout / worker cleanup / transient error retry / reload `externalPending` reset.

## 0.7.1

- Fixed inline git diff highlighting jumping between repeated words or phrases while typing
  downstream (for example, adding a note containing a phrase that also appears in the original
  sentence). Unchanged gaps are now canonically anchored toward the edited side (or left when tied)
  without crossing paragraph or blank-line breaks, for both word-level and line-level diffs.
- Fixed the Revert popover immediately popping back up over the text while typing under a
  stationary mouse cursor. Hover popovers now wait for pointer movement after an edit.

## 0.7.0

Forked from [TeX Visual](https://github.com/hugosantanna/tex-visual) (0.6.2) into **TeX Eye**
(`alfurka/tex-eye`, `texEye.*` commands and settings).

- Reworked the inline git diff engine so highlights stay accurate while typing and no longer drift
  or require toggling diff mode off and back on. Keeps exact byte-aligned gaps across reflowed
  whitespace, avoids merging unrelated changes across math delimiters, braces, or paragraph breaks,
  and handles inline formatting edits (`\textbf` to `\textit`, wrapping text in formatting macros).
- Dual line numbers when git changes are shown: the left column displays the committed line number
  beside the current line number, aligned across insertions and deletions.
- Per-change **Revert**: hover or click any highlighted addition, edit, deleted text, or margin
  change bar (or run **TeX Eye: Revert Change at Cursor**) to revert that individual block back to
  the committed text.
- Fixed narrow split-pane wrapping: wide tables now scroll inside their own container without
  pushing surrounding prose past the pane edge.
- Added formatted bibliography previews on citation hover tooltips, `Cmd+/` (`Ctrl+/`) line comment
  toggling, `\subref{` completion, `\begingroup`/`\endgroup` hiding, dotted figure filenames
  (such as `fig.v2`), `\graphicspath` cache invalidation, git worktree watching, unclosed math
  delimiter guards, and brace-aware BibTeX `and` splitting for corporate authors.

## 0.6.2

- A table whose rows a macro of your own writes is drawn as a table. With
  `\newcommand{\trow}[3]{\taskbox{#1} & #2 & #3 \\}`, a table of `\trow{H1}{where}{what}` lines
  was one cell that held all of them as text. Now each call is a row and each argument a cell,
  shown as the macro sets it. A cell is edited in the argument it comes from, and `Cmd+Enter`
  adds a row as another call of the macro. A macro counts when its body has an `&` or a `\\` of
  its own.
- The field a cell is edited in keeps to the width of its column, so the table does not change
  shape while you type; a narrow cell widens for a few words. In 0.6.1 a long cell took up to
  60% of the window and pushed the other columns aside.
- Fixed: a cell whose text took exactly two rows opened with all of it selected, so the next
  key replaced it. Only a cell of one row opens selected.

## 0.6.1

- Changes since the last commit, on the page. For a paper kept in git, the new button in the
  title bar (or **TeX Visual: Show Changes Since Last Commit**) marks what differs from the
  committed version the way a word processor tracks changes: text you added is green, text you
  removed is struck through in red where it stood, and a bar in the margin marks every line that
  differs. The comparison follows what you type, saved or not, and starts over when you commit.
  The file is never touched. ([#4](https://github.com/hugosantanna/tex-visual/issues/4))
- Words are compared, not characters or lines. A paragraph wrapped or indented another way has
  not changed; a paragraph split in two shows a ¶ where; a passage you rewrote reads as the old
  one struck through and the new one after it, not as shreds of both. A number or a command
  changes as a whole: `0.12` to `0.15`, `\textbf` to `\textit`.
- Removed text is drawn as it read, with its math and citations. A formula or a citation with a
  change inside it is tinted as a whole and says what it was when you point at it; with the
  cursor in it, its source shows the change. Inside a table, a figure or a displayed equation,
  the bar in the margin is what tells. The `</>` raw source shows the same marks.
- `Alt+F5` and `Shift+Alt+F5` go to the next and the previous change.
- `texVisual.changesBase` compares with something other than the last commit: `HEAD~3`, a branch
  (`origin/main`: what a coauthor has not seen yet), a tag, a commit hash. Versions that are far
  apart stay fast: sixty commits of a 170 KB paper are compared in a few hundredths of a second.
- A table cell that holds a paragraph is edited in a field as wide as the cell, on as many rows as
  its text takes. Before, the field was one line, and of a long cell it showed the last few words.
  The arrow keys move through the text and leave the cell from its first or its last place, and
  `Alt+Enter` is a line break in the source. A cell that holds a number keeps its small field,
  with its content selected to type over.
- Fixed: a cell whose source ran over several lines lost its line breaks when it was opened, and
  the words on either side of each were written back joined (`occupations` and `and` as
  `occupationsand`), even when nothing was typed. The source of a cell now keeps its lines.
- Fixed: a rule written after the last row without `\\` (`…text\bottomrule`) was taken for text of
  the last cell: it stood in the cell's field, and the table had no bottom rule.

## 0.5.0

- TikZ pictures can be drawn in place. With `texVisual.tikzPreview` on, a `tikzpicture` is shown
  as the picture it makes, drawn by a TeX engine that ships with the extension
  ([TikZJax](https://github.com/drgrice1/tikzjax), GPL-3.0-or-later). Nothing leaves your machine
  and no TeX installation is used. Click a picture to edit its source; it is drawn again when the
  cursor leaves it. A picture on lines of its own stands in the middle of the column, as a figure
  does. One the engine cannot draw (a package it does not have, an error in the source, more than
  12 seconds of work) stays as source, as before. The setting is off by default while this is
  experimental; the engine is loaded the first time a picture comes near the screen, and it makes
  the extension 8 MB larger. Contributed by Emil Mathias Strøm Halseth
  ([#1](https://github.com/hugosantanna/tex-visual/issues/1),
  [#3](https://github.com/hugosantanna/tex-visual/pull/3)).
- A picture gets what it needs from the preamble: `\usetikzlibrary`, `\tikzset`, colors and
  macros, from the files the preamble inputs and from packages of your own; `amsmath`, `amssymb`
  and `tikz-cd` when the document loads them; and `pgfplots` with its `\pgfplotsset`, for a
  picture that draws an axis. The engine's format is not your document's, so definitions are sent
  in a form that holds there: `\renewcommand{\headrulewidth}{0pt}` does not stop every picture
  because the engine has no `fancyhdr`.
- The engine's own gaps are covered: `~` in a label, `\$` and a few text symbols (`\textbullet`,
  `\S`, `\dag`, `\P`, `\textdegree`) each stopped a picture, or left it waiting for a font until
  the timeout.
- Fixed: a package of your own was not read when it redefined `\documentclass` inside a macro
  (say, to read another document's body). Only a file that declares a class is a document of its
  own.

## 0.4.2

- Fixed: a macro defined in a file that the preamble reaches through a second `\input` was not
  found, and stayed on the page as dim source. A hand-written `macros.tex` that collects the
  files a statistics script writes, one per table, is such a case. An `\input` in the preamble is
  now followed into the files it names in turn, four levels deep.
- Fixed: `\addbibresource` written in a package of your own was not found, so every citation
  stayed a raw command. A package kept beside the root file, such as
  `\usepackage{style/references}` with a `style/references.sty` there, is now read like a file
  the preamble inputs: its bibliography, macros, colors and theorem names all reach the editor.
  Packages of the TeX installation are not looked for.
- The view follows these files as they change, a `.txt` of macros that a script rewrites included,
  and shows what you type in one that is open in another tab before it is saved.
  ([#2](https://github.com/hugosantanna/tex-visual/issues/2))
- A redefinition that KaTeX cannot run no longer breaks the command it replaces. A poster package
  that sets `\small` with `\fontsize` made every formula that says `\small` an error; now KaTeX's
  own `\small` stays. `\renewcommand{\epsilon}{\varepsilon}` works as it did.
- Fixed: a table in its own file was not drawn when a comment in that file mentioned
  `\documentclass` (say, a note on how to compile it alone). Only a real `\documentclass` makes a
  file a document of its own.

## 0.4.1

- A comment macro looks the way it prints. With
  `\newcommand{\hugo}[1]{\textcolor{red}{\textbf{[Hugo: #1]}}}`, `\hugo{check this}` was red text
  and nothing else; now it is a bold red **[Hugo: check this]**, as in the PDF. A macro of your
  own that takes one argument brings its font along (`\textbf`, `\textit`, `\texttt`…, or a
  switch such as `\bfseries`) and shows the text its body writes around the argument, in text,
  table cells and captions. With the cursor inside, the source shows as before. A macro that
  builds something other than text around its argument (a table row, a box, a picture) is left
  as it was.

## 0.4.0

- The line numbers of the source are in the left margin, so you can tell where you are in the
  file while you read the rendered page. In the visual view a line is numbered beside the row of
  text it begins on: a paragraph written on four lines carries four numbers, wherever the page
  breaks its rows. Where two lines begin on the same row the first is shown, unless the cursor is
  in the second. A table, a figure, a display or the folded preamble carries the number of its
  first line. The number of the cursor's line is darker. The `</>` source view numbers every line.
  `texVisual.lineNumbers` turns the numbers off.
- The text starts 12px further from the left edge of the pane, to make room for the numbers.

## 0.3.1

- Saving from the visual editor compiles again. LaTeX Workshop builds only while a text editor is
  the active editor, so with the visual editor in front a save compiled nothing. TeX Visual now
  runs the LaTeX Workshop recipe itself in that case, and `Cmd+Alt+B` compiles on demand. The
  tools' output goes to the *TeX Visual* output channel. `texVisual.buildOnSave` turns it off.
- Fixed: folding the preamble again from its chip left the cursor on `\maketitle`, which replaced
  the title block by that command until you clicked elsewhere. Folding now leaves nothing open.
- With the cursor on `\maketitle` the title block stays, drawn under the command, so the title is
  always there to click.
- Colored text is colored. `\textcolor{…}{…}`, `{\color{…} …}`, `\hl{…}` (with `\sethlcolor`) and
  `\colorbox{…}{…}` show their color in text, table cells, captions and math, and so does a macro
  of your own that colors its argument, such as `\newcommand{\edit}[1]{\textcolor{red}{#1}}`.
  Colors are xcolor's names (with `dvipsnames` and `svgnames`), the ones the document sets with
  `\definecolor` and `\colorlet`, and mixes like `red!60!black`. On a dark theme a color keeps its
  hue but is lightened enough to read.
- `\sout{…}` and soul's `\st{…}` are struck through, also inside a macro of your own such as
  `\newcommand{\cut}[1]{\textcolor{red}{\sout{#1}}}`.
- Paragraphs look the same however their source is wrapped. A paragraph written on one long line
  filled the page, while one wrapped at 80 columns or written a sentence per line broke wherever
  the source did. Now a single line break inside a paragraph is drawn as the space TeX makes of
  it, in text, list items, captions, notes, theorems and `thebibliography` entries, and a blank
  line starts a new paragraph. The file is not touched: its line breaks stay where they are, and
  the `</>` button shows them. `\\`, `\item`, headings, displays, tables, comments, lines that
  hold only commands and environments the editor does not know keep their lines.
- The text of a theorem runs on after a `\label` written on the line below its `\begin`, as it
  already did after one written on the same line.
- `\newblock` in a `thebibliography` entry is hidden.

## 0.3.0

- Tables are editable where they are drawn. Click a cell to edit its LaTeX; `Tab`, `Shift+Tab`,
  `Enter` and the arrow keys move between cells, `Cmd+Enter` adds a row. A cell of a table that
  lives in another file (`\input{tables/…}`) is changed in that file.
- A file the document `\input`s is redrawn while it is being edited in another tab, before it is
  saved.
- Fixed: a click on the title block showed `\maketitle`. A click on the title, the authors, the
  date or a `\thanks` note now puts the cursor in `\title{…}`, `\author{…}` or `\date{…}`, and
  shows that command alone while the rest of the preamble stays folded.

## 0.2.0

Brings in what [Basil](https://github.com/hugosantanna/basil) did for applied papers, and makes
the numbering follow real documents.

- Tables kept in their own files are drawn in place of `\input{…}`, and redrawn when the file
  changes on disk. A `tabular` that shares its line with other material (a panel heading) renders
  too. `\multirow`, `\makecell`, `\resizebox{…}{…}{…}` and `\parbox` show their content.
- `threeparttable` notes, `\caption*` notes and long captions are set as note paragraphs;
  subfigures are drawn side by side with lettered captions.
- `\bibliography{…}` / `\printbibliography` show the cited entries of the `.bib` files.
- The title block picks up `\title`, `\author` and `\date` placed after `\begin{document}`, and
  lists `\thanks` notes under it.
- Numbering follows `\appendix`, `\begin{appendices}`, `\setcounter`, `\addtocounter`,
  `\numberwithin`, `\renewcommand{\the…}{…}`, `\captionof`, theorem environments numbered by hand,
  and continues through `\input` files. `\cref` uses `\crefname`.
- Layout commands with arguments (`\vspace{…}`, `\setlength{…}{…}`, `\captionsetup{…}`, …) are
  hidden like `\centering` already was, and a line that shows nothing takes no room.
- Macros of the document's own used in running text show their value.
- Completion for environments, common commands and the document's macros.
- Fixed: `\caption*` took a figure number; a `\label` after `\caption` inside `threeparttable`
  resolved to the section; a label inside an environment kept the number of an earlier section;
  wide tables broke numbers across lines; a commented-out `\nonumber` suppressed an equation number.

## 0.1.0

First release.

- Visual editor for `.tex` files: math (KaTeX), sections, text styles, theorem environments,
  lists, `tabular`, figures (PDF and raster), cross-references and citations render in place.
- Live preview while editing a formula; source is shown only around the cursor.
- Two-way sync with the VS Code document, including undo/redo and external edits.
- Side-by-side mode with scroll sync, raw-source toggle, `\ref{` / `\cite{` completion.
