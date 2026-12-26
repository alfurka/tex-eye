# <img src="icon.png" alt="TeX Eye logo" width="40" align="absmiddle" /> TeX Eye

[![CI](https://github.com/alfurka/tex-eye/actions/workflows/ci.yml/badge.svg)](https://github.com/alfurka/tex-eye/actions/workflows/ci.yml)
[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/AliFurkanKalay.tex-eye.svg)](https://marketplace.visualstudio.com/items?itemName=AliFurkanKalay.tex-eye)
[![Installs](https://vsmarketplacebadges.dev/installs-short/AliFurkanKalay.tex-eye.svg)](https://marketplace.visualstudio.com/items?itemName=AliFurkanKalay.tex-eye)
[![Open VSX](https://img.shields.io/open-vsx/v/AliFurkanKalay/tex-eye?label=Open%20VSX)](https://open-vsx.org/extension/AliFurkanKalay/tex-eye)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/AliFurkanKalay/tex-eye?label=Open%20VSX%20downloads)](https://open-vsx.org/extension/AliFurkanKalay/tex-eye)

A visual LaTeX and Markdown editor for VS Code. You edit the real `.tex` or `.md` file directly, while everything outside the cursor renders in place: math, headings, theorems, tables, figures, TikZ diagrams, citations, and git changes.

![A LaTeX paper open in TeX Eye](docs/rendered.png)

## What it does

- **Math and macros.** Renders inline and display equations with [KaTeX](https://katex.org/docs/supported.html), picking up `\newcommand`, `\def`, `\DeclareMathOperator`, and `\DeclarePairedDelimiter` from your preamble, `\input` files, and local `.sty` packages. Click a formula to edit its source with a live preview.
- **Numbering, refs, and citations.** Numbers sections, equations, theorems, floats, and `\input` files automatically. Resolves `\ref`, `\eqref`, `\cref`, `\autoref`, and author-year citations from `.bib` files or `\bibitem` entries, falling back to `.aux` when needed.
- **Tables, figures, and TikZ.** Edit LaTeX `tabular` and Markdown GFM table cells in place (including `\input` tables and row macros), or click `</>` to edit the raw table source. Shows PDF, PNG, and JPEG figures and subfigures. Draws `tikzpicture` and `pgfplots` diagrams offline with the bundled TeX engine, and falls back to the editable source with a small notice if a picture cannot be rendered.
- **Markdown.** Renders `.md` and `.markdown` files with collapsible YAML frontmatter, headings, formatting, inline and fenced code, KaTeX math, cell-editable GFM tables, clickable task checkboxes, local images/PDFs, links, and the same live git diff and **Revert** tools.
- **Git changes and Revert.** Compares your working text against `HEAD` (or any ref in `texEye.changesBase`) word by word as you type, with dual line numbers in the margin and a hover/click **Revert** button for individual changes.
- **Plain `.tex` and `.md` underneath.** Built on CodeMirror 6 over VS Code's own text document, so undo, external edits, formatting, and build-on-save via LaTeX Workshop work as usual.

### Live equation editing

Click an equation to edit its source with a live preview:

![Editing a display equation: source with live preview](docs/editing.png)

### In-place table editing

Click any cell in a LaTeX or Markdown table to edit it directly, or click `</>` in the top-right corner to edit the raw table source with a live preview:

![In-place table editing with the </> raw source toggle](docs/table-editing.png)

### TikZ and `pgfplots`

TikZ diagrams and `pgfplots` curves render in place:

![Rendered TikZ causal DAG and pgfplots response curves](docs/tikz.webp)

### Live git diffs and Revert

Word-level changes, dual line numbers, and per-change Revert in dark and light themes:

| Dark | Light |
|---|---|
| ![Live git diff and Revert popover in dark theme](docs/changes-dark.webp) | ![Live git diff in light theme](docs/changes-light.webp) |

## Install

Needs VS Code 1.90 or newer. Works alongside [LaTeX Workshop](https://github.com/James-Yu/LaTeX-Workshop), though neither requires the other.

**From the VS Code Marketplace** (official VS Code):

```sh
code --install-extension AliFurkanKalay.tex-eye
```

Or open the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=AliFurkanKalay.tex-eye) / search **TeX Eye** in Extensions.

**From Open VSX** (Cursor, VSCodium, Windsurf, and other Open VSX editors):

```sh
cursor --install-extension AliFurkanKalay.tex-eye   # or codium / windsurf
```

Or open the [Open VSX page](https://open-vsx.org/extension/AliFurkanKalay/tex-eye) / search **TeX Eye** in Extensions.

**Directly from GitHub** (Code - OSS or manual `.vsix` install):

```sh
curl -fLO https://github.com/alfurka/tex-eye/releases/latest/download/tex-eye.vsix
code --install-extension tex-eye.vsix --force
rm tex-eye.vsix
```

- Replace `code` with `cursor` or `codium` if needed (on Windows PowerShell, use `curl.exe` instead of `curl`).
- **No terminal:** download `tex-eye.vsix` from the [latest release](https://github.com/alfurka/tex-eye/releases/latest), then open Extensions → `⋯` → **Install from VSIX…**.
- **From source:** `npm install && npm run install-local`.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each release.

## Use

Open a `.tex` file and press `Cmd+Shift+V` (`Ctrl+Shift+V` on Windows and Linux). For `.md` or `.markdown` files, click the open-to-side icon in the editor title bar, right-click → **Open With… → TeX Eye**, or run **TeX Eye: Open Visual Editor** (VS Code's built-in Markdown preview shortcut is left untouched). Try [`examples/demo.tex`](examples/demo.tex), [`examples/paper.tex`](examples/paper.tex), or [`examples/showcase.tex`](examples/showcase.tex) to see how everything looks.

| Key / action | Effect |
|---|---|
| `Cmd+Shift+V` | Switch the current tab between text and visual editor |
| `Cmd+K V` | Open the visual editor beside the source, scroll-synced both ways |
| `</>` button | Toggle raw source inside the visual editor |
| Click rendered text or a table cell | Edit source or cell (`Tab`, `Enter`, `Alt+Enter`, `Cmd+Enter`, `Esc`; `</>` or `Cmd+click` for raw table source) |
| `Cmd+click` a ref, citation, or link | Jump to its `\label` or bibliography entry, or open a Markdown link |
| `Cmd+B` / `Cmd+I` / `Cmd+/` | Wrap in `\textbf{}` / `\emph{}` (`.tex`) or `**` / `*` (`.md`); toggle `%` comments |
| `Cmd+S` / `Cmd+Alt+B` | Save and compile / compile now with your LaTeX Workshop recipe (`.tex`) |
| Diff button / `Alt+F5` / `Shift+Alt+F5` | Toggle git changes and jump between them; hover or click a change to **Revert** |
| `Cmd+F` | Search |

To use TeX Eye by default for `.tex` (and optionally `.md`) files:

```json
"workbench.editorAssociations": {
  "*.tex": "texEye.editor",
  "*.md": "texEye.editor"
}
```

## Settings

| Setting | Default | What it controls |
|---|---|---|
| `texEye.fontSize` | `16` | Body font size in pixels |
| `texEye.fontFamily` | `""` | CSS `font-family` (empty uses Charter, Palatino, Georgia) |
| `texEye.maxWidth` | `46` | Text column width in `rem` |
| `texEye.lineNumbers` | `true` | Source line numbers in the left margin |
| `texEye.followCursor` | `true` | Sync scroll between the visual editor and a side-by-side text editor |
| `texEye.tikzPreview` | `true` | Render `tikzpicture` blocks in place using bundled TikZJax |
| `texEye.showChanges` | `false` | Show git changes since `changesBase` (toggled from the title bar) |
| `texEye.changesBase` | `"HEAD"` | Git ref to compare against (`HEAD~3`, branch, tag, or commit hash) |
| `texEye.buildOnSave` | `true` | Run LaTeX Workshop's recipe on save (respects `autoBuild.run`) |

Colors follow your VS Code theme. TeX Eye is a fast preview rather than a full TeX engine: math is limited to KaTeX, TikZ uses bundled [TikZJax](https://github.com/drgrice1/tikzjax) (standard TikZ libraries, `pgfplots`, `tikz-cd`, `amsmath`/`amssymb`, Computer Modern), `verbatim` and listings stay as source, and build errors go to the *TeX Eye* output channel. Please [open an issue](https://github.com/alfurka/tex-eye/issues) if something breaks.

## Development

```sh
git clone https://github.com/alfurka/tex-eye && cd tex-eye
npm install
npm run install-local   # build, package, and install into VS Code
```

- `npm run build` bundles the webview into `media/`.
- `npm test` runs the unit tests, headless Chrome renders of the example papers, and edit/diff fuzz tests (needs Chrome/Chromium/Edge and `git`).
- `npm run test:e2e` runs the macOS VS Code sync tests.
- `node test/shot.mjs paper.tex out/` renders a `.tex` or `.md` file to screenshots.
- To release, add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md), commit it, and push a matching version tag (`npm version patch && git push --follow-tags`): GitHub Actions builds `tex-eye.vsix`, creates a GitHub Release from that section, and publishes to the VS Code Marketplace and Open VSX.

## Credits & License

TeX Eye is a fork of [TeX Visual](https://github.com/hugosantanna/tex-visual), created and maintained by [Hugo Sant'Anna](https://github.com/hugosantanna) (and built on his earlier project [Basil](https://github.com/hugosantanna/basil)). Huge thanks to Hugo for building such a clean, source-first visual LaTeX editor and releasing it under the MIT license. I maintain TeX Eye as my own fork for daily writing, with inline git diffs, dual line numbers, per-change revert, and fixes along the way.

[MIT](LICENSE) · Third-party notices in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) · Not affiliated with Overleaf.
