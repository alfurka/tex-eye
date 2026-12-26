# Third-party software

TeX Eye is forked from [TeX Visual](https://github.com/hugosantanna/tex-visual) by Hugo Sant'Anna
(MIT License; see [LICENSE](LICENSE)).

The packaged extension (`tex-eye.vsix`) bundles the following projects. Their licenses apply
to the respective parts of `media/`.

| Project | Used for | License |
|---|---|---|
| [CodeMirror 6](https://codemirror.net) | the editor | MIT |
| [KaTeX](https://katex.org) (code and fonts) | math rendering | MIT (fonts: SIL OFL 1.1) |
| [PDF.js](https://mozilla.github.io/pdf.js/) | drawing PDF figures | Apache-2.0 |
| PDF.js standard fonts (Foxit, Liberation) | text in PDF figures without embedded fonts | see `media/standard_fonts/LICENSE_FOXIT` and `LICENSE_LIBERATION` |
| [TikZJax](https://github.com/drgrice1/tikzjax/tree/e4bb417fe574f58f6db611cefc6be4855ab9d345) (Jim Fowler, Glenn Rice), worker and TeX runtime | TikZ previews | npm package declares GPL-3.0-or-later; includes TeX, LaTeX, PGF/TikZ and supporting libraries under their respective terms |
| [BaKoMa fonts](https://ctan.org/pkg/bakoma-fonts) (Basil K. Malyshev), WOFF2 conversion from TikZJax | lettering in TikZ diagrams | BaKoMa Fonts Licence |
| [pako](https://github.com/nodeca/pako) | gzip decompression in the TikZ worker | MIT and Zlib |
| [threads.js](https://github.com/andywer/threads.js) | worker RPC | MIT |
| [observable-fns](https://github.com/andywer/observable-fns) | observables used by threads.js | MIT |
| [is-observable](https://github.com/sindresorhus/is-observable) | observable detection bundled via threads.js | MIT |
| [debug](https://github.com/debug-js/debug) | logging helper bundled via threads.js | MIT |
| [ms](https://github.com/vercel/ms) | time formatting bundled via debug | MIT |

The worker and TeX files in `media/tikz/` are copied from the pinned npm distribution
`@drgrice1/tikzjax@1.0.0-beta24`. Its [build instructions](https://github.com/drgrice1/tikzjax/tree/e4bb417fe574f58f6db611cefc6be4855ab9d345#building)
describe the WebAssembly engine, TeX format and font conversion. License texts are in
`media/tikz/licenses/`.
