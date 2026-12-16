# TeX Eye

[![CI](https://github.com/alfurka/tex-eye/actions/workflows/ci.yml/badge.svg)](https://github.com/alfurka/tex-eye/actions/workflows/ci.yml)

A visual editor for LaTeX in VS Code, in the style of Overleaf's Visual Editor. You edit the real
`.tex` source, and everything the cursor is not touching is shown rendered: math, headings,
theorems, tables, figures, references and citations. The view updates as you type.

> **Fork & Acknowledgments:** TeX Eye is forked from [TeX Visual](https://github.com/hugosantanna/tex-visual),
> created by [Hugo Sant'Anna](https://github.com/hugosantanna) (and built on his earlier project
> [Basil](https://github.com/hugosantanna/basil)). Many thanks to Hugo for building such a clean,
> thoughtful LaTeX editor and releasing it under the MIT license. Because I rely on this extension
> daily for writing and revising papers, I maintain TeX Eye as an actively evolving fork where I
> continuously fix edge cases and add workflow improvements.

![A LaTeX paper open in TeX Eye](docs/rendered.png)

Put the cursor in a formula and you get its source back, with a live preview that follows your
typing:

![Editing a display equation: source with live preview](docs/editing.png)

Inline formulas do the same with a preview bubble above the cursor:

![Editing inline math: preview bubble](docs/inline.png)

## Install

TeX Eye is not on the Marketplace yet. Install the packaged extension from the latest release:

```sh
curl -fLO https://github.com/alfurka/tex-eye/releases/latest/download/tex-eye.vsix
code --install-extension tex-eye.vsix
```

Then run **Developer: Reload Window**. To update, run the same two commands again. What each
release adds is in the [changelog](CHANGELOG.md).

- **No terminal:** download `tex-eye.vsix` from the
  [latest release](https://github.com/alfurka/tex-eye/releases/latest), open the Extensions
  view, click `⋯` and choose **Install from VSIX…**
- **From source:** clone the repo and run `npm install && npm run install-local` (see [Development](#development)).
- **Cursor, VSCodium, Windsurf:** same commands with `cursor` or `codium` in place of `code`.
- **Windows (PowerShell):** `curl.exe -fLO <same URL>`, then the same `code` command.

Requires VS Code 1.90 or newer. It works alongside
[LaTeX Workshop](https://github.com/James-Yu/LaTeX-Workshop), which you still want for
compiling; neither needs the other.

## Use

Open any `.tex` file and press `Cmd+Shift+V` (`Ctrl+Shift+V` on Windows and Linux). The same
shortcut switches back to the plain text editor.

| | |
|---|---|
| `Cmd+Shift+V` | switch the current tab between text and visual editor |
| `Cmd+K V` | open the visual editor beside the source, scroll-synced both ways |
| `</>` button in the title bar | show raw source inside the visual editor |
| click on anything rendered | reveal its source and edit it |
| click the title, the authors or the date | edit `\title{…}`, `\author{…}` or `\date{…}`, in the preamble or wherever it is written |
| click a table cell | edit that cell, in a field as wide as the cell and as tall as its text; `Tab` / `Shift+Tab` next and previous cell, `Enter` / `↑` `↓` the row below or above (in a text of several rows the arrows move through it first), `Alt+Enter` a line break, `Cmd+Enter` new row below, `Esc` cancel |
| a table whose rows a macro writes (`\newcommand{\trow}[3]{#1 & #2 & #3 \\}`) | drawn row by row; a cell is edited in the argument it comes from |
| `</>` on a table (shown on hover), or `Cmd+click` it | the table's LaTeX source |
| `Cmd+click` a reference or citation | jump to its label or bibliography entry |
| `Cmd+B`, `Cmd+I` | wrap the selection in `\textbf{}`, `\emph{}` |
| `Cmd+/` (`Ctrl+/`) | toggle `%` line comments |
| `Enter` after `\begin{env}` | inserts the matching `\end{env}` |
| `Cmd+S` | save, and compile with your LaTeX Workshop recipe |
| `Cmd+Alt+B` | compile now |
| the diff button in the title bar | show what changed since the last commit (see below) |
| `Alt+F5`, `Shift+Alt+F5` | next and previous change, while changes are shown |
| hover/click a change or margin bar | open a **Revert** button to restore that single change |
| `Cmd+F` | search |

There are two example papers: [`examples/demo.tex`](examples/demo.tex) (theory: theorems, aligned
equations, a `thebibliography`) and [`examples/paper.tex`](examples/paper.tex) (applied: tables kept
in their own files, table notes, subfigures, an appendix, a `.bib` file, paragraphs wrapped in the
source). Between them they exercise everything below.

To make the visual editor the default for `.tex` files, add this to your settings:

```json
"workbench.editorAssociations": { "*.tex": "texEye.editor" }
```

### Changes since the last commit

For a paper kept in git, the diff button in the title bar (or **TeX Eye: Show Changes Since
Last Commit**) marks what differs from the committed version, on the page, the way a word
processor tracks changes:

- text you added is green;
- text you removed is struck through in red at the place it stood, drawn as it read (its math
  and citations included);
- dual line numbers in the left margin show both the committed line number and the current line
  number side by side;
- a bar in the margin marks every line that differs, also where the change is inside a table, a
  figure or a displayed equation and cannot be shown in it;
- hover or click any highlighted addition, edit, deleted text, or margin bar to show a **Revert**
  button that restores that specific change (or run **TeX Eye: Revert Change at Cursor**);
- a formula or a citation with a change inside it is tinted as a whole, and says what it was
  when you point at it. Put the cursor in it and its source shows the change itself.

The comparison follows what you type, saved or not, and starts over when you commit. Words are
compared, not characters or lines: a paragraph wrapped or indented another way has not changed,
and a passage you rewrote reads as the old one struck through and the new one after it. The
`</>` raw source shows the same marks.

`texEye.changesBase` names what to compare with instead of the last commit: `HEAD~3`, a
branch such as `main` or `origin/main` (what a coauthor has not seen yet), a tag, a commit hash.
The file itself is never touched unless you click **Revert**. It needs `git` on your machine.

## What gets rendered

- **Math.** `$…$`, `\(…\)`, `\[…\]`, `$$…$$`, `equation`, `align`, `gather`, `alignat`, `multline`
  and their starred forms, through KaTeX. Your `\newcommand`, `\def`, `\DeclareMathOperator` and
  `\DeclarePairedDelimiter` definitions are picked up from the preamble, including the preamble of
  the root file when you are editing an `\input` file. Files the preamble pulls in are read too:
  an `\input` and the files it names in turn, and a package of your own kept beside the root file
  (`\usepackage{style/macros}` with a `style/macros.sty` there).
- **Numbering.** Sections, equations (per row in `align`), theorem-like environments from
  `\newtheorem` (shared and section-wise counters included), figures, subfigures, tables and
  `enumerate` items are numbered from the source. `\ref`, `\eqref`, `\cref` and `\autoref` show
  those numbers and update the moment you add or move something. The count follows `\appendix` and
  `\begin{appendices}`, `\setcounter`, `\numberwithin`, `\renewcommand{\thetable}{A\arabic{table}}`
  and `\crefname`, and it runs through the files the document `\input`s, so a table or a section
  kept in another file still takes its number. Labels the editor cannot see fall back to the `.aux`
  file of the last build.
- **Citations and references.** `\citet`, `\citep`, `\cite`, `\textcite`, `\parencite` and
  friends show author–year text, read from your `.bib` files or from `\bibitem` entries.
  `\bibliography{…}` and `\printbibliography` show the list of cited entries.
- **Structure.** `\title`/`\author`/`\date` at `\maketitle` (with `\thanks` notes under the
  block), `abstract`, sectioning commands,
  `\paragraph`, theorem and `proof` environments, `itemize`/`enumerate`/`description`, footnotes,
  `\emph`, `\textbf`, `\texttt`, `\textsc`, `\underline`, `\sout`, `\href`, `\url`.
- **Paragraphs.** A paragraph fills the width of the page however its source is wrapped: on one
  long line, at 80 columns, or one sentence per line. A single line break is the space TeX makes
  of it, and a blank line starts a new paragraph. The file keeps its line breaks; the `</>` button
  shows them. `\\`, `\item`, headings, displays, tables and lines that hold only commands still
  start a line of their own.
- **Color.** `\textcolor`, `\color`, `\hl` and `\colorbox` show their color, in text and in math,
  with xcolor's names (`dvipsnames` and `svgnames` included), the colors you `\definecolor`, and
  mixes like `red!60!black`. A macro of your own that colors its argument, such as
  `\newcommand{\edit}[1]{\textcolor{red}{#1}}`, colors it here too, and one that strikes it out
  (`\textcolor{red}{\sout{#1}}`) strikes it out.
- **Floats.** `tabular` (with `booktabs` rules, `\multicolumn` and `\multirow`) as a table,
  `\includegraphics` for PDF, PNG and JPEG files, and numbered captions. A table kept in its own
  file is drawn where its `\input{tables/…}` stands and redrawn when the file changes on disk.
  Tables are edited cell by cell: click a cell and type its LaTeX. For a table written in the
  document that is an ordinary edit of the document; for a table pulled in with `\input` the cell
  is changed in that table's own file, which is saved.
  `threeparttable` notes, `\caption*` and `\parbox` notes read as notes, subfigures sit side by
  side with their (a), (b) captions, and font-size switches such as `\small` in front of a table
  are honoured.
- **Your own macros.** Besides math macros, a macro used in running text shows what it stands
  for: `\newcommand{\nObs}{11,672}` reads as 11,672. A comment macro reads as it prints: with
  `\newcommand{\hugo}[1]{\textcolor{red}{\textbf{[Hugo: #1]}}}`, `\hugo{check this}` is a bold
  red **[Hugo: check this]**.
- **Typography.** `~`, `--`, `---`, TeX quotes, accents such as `\"o` and `\'e`, and escaped
  characters are shown as the characters they produce.

Commands that only steer layout (`\centering`, `\vspace{…}`, `\setlength{…}{…}`, `\clearpage`
and the like) take no room until the cursor reaches them. Anything it does not understand is left
as source, dimmed.

## How it works

The editor is a VS Code *custom text editor*: a webview running
[CodeMirror 6](https://codemirror.net), with decorations that replace source ranges by rendered
widgets (Overleaf's editor is built on CodeMirror 6 too). The VS Code text document stays the
single source of truth:

- Edits in the visual editor are applied to the document as ordinary text edits, so saving,
  undo/redo, hot exit, build-on-save and source control behave exactly as in the text editor.
- Changes made anywhere else (a text editor on the same file, a formatter, `git checkout`, an AI
  assistant) appear in the visual editor immediately. Concurrent edits are rebased rather than
  overwritten.

Saving compiles, if you use LaTeX Workshop to build. LaTeX Workshop itself only builds while a
text editor is the active editor, so for a save made from the visual editor TeX Eye runs its
recipe instead: the tools of the recipe named by `latex-workshop.latex.recipe.default` (else the
first one), with the same placeholders, in the same folder. It follows
`latex-workshop.latex.autoBuild.run` (nothing is built when that is `never`), prints what the tools
say to the *TeX Eye* output channel, and LaTeX Workshop's PDF viewer reloads when the PDF
changes. Turn it off with `texEye.buildOnSave`.

The default rendering runs entirely in JavaScript. A small scanner in [`src/webview/latex.js`](src/webview/latex.js)
tokenizes the file on each change (a couple of milliseconds for a typical paper) and
[`src/webview/decorate.js`](src/webview/decorate.js) decides what to draw.

## Settings

| Setting | Default | |
|---|---|---|
| `texEye.fontSize` | `16` | body font size in pixels |
| `texEye.fontFamily` | `""` | CSS `font-family` for body text (default: Charter, Palatino, Georgia) |
| `texEye.maxWidth` | `46` | width of the text column, in rem |
| `texEye.lineNumbers` | `true` | line numbers of the source in the left margin |
| `texEye.followCursor` | `true` | keep the visual editor and a text editor on the same file scrolled together |
| `texEye.tikzPreview` | `false` | draw TikZ pictures in place, with the bundled engine (experimental) |
| `texEye.showChanges` | `false` | mark what changed since the last commit; the diff button in the title bar toggles it |
| `texEye.changesBase` | `HEAD` | the commit to compare with: `HEAD~3`, a branch, a tag, a hash |
| `texEye.buildOnSave` | `true` | compile with the LaTeX Workshop recipe when a file is saved from the visual editor |

Colors follow your VS Code theme, light or dark.

## Limitations

- It is a fast approximation of your document, not the typeset result. Packages that change layout
  are ignored, and page breaks, floats placement and fonts are not those of the PDF.
- Math is limited to what [KaTeX supports](https://katex.org/docs/supported.html). A formula it
  cannot parse is shown in red with the error as a tooltip. Macros with optional arguments are
  rendered with their default value.
- TikZ pictures stay as source unless you turn on `texEye.tikzPreview` (experimental). Then a
  `tikzpicture` is drawn by a TeX engine that ships with the extension
  ([TikZJax](https://github.com/drgrice1/tikzjax)): nothing leaves your machine and no TeX
  installation is used. Click a picture to edit its source; it is drawn again when the cursor
  leaves it. A picture gets the preamble's `\usetikzlibrary`, `\tikzset`, colors and macros
  (files the preamble inputs and packages of your own included), `amsmath`, `amssymb` and
  `tikz-cd`, and `pgfplots` when it draws an axis. The engine is not your TeX installation: it
  has TikZ's libraries, those packages and the Computer Modern fonts, and nothing else. A picture
  it cannot draw (another package, a font, a file it reads, an error, more than 12 seconds of
  work) stays as source.
- `verbatim`, listings and algorithm environments stay as source.
- Table editing changes what is in the cells and adds rows. Columns, rules and merged cells are
  changed in the source (`</>` on the table). An edit of an `\input` table is undone in that file,
  not from the document that includes it; a table a script generates is overwritten the next time
  the script runs.
- A build started from the visual editor reports its errors in the *TeX Eye* output channel, not
  in the Problems panel. It runs the default (or first) recipe: the recipe LaTeX Workshop used last
  and `% !TEX program` comments are not followed (`% !LW recipe = …` is).
- LaTeX Workshop's IntelliSense does not reach into the visual editor. It has its own completion:
  labels after `\ref{`, keys after `\cite{`, environments after `\begin{`, and the common
  commands and your own macros after a backslash.
- Numbering is exact for a root file. A file that is itself `\input` into another starts counting
  at 1; what it does not define comes from the `.aux`.
- The reference list is formatted author–year whatever the bibliography style, and shows the
  entries cited in the files it can see.
- Please [open an issue](https://github.com/alfurka/tex-eye/issues) if something misbehaves.

## Development

```sh
git clone https://github.com/alfurka/tex-eye
cd tex-eye
npm install
npm run install-local      # build, package, and install into your VS Code
```

| | |
|---|---|
| `npm run build` | bundle the webview into `media/` |
| `npm test` | scanner unit tests (numbers checked against what `pdflatex` writes to the `.aux`), then headless-Chrome renders of both example papers and a 1,500-step random-edit fuzz test on each (needs Chrome, Chromium or Edge; set `CHROME_PATH` if needed, and `git` for the tests of the view of changes) |
| `npm run test:e2e` | macOS: runs the sync tests inside a throwaway VS Code instance |
| `node test/shot.mjs paper.tex out/` | screenshot any `.tex` file as the editor would render it |

Releases are cut by pushing a tag: `npm version patch && git push --follow-tags` builds the
`.vsix` in CI and attaches it to a GitHub release, with that version's section of
[`CHANGELOG.md`](CHANGELOG.md) as the release notes.

## Credits & History

TeX Eye is a fork of [TeX Visual](https://github.com/hugosantanna/tex-visual), originally created
and maintained by [Hugo Sant'Anna](https://github.com/hugosantanna). Thank you to Hugo for designing
a fast, clean, source-first visual LaTeX editor and sharing it under the MIT license. Because I use
this editor daily in my own writing workflow, I forked it into TeX Eye so I can continuously iterate
on it—starting with an exact inline git diff engine, dual committed/current line numbers,
per-change revert controls, narrow-pane layout fixes, and daily quality-of-life improvements.

TeX Visual itself grew out of [Basil](https://github.com/hugosantanna/basil), Hugo's earlier visual
editor for LaTeX in VS Code that rendered documents as HTML blocks with click-to-edit text areas.
What Basil did for real papers (tables from `\input` files, `threeparttable` notes, subfigures,
`\thanks` footnotes, a formatted reference list, command completion) lives on here in an editor
where the rendered text itself is directly editable.

## License

[MIT](LICENSE). Bundled third-party software is listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Not affiliated with Overleaf.
