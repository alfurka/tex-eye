// Lightweight Markdown scanner & inline HTML renderer for TeX Eye's visual editor.
// Produces a position-sorted token list compatible with decorate.js and changes.js:
// YAML frontmatter (collapsible), headings, bold/italic/strikethrough, inline & fenced code,
// inline & display KaTeX math, links/autolinks, images, lists & task checkboxes, blockquotes,
// horizontal rules, GFM pipe tables, and backslash escapes.
import { renderMath, esc } from './render.js';

const EMPTY_META = {
  defs: [], theorems: {}, title: null, author: null, date: undefined,
  numberWithin: {}, resetWithin: {}, graphicsPaths: [], bibFiles: [], crefNames: {}, the: {}, counters: {},
  textMacros: {}, wrapMacros: {}, colors: {}, svgnames: false, hlColor: null, rowMacros: {},
  tikzSetup: '', tikzPlots: '', colorSig: 'md', metaSig: 'md',
};

const MD_ESCAPE = /^\\[\\`*_{}\[\]()#+\-.!~$|>]/;
const FENCE_OPEN = /^([ \t]{0,3})(`{3,}|~{3,})([^\n]*)$/;
const ATX_HEAD = /^([ \t]{0,3}(#{1,6})[ \t]+)([^\r]+?)([ \t]+#+[ \t]*)?\r?$/;
const HR_RE = /^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})\r?$/;
const TABLE_SEP = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\r?$/;
const QUOTE_RE = /^([ \t]{0,3}(?:>[ \t]?)+)/;
const TASK_RE = /^([ \t]*)([-*+])[ \t]+\[([ xX])\][ \t]+/;
const UL_RE = /^([ \t]*)([-*+])[ \t]+/;
const OL_RE = /^([ \t]*)(\d+[.)])[ \t]+/;

const isWord = (ch) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
const indentOf = (ws) => Math.min(6, Math.floor(ws.replace(/\t/g, '  ').length / 2) + 1);

/** Check whether a matching closing backtick run of exact length `ticks` exists in line[from..end). */
function hasClosingBackticks(line, from, end, ticks) {
  let j = from;
  while (j < end) {
    if (line.charCodeAt(j) === 96) {
      let n = 1;
      while (j + n < end && line.charCodeAt(j + n) === 96) n++;
      if (n === ticks) return true;
      j += n;
      continue;
    }
    j++;
  }
  return false;
}

/** Skip up to `maxIndent` leading spaces or tabs in `line`. */
function skipIndent(line, maxIndent) {
  let i = 0;
  while (i < maxIndent && i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  return i;
}

/** Split `line[start..end)` on unescaped pipes outside inline backtick code spans into `[from, to]` ranges. */
function splitCellsRaw(line, start, end) {
  const raw = [];
  let cellStart = start, ticks = 0;
  for (let i = start; i < end; i++) {
    const c = line[i];
    if (c === '\\' && ticks === 0) { i++; continue; }
    if (c === '`') {
      let n = 1;
      while (i + n < end && line[i + n] === '`') n++;
      if (ticks === 0) {
        if (hasClosingBackticks(line, i + n, end, n)) ticks = n;
      } else if (n === ticks) {
        ticks = 0;
      }
      i += n - 1;
      continue;
    }
    if (c === '|' && ticks === 0) {
      raw.push([cellStart, i]);
      cellStart = i + 1;
    }
  }
  raw.push([cellStart, end]);
  return raw;
}

/** Compute raw cell slice bounds and outer-pipe flags for a GFM table line. */
function splitTableRowRaw(line, opts = null) {
  const crEnd = line.endsWith('\r') ? line.length - 1 : line.length;
  let wsLo = 0, wsHi = crEnd;
  while (wsLo < wsHi && /\s/.test(line[wsLo])) wsLo++;
  while (wsHi > wsLo && /\s/.test(line[wsHi - 1])) wsHi--;

  const leadPipe = wsLo < wsHi && line[wsLo] === '|';
  const trailPipe = wsHi > wsLo + (leadPipe ? 1 : 0) && line[wsHi - 1] === '|' && !isEscapedChar(line, wsHi - 1);
  const indentStart = opts && opts.indentLen ? skipIndent(line, opts.indentLen) : 0;

  let stripLead, stripTrail;
  if (!opts || (opts.hasLeadPipe && opts.hasTrailPipe)) {
    stripLead = leadPipe;
    stripTrail = trailPipe;
  } else if (!opts.hasLeadPipe && !opts.hasTrailPipe) {
    stripLead = false;
    stripTrail = false;
    if (opts.cols > 0) {
      if (leadPipe && trailPipe && splitCellsRaw(line, indentStart, crEnd).length > opts.cols) {
        stripLead = true;
        stripTrail = true;
      } else {
        if (leadPipe && splitCellsRaw(line, indentStart, crEnd).length > opts.cols) stripLead = true;
        if (trailPipe && splitCellsRaw(line, stripLead ? wsLo + 1 : indentStart, crEnd).length > opts.cols) stripTrail = true;
      }
    }
  } else {
    stripLead = opts.hasLeadPipe && leadPipe;
    stripTrail = opts.hasTrailPipe && trailPipe;
    if (!stripLead && leadPipe && opts.cols > 0 && splitCellsRaw(line, indentStart, stripTrail ? wsHi - 1 : crEnd).length > opts.cols) {
      stripLead = true;
    }
    if (!stripTrail && trailPipe && opts.cols > 0 && splitCellsRaw(line, stripLead ? wsLo + 1 : indentStart, crEnd).length > opts.cols) {
      stripTrail = true;
    }
  }

  const start = stripLead ? wsLo + 1 : indentStart;
  const end = stripTrail ? wsHi - 1 : crEnd;
  return {
    crEnd, wsLo, wsHi, indentStart, stripLead, stripTrail,
    ranges: splitCellsRaw(line, start, end),
  };
}

/**
 * Split a GFM table row into `{ text, from, to }` cell descriptors with offsets relative to
 * `table.from` (`lineOffset = line.from - table.from`), honoring escaped `\|` and code spans.
 */
function splitTableRowRanges(line, lineOffset = 0, opts = null) {
  const { ranges } = splitTableRowRaw(line, opts);
  return ranges.map(([a, b]) => {
    let ca = a, cb = b;
    while (ca < cb && /\s/.test(line[ca])) ca++;
    while (cb > ca && /\s/.test(line[cb - 1])) cb--;
    if (ca < cb) {
      return { text: line.slice(ca, cb), from: lineOffset + ca, to: lineOffset + cb };
    }
    const mid = Math.floor((a + b) / 2);
    return { text: '', from: lineOffset + mid, to: lineOffset + mid };
  });
}

/** Split a GFM table row into trimmed cell strings, honoring escaped pipes \| and code spans. */
function splitTableRow(line) {
  return splitTableRowRanges(line, 0).map((c) => c.text);
}

function isEscapedChar(s, pos) {
  let n = 0;
  for (let i = pos - 1; i >= 0 && s.charCodeAt(i) === 92; i--) n++;
  return (n & 1) === 1;
}

/** Starting at backtick run `text[i]`, return index after matching close run, or after the opening run if unmatched. */
function skipCodeSpan(text, i, to) {
  let t = 1;
  while (i + t < to && text.charCodeAt(i + t) === 96) t++;
  let j = i + t;
  while (j < to) {
    if (text.charCodeAt(j) === 96) {
      let t2 = 1;
      while (j + t2 < to && text.charCodeAt(j + t2) === 96) t2++;
      if (t2 === t) return j + t2;
      j += t2;
      continue;
    }
    j++;
  }
  return i + t;
}

/** If inline math (`$...$`, `$$...$$`, or `\(...\)`) starts at `text[i]`, return index after its close, else -1. */
function skipInlineMath(text, i, to) {
  const c = text.charCodeAt(i);
  if (c === 92 && i + 1 < to && text.charCodeAt(i + 1) === 40) {
    let j = i + 2;
    while (j + 1 < to) {
      if (text.charCodeAt(j) === 92 && text.charCodeAt(j + 1) === 41) return j > i + 2 ? j + 2 : -1;
      j += text.charCodeAt(j) === 92 ? 2 : 1;
    }
    return -1;
  }
  if (c === 36) {
    if (i + 1 < to && text.charCodeAt(i + 1) === 36) {
      const close = text.indexOf('$$', i + 2);
      return close > i + 2 && close + 2 <= to ? close + 2 : i + 2;
    }
    const close = findInlineDollar(text, i + 1, to);
    return close > i + 1 ? close + 1 : -1;
  }
  return -1;
}

/** Find matching closing delimiter run `delim` inside text[from..to), ignoring escapes, code spans, and inline math. */
function findInlineClose(text, from, to, delim, checkBoundary = false) {
  const len = delim.length;
  const first = delim.charCodeAt(0);
  let i = from;
  while (i + len <= to) {
    const c = text.charCodeAt(i);
    if (c === 92) {
      const end = skipInlineMath(text, i, to);
      i = end >= 0 ? end : i + 2;
      continue;
    }
    if (c === 96) { i = skipCodeSpan(text, i, to); continue; }
    if (c === 36) {
      const end = skipInlineMath(text, i, to);
      if (end >= 0) { i = end; continue; }
    }
    if (c === first && text.startsWith(delim, i)) {
      const prev = text[i - 1], next = text[i + len];
      const okSpace = !/\s/.test(prev || '');
      const okWord = !checkBoundary || !isWord(next);
      // Avoid matching '**' as the close of '*' when '***' occurs at a different nesting level.
      const extraStar = len === 1 && (first === 42 || first === 95) && (text.charCodeAt(i + 1) === first);
      if (okSpace && okWord && !extraStar) return i;
      if (extraStar) {
        let run = 1;
        while (i + run < to && text.charCodeAt(i + run) === first) run++;
        // Allow `***` to close inner `*` inside `**`? Keep simple: skip full run only if not ending exact match.
        i += run;
        continue;
      }
    }
    i++;
  }
  return -1;
}

/** Parse destination URL starting at `(` inside text[openParen..to); returns { url, closeParen } or null. */
function parseLinkTarget(text, openParen, to) {
  if (text[openParen] !== '(') return null;
  let i = openParen + 1;
  while (i < to && (text[i] === ' ' || text[i] === '\t')) i++;
  if (i >= to) return null;
  let url = '';
  if (text[i] === '<') {
    const end = text.indexOf('>', i + 1);
    if (end < 0 || end >= to) return null;
    url = text.slice(i + 1, end);
    i = end + 1;
  } else {
    const start = i;
    let depth = 0;
    for (; i < to; i++) {
      const c = text[i];
      if (c === '\\') { i++; continue; }
      if (c === '(') depth++;
      else if (c === ')') { if (depth === 0) break; depth--; }
      else if (c === ' ' || c === '\t') break;
    }
    url = text.slice(start, i);
  }
  while (i < to && (text[i] === ' ' || text[i] === '\t')) i++;
  // Optional quoted title: "title" or 'title'
  if (i < to && (text[i] === '"' || text[i] === "'")) {
    const q = text[i++];
    for (; i < to; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === q) { i++; break; }
    }
    while (i < to && (text[i] === ' ' || text[i] === '\t')) i++;
  }
  if (i >= to || text[i] !== ')') return null;
  return { url, closeParen: i };
}

/** Find closing `]` matching `[` at text[start], skipping escapes, inline code spans, and inline math. */
function findBracketClose(text, start, to) {
  let depth = 0;
  for (let i = start; i < to; i++) {
    const c = text.charCodeAt(i);
    if (c === 92) {
      const end = skipInlineMath(text, i, to);
      i = end >= 0 ? end - 1 : i + 1;
      continue;
    }
    if (c === 96) { i = skipCodeSpan(text, i, to) - 1; continue; }
    if (c === 36) {
      const end = skipInlineMath(text, i, to);
      if (end >= 0) { i = end - 1; continue; }
    }
    if (c === 91) depth++;
    else if (c === 93 && --depth === 0) return i;
  }
  return -1;
}

/** Find closing `$` for inline math using Pandoc/KaTeX currency-safe rules, skipping code spans. */
function findInlineDollar(text, start, to) {
  const first = text[start];
  if (!first || first === ' ' || first === '\t' || first === '\n') return -1;
  for (let i = start; i < to; i++) {
    const c = text.charCodeAt(i);
    if (c === 92) { i++; continue; }
    if (c === 96) { i = skipCodeSpan(text, i, to) - 1; continue; }
    if (c === 36) {
      const prev = text[i - 1];
      const next = text[i + 1];
      if (prev && prev !== ' ' && prev !== '\t' && !(next >= '0' && next <= '9') && i > start) {
        return i;
      }
      return -1;
    }
  }
  return -1;
}

/** Scan Markdown inline constructs in text[from..to). */
function scanInline(text, from, to, push) {
  let i = from;
  while (i < to) {
    const c = text.charCodeAt(i);

    // Backslash escape or \( ... \) inline math
    if (c === 92 && i + 1 < to) {
      if (text.charCodeAt(i + 1) === 40) { // \(
        let j = i + 2, found = -1;
        while (j + 1 < to) {
          if (text.charCodeAt(j) === 92 && text.charCodeAt(j + 1) === 41) { found = j; break; }
          if (text.charCodeAt(j) === 92) j += 2; else j++;
        }
        if (found > i + 2) {
          const body = { from: i + 2, to: found };
          push({ type: 'math', display: false, from: i, to: found + 2, body, tex: text.slice(body.from, body.to) });
          i = found + 2;
          continue;
        }
      }
      if (MD_ESCAPE.test(text.slice(i, i + 2))) {
        push({ type: 'md-escape', from: i, to: i + 2, ch: text[i + 1] });
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // Inline code span: `...`, ``...``, etc.
    if (c === 96) {
      let ticks = 1;
      while (i + ticks < to && text.charCodeAt(i + ticks) === 96) ticks++;
      let j = i + ticks, found = -1;
      while (j < to) {
        if (text.charCodeAt(j) === 96) {
          let t2 = 1;
          while (j + t2 < to && text.charCodeAt(j + t2) === 96) t2++;
          if (t2 === ticks) { found = j; break; }
          j += t2;
          continue;
        }
        j++;
      }
      if (found >= 0) {
        const end = found + ticks;
        push({
          type: 'style', kind: 'md-code', from: i, to: end,
          open: { from: i, to: i + ticks }, close: { from: found, to: end },
          inner: { from: i + ticks, to: found },
        });
        i = end;
        continue;
      }
      i += ticks;
      continue;
    }

    // Display $$...$$ on a single line or inline $...$
    if (c === 36) {
      if (text.charCodeAt(i + 1) === 36) {
        const close = text.indexOf('$$', i + 2);
        if (close > i + 2 && close + 2 <= to) {
          const body = { from: i + 2, to: close };
          push({ type: 'math', display: true, from: i, to: close + 2, body, tex: text.slice(body.from, body.to) });
          i = close + 2;
          continue;
        }
        i += 2;
        continue;
      }
      const close = findInlineDollar(text, i + 1, to);
      if (close > i + 1) {
        const body = { from: i + 1, to: close };
        push({ type: 'math', display: false, from: i, to: close + 1, body, tex: text.slice(body.from, body.to) });
        i = close + 1;
        continue;
      }
      i++;
      continue;
    }

    // Image ![alt](url)
    if (c === 33 && text.charCodeAt(i + 1) === 91) {
      const rb = findBracketClose(text, i + 1, to);
      if (rb > i + 1 && text.charCodeAt(rb + 1) === 40) {
        const target = parseLinkTarget(text, rb + 1, to);
        if (target) {
          push({ type: 'md-image', from: i, to: target.closeParen + 1, alt: text.slice(i + 2, rb), url: target.url });
          i = target.closeParen + 1;
          continue;
        }
      }
      i++;
      continue;
    }

    // Link [label](url)
    if (c === 91) {
      const rb = findBracketClose(text, i, to);
      if (rb > i && text.charCodeAt(rb + 1) === 40) {
        const target = parseLinkTarget(text, rb + 1, to);
        if (target) {
          const labelFrom = i + 1, labelTo = rb;
          push({
            type: 'md-link', from: i, to: target.closeParen + 1, url: target.url,
            open: { from: i, to: labelFrom }, close: { from: labelTo, to: target.closeParen + 1 },
            inner: { from: labelFrom, to: labelTo },
          });
          scanInline(text, labelFrom, labelTo, push);
          i = target.closeParen + 1;
          continue;
        }
      }
      i++;
      continue;
    }

    // Autolink <https://...> or <http://...>
    if (c === 60) {
      const gt = text.indexOf('>', i + 1);
      if (gt > i + 1 && gt < to) {
        const candidate = text.slice(i + 1, gt);
        if (/^https?:\/\/\S+$/i.test(candidate)) {
          push({ type: 'md-autolink', from: i, to: gt + 1, url: candidate });
          i = gt + 1;
          continue;
        }
      }
      i++;
      continue;
    }

    // Strikethrough ~~...~~
    if (c === 126 && text.charCodeAt(i + 1) === 126) {
      if (i + 2 < to && !/\s/.test(text[i + 2])) {
        const close = findInlineClose(text, i + 2, to, '~~', false);
        if (close > i + 2) {
          push({
            type: 'style', kind: 'strike', from: i, to: close + 2,
            open: { from: i, to: i + 2 }, close: { from: close, to: close + 2 },
            inner: { from: i + 2, to: close },
          });
          scanInline(text, i + 2, close, push);
          i = close + 2;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // Bold+Italic / Bold / Italic (* or _)
    if (c === 42 || c === 95) {
      const isUnder = c === 95;
      let run = 1;
      while (i + run < to && text.charCodeAt(i + run) === c) run++;
      if (run <= 3 && (!isUnder || !isWord(text[i - 1])) && i + run < to && !/\s/.test(text[i + run])) {
        const kind = run === 3 ? 'bi' : run === 2 ? 'b' : 'em';
        const delim = text.slice(i, i + run);
        const close = findInlineClose(text, i + run, to, delim, isUnder);
        if (close > i + run) {
          push({
            type: 'style', kind, from: i, to: close + run,
            open: { from: i, to: i + run }, close: { from: close, to: close + run },
            inner: { from: i + run, to: close },
          });
          scanInline(text, i + run, close, push);
          i = close + run;
          continue;
        }
      }
      i += run;
      continue;
    }

    i++;
  }
}

/** Collect line descriptors { from, to, text } for text starting at `offset`. */
function lineAt(text, pos) {
  const nl = text.indexOf('\n', pos);
  const to = nl < 0 ? text.length : nl;
  const line = text.slice(pos, to);
  return { from: pos, to, text: line, next: nl < 0 ? text.length : nl + 1 };
}

/** Parse optional YAML frontmatter starting at offset 0. Returns bodyFrom offset. */
function findFrontmatterEnd(text) {
  if (!/^---[ \t]*\r?\n/.test(text)) return 0;
  const first = lineAt(text, 0);
  let pos = first.next;
  while (pos < text.length) {
    const l = lineAt(text, pos);
    if (/^(?:---|\.\.\.)[ \t]*\r?$/.test(l.text)) return l.next;
    pos = l.next;
  }
  return 0;
}

/** Scan a line body (after optional blockquote prefix) for heading/hr/list/inline. */
function scanLineContent(text, from, to, push) {
  if (to > from && text.charCodeAt(to - 1) === 13) to--;
  const line = text.slice(from, to);
  if (!line.trim()) return;
  if (HR_RE.test(line)) {
    push({ type: 'md-hr', from, to });
    return;
  }
  const hm = ATX_HEAD.exec(line);
  if (hm) {
    const innerFrom = from + hm[1].length;
    const innerTo = innerFrom + hm[3].length;
    push({
      type: 'md-heading', level: hm[2].length, from, to,
      open: { from, to: innerFrom }, close: { from: innerTo, to },
      inner: { from: innerFrom, to: innerTo },
    });
    scanInline(text, innerFrom, innerTo, push);
    return;
  }
  const tm = TASK_RE.exec(line);
  if (tm) {
    const prefixEnd = from + tm[0].length;
    const checkFrom = from + tm[0].indexOf('[') + 1;
    push({
      type: 'md-item', kind: 'task', checked: tm[3] !== ' ',
      checkFrom, checkTo: checkFrom + 1, from, to: prefixEnd, indent: indentOf(tm[1]),
    });
    scanInline(text, prefixEnd, to, push);
    return;
  }
  const um = UL_RE.exec(line);
  if (um) {
    const prefixEnd = from + um[0].length;
    push({ type: 'md-item', kind: 'ul', from, to: prefixEnd, indent: indentOf(um[1]) });
    scanInline(text, prefixEnd, to, push);
    return;
  }
  const om = OL_RE.exec(line);
  if (om) {
    const prefixEnd = from + om[0].length;
    push({ type: 'md-item', kind: 'ol', marker: om[2], from, to: prefixEnd, indent: indentOf(om[1]) });
    scanInline(text, prefixEnd, to, push);
    return;
  }
  scanInline(text, from, to, push);
}

/**
 * Scan a Markdown document into a flat, position-sorted token list matching scan()'s return shape.
 */
export function scanMarkdown(text) {
  const n = text.length;
  const tokens = [];
  const push = (t) => { tokens.push(t); return t; };
  const bodyFrom = findFrontmatterEnd(text);
  let pos = bodyFrom;

  while (pos < n) {
    const l = lineAt(text, pos);
    const trimmed = l.text.trim();

    // 1. Fenced code block (``` or ~~~)
    const fm = FENCE_OPEN.exec(l.text);
    if (fm && (fm[2][0] !== '`' || !fm[3].includes('`'))) {
      const ch = fm[2][0], len = fm[2].length;
      const closeRe = new RegExp(`^[ \\t]{0,3}${ch}{${len},}[ \\t]*\\r?$`);
      let cur = l.next, blockTo = l.to, closeFrom = l.to, closeTo = l.to;
      while (cur < n) {
        const nl = lineAt(text, cur);
        if (closeRe.test(nl.text)) {
          blockTo = nl.to;
          closeFrom = nl.from;
          closeTo = nl.to;
          pos = nl.next;
          break;
        }
        blockTo = nl.to;
        cur = nl.next;
        if (cur >= n) { pos = n; closeFrom = closeTo = blockTo; }
      }
      if (l.next >= n) pos = n;
      push({
        type: 'md-codeblock', from: l.from, to: blockTo,
        lang: fm[3].trim().split(/\s+/)[0] || '',
        openFrom: l.from, openTo: l.to, closeFrom, closeTo,
      });
      continue;
    }

    // 2. Display math: $$...$$ (single or multi-line) or \[...\]
    if (trimmed.startsWith('$$')) {
      const lead = l.text.indexOf('$$');
      const startOff = l.from + lead;
      const restClose = l.text.indexOf('$$', lead + 2);
      if (restClose >= lead + 2 && restClose + 2 === l.text.trimEnd().length) {
        const body = { from: startOff + 2, to: l.from + restClose };
        push({ type: 'math', display: true, from: startOff, to: l.from + restClose + 2, body, tex: text.slice(body.from, body.to) });
        pos = l.next;
        continue;
      }
      if (trimmed === '$$' || trimmed.slice(2).trim().length >= 0 && restClose < 0) {
        let cur = l.next, found = -1, endOff = -1;
        while (cur < n) {
          const nl = lineAt(text, cur);
          const ci = nl.text.indexOf('$$');
          if (ci >= 0) {
            found = nl.from + ci;
            endOff = found + 2;
            pos = nl.next;
            break;
          }
          cur = nl.next;
        }
        if (found >= 0) {
          const body = { from: startOff + 2, to: found };
          push({ type: 'math', display: true, from: startOff, to: endOff, body, tex: text.slice(body.from, body.to) });
          continue;
        }
      }
    }
    if (trimmed.startsWith('\\[')) {
      const lead = l.text.indexOf('\\[');
      const startOff = l.from + lead;
      const restClose = l.text.indexOf('\\]', lead + 2);
      if (restClose >= lead + 2 && restClose + 2 === l.text.trimEnd().length) {
        const body = { from: startOff + 2, to: l.from + restClose };
        push({ type: 'math', display: true, from: startOff, to: l.from + restClose + 2, body, tex: text.slice(body.from, body.to) });
        pos = l.next;
        continue;
      }
      if (restClose < 0) {
        let cur = l.next, found = -1, endOff = -1;
        while (cur < n) {
          const nl = lineAt(text, cur);
          const ci = nl.text.indexOf('\\]');
          if (ci >= 0) {
            found = nl.from + ci;
            endOff = found + 2;
            pos = nl.next;
            break;
          }
          cur = nl.next;
        }
        if (found >= 0) {
          const body = { from: startOff + 2, to: found };
          push({ type: 'math', display: true, from: startOff, to: endOff, body, tex: text.slice(body.from, body.to) });
          continue;
        }
      }
    }

    // 3. GFM pipe table
    if (l.text.includes('|') && l.next < n) {
      const sepLine = lineAt(text, l.next);
      if (sepLine.text.includes('|') && TABLE_SEP.test(sepLine.text)) {
        const headerTrim = l.text.trim();
        const indent = /^[ \t]*/.exec(l.text)[0];
        const hasLeadPipe = headerTrim.startsWith('|');
        const hasTrailPipe = headerTrim.length > (hasLeadPipe ? 1 : 0)
          && headerTrim.endsWith('|') && !isEscapedChar(headerTrim, headerTrim.length - 1);
        const headerCells = splitTableRowRanges(l.text, 0, { hasLeadPipe, hasTrailPipe, indentLen: indent.length });
        const aligns = splitTableRow(sepLine.text).map((c) => {
          const left = c.startsWith(':'), right = c.endsWith(':');
          return left && right ? 'center' : right ? 'right' : 'left';
        });
        if (headerCells.length === aligns.length) {
          const header = headerCells.map((c) => c.text);
          const cols = header.length;
          const lineEnd = (ln) => (ln.text.endsWith('\r') ? ln.to - 1 : ln.to);
          const sepEnd = lineEnd(sepLine);
          const rowOpts = { hasLeadPipe, hasTrailPipe, cols, indentLen: indent.length };
          const rows = [];
          const rowCells = [];
          const rowEnds = [];
          let lastTo = sepEnd;
          let cur = sepLine.next;
          while (cur < n) {
            const rl = lineAt(text, cur);
            if (
              !rl.text.trim() || !rl.text.includes('|') || FENCE_OPEN.test(rl.text) || ATX_HEAD.test(rl.text)
              || QUOTE_RE.test(rl.text) || UL_RE.test(rl.text) || OL_RE.test(rl.text) || /^[ \t]*(?:\$\$|\\\[)/.test(rl.text)
            ) break;
            const cells = splitTableRowRanges(rl.text, rl.from - l.from, rowOpts);
            rowCells.push(cells);
            rows.push(cells.map((c) => c.text));
            const rlEnd = lineEnd(rl);
            rowEnds.push(rlEnd - l.from);
            lastTo = rlEnd;
            cur = rl.next;
          }
          let rowAdd;
          if (hasLeadPipe && hasTrailPipe) rowAdd = indent + '|' + '  |'.repeat(cols);
          else if (hasLeadPipe) rowAdd = indent + '|' + Array(cols).fill('  ').join('|');
          else if (hasTrailPipe) rowAdd = indent + Array(cols).fill('  ').join('|') + '|';
          else rowAdd = indent + Array(cols).fill(' ').join('|');
          push({
            type: 'md-table', from: l.from, to: lastTo,
            header, aligns, rows,
            headerCells, rowCells,
            headerEnd: sepEnd - l.from,
            rowEnds, rowAdd,
          });
          pos = cur;
          continue;
        }
      }
    }

    // 4. Blockquote
    const qm = QUOTE_RE.exec(l.text);
    if (qm) {
      const prefixEnd = l.from + qm[1].length;
      const depth = (qm[1].match(/>/g) || []).length;
      push({ type: 'md-quote', from: l.from, to: prefixEnd, lineFrom: l.from, lineTo: l.to, depth });
      scanLineContent(text, prefixEnd, l.to, push);
      pos = l.next;
      continue;
    }

    // 5. Heading, HR, list item, or regular paragraph line
    scanLineContent(text, l.from, l.to, push);
    pos = l.next;
  }

  tokens.sort((a, b) => a.from - b.from || b.to - a.to);
  return { tokens, envs: [], bodyFrom, tail: -1, meta: EMPTY_META, theoremNames: {}, titleSrc: {} };
}

/** Render a Markdown inline snippet to safe HTML (never passes raw HTML tags through). */
export function mdInlineToHtml(src) {
  const s = String(src || '');
  const toks = [];
  scanInline(s, 0, s.length, (t) => toks.push(t));
  toks.sort((a, b) => a.from - b.from || b.to - a.to);

  function renderRange(from, to) {
    let html = '', at = from;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.from < at) continue;
      if (t.from >= to) break;
      if (t.to > to) continue;
      html += esc(s.slice(at, t.from));
      switch (t.type) {
        case 'math':
          html += renderMath(t.tex, !!t.display);
          break;
        case 'md-escape':
          html += esc(t.ch);
          break;
        case 'style':
          if (t.kind === 'md-code') html += `<code class="tv-md-code">${esc(s.slice(t.inner.from, t.inner.to))}</code>`;
          else if (t.kind === 'bi') html += `<strong><em>${renderRange(t.inner.from, t.inner.to)}</em></strong>`;
          else if (t.kind === 'b') html += `<strong>${renderRange(t.inner.from, t.inner.to)}</strong>`;
          else if (t.kind === 'em') html += `<em>${renderRange(t.inner.from, t.inner.to)}</em>`;
          else if (t.kind === 'strike') html += `<del>${renderRange(t.inner.from, t.inner.to)}</del>`;
          else html += renderRange(t.inner.from, t.inner.to);
          break;
        case 'md-link': {
          const inner = renderRange(t.inner.from, t.inner.to);
          const safe = /^(?:https?:\/\/|mailto:)/i.test(t.url) ? ` data-href="${esc(t.url)}"` : ` data-input="${esc(t.url)}"`;
          html += `<span class="tv-link"${safe} title="${esc(t.url)}">${inner}</span>`;
          break;
        }
        case 'md-autolink':
          html += `<span class="tv-link tv-tt" data-href="${esc(t.url)}">${esc(t.url)}</span>`;
          break;
        case 'md-image':
          html += `<span class="tv-input">${esc(t.alt || t.url)}</span>`;
          break;
        default:
          html += esc(s.slice(t.from, t.to));
      }
      at = t.to;
    }
    html += esc(s.slice(at, to));
    return html;
  }
  return renderRange(0, s.length);
}

/** Render a GFM pipe table token using TeX Eye's booktabs-style table classes. */
export function mdTableHtml(tok) {
  const cols = tok.header.length;
  const alignStyle = (i) => {
    const a = tok.aligns[i];
    return a === 'center' || a === 'right' ? ` style="text-align:${a}"` : '';
  };
  const addAttr = tok.rowAdd != null ? ` data-add="${esc(tok.rowAdd)}"` : '';
  const headRowAttr = tok.headerEnd != null ? ` data-end="${tok.headerEnd}" data-n="${cols}"${addAttr}` : '';
  let html = `<table class="tv-table tv-md-table"><thead><tr class="tv-rule-heavy"${headRowAttr}>`;
  for (let i = 0; i < cols; i++) {
    const c = tok.headerCells && tok.headerCells[i];
    const cellAttr = c ? ` data-c="${c.from}:${c.to}"` : '';
    html += `<th${alignStyle(i)}${cellAttr}>${mdInlineToHtml(tok.header[i] || '')}</th>`;
  }
  html += '</tr></thead><tbody>';
  for (let r = 0; r < tok.rows.length; r++) {
    const row = tok.rows[r];
    const cls = [];
    if (r === 0) cls.push('tv-rule-light');
    if (r === tok.rows.length - 1) cls.push('tv-rule-bottom-heavy');
    const clsAttr = cls.length ? ` class="${cls.join(' ')}"` : '';
    const rowEnd = tok.rowEnds && tok.rowEnds[r];
    const rowAttr = rowEnd != null ? ` data-end="${rowEnd}" data-n="${cols}"${addAttr}` : '';
    html += `<tr${clsAttr}${rowAttr}>`;
    const rcells = tok.rowCells && tok.rowCells[r];
    for (let i = 0; i < cols; i++) {
      const c = rcells && rcells[i];
      const cellAttr = c ? ` data-c="${c.from}:${c.to}"` : '';
      html += `<td${alignStyle(i)}${cellAttr}>${mdInlineToHtml(row[i] || '')}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  return html;
}

/**
 * Insert an empty body row above or below DOM row `rowIndex` (`0` = header, `1..rows.length` = body).
 * Returns an atomic single-line edit `{ from, to, insert, focus }` relative to `tok.from`, or `null`.
 */
export function mdTableInsertRow(tableSrc, tok, rowIndex, dir) {
  if (!tok || !Array.isArray(tok.rows) || !Array.isArray(tok.rowEnds) || tok.headerEnd == null || tok.rowAdd == null) {
    return null;
  }
  if (dir !== 'above' && dir !== 'below') return null;
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex > tok.rows.length) return null;
  if (dir === 'above' && rowIndex === 0) return null;

  const nl = tableSrc.includes('\r\n') ? '\r\n' : '\n';
  let at, focusRow;
  if (dir === 'below') {
    at = rowIndex === 0 ? tok.headerEnd : tok.rowEnds[rowIndex - 1];
    focusRow = rowIndex + 1;
  } else {
    at = rowIndex === 1 ? tok.headerEnd : tok.rowEnds[rowIndex - 2];
    focusRow = rowIndex;
  }
  if (at == null || at < 0 || at > tableSrc.length) return null;
  return { from: at, to: at, insert: nl + tok.rowAdd, focus: { r: focusRow, c: 0 } };
}

/**
 * Delete body row `rowIndex` (`1..rows.length`); returns `null` for the header row (`0`) or out of range.
 * Returns an atomic single-line removal `{ from, to, insert: '', focus }` relative to `tok.from`, or `null`.
 */
export function mdTableDeleteRow(tableSrc, tok, rowIndex) {
  if (!tok || !Array.isArray(tok.rows) || !Array.isArray(tok.rowEnds) || tok.headerEnd == null) {
    return null;
  }
  if (!Number.isInteger(rowIndex) || rowIndex < 1 || rowIndex > tok.rows.length) return null;

  const from = rowIndex === 1 ? tok.headerEnd : tok.rowEnds[rowIndex - 2];
  const to = tok.rowEnds[rowIndex - 1];
  if (from == null || to == null || from < 0 || to > tableSrc.length || from >= to) return null;
  const slice = tableSrc.slice(from, to);
  if (!slice.startsWith('\r\n') && !slice.startsWith('\n')) return null;

  const remaining = tok.rows.length - 1;
  const focus = { r: remaining > 0 ? Math.min(rowIndex, remaining) : 0, c: 0 };
  return { from, to, insert: '', focus };
}

/** Shared raw-line column mutation helper preserving line endings, indent, outer pipes, escapes, and code spans. */
function mutateTableCols(tableSrc, tok, mutateCells) {
  const cols = tok.header.length;
  const parts = tableSrc.split(/(\r\n|\n)/);
  const lineCount = parts.length >= 3 && parts[parts.length - 1] === ''
    ? (parts.length - 1) / 2
    : Math.ceil(parts.length / 2);
  if (lineCount < 2) return null;

  const headerLine = parts[0];
  const headerTrim = headerLine.trim();
  const indent = /^[ \t]*/.exec(headerLine)[0];
  const hasLeadPipe = headerTrim.startsWith('|');
  const hasTrailPipe = headerTrim.length > (hasLeadPipe ? 1 : 0)
    && headerTrim.endsWith('|') && !isEscapedChar(headerTrim, headerTrim.length - 1);
  const headerOpts = { hasLeadPipe, hasTrailPipe, indentLen: indent.length };
  const rowOpts = { hasLeadPipe, hasTrailPipe, cols, indentLen: indent.length };

  const parsed = [];
  for (let i = 0; i < lineCount; i++) {
    const line = parts[i * 2];
    const raw = splitTableRowRaw(line, i === 0 ? headerOpts : rowOpts);
    const cells = raw.ranges.map(([a, b]) => line.slice(a, b));
    const pad = i === 1 ? ' --- ' : '  ';
    while (cells.length < cols) cells.push(pad);
    mutateCells(cells, i);
    const lineIndent = raw.stripLead ? line.slice(0, raw.wsLo) : line.slice(0, raw.indentStart);
    const trailWs = raw.stripTrail ? line.slice(raw.wsHi, raw.crEnd) : '';
    parsed.push({ cells, lineIndent, trailWs });
  }

  const newHeader = parsed[0].cells;
  let outLeadPipe = hasLeadPipe;
  let outTrailPipe = hasTrailPipe;
  if (newHeader.length === 1 && !outLeadPipe && !outTrailPipe) {
    outLeadPipe = true;
    outTrailPipe = true;
  } else {
    if (!outLeadPipe && newHeader.length > 0 && newHeader[0].trim() === '') outLeadPipe = true;
    if (!outTrailPipe && newHeader.length > 0 && newHeader[newHeader.length - 1].trim() === '') outTrailPipe = true;
  }

  for (let i = 0; i < lineCount; i++) {
    const { cells, lineIndent, trailWs } = parsed[i];
    const safeCells = cells.map((cell, ci) => {
      const followedByPipe = ci < cells.length - 1 || outTrailPipe;
      return followedByPipe && /(?<!\\)(?:\\\\)*\\$/.test(cell) ? cell + ' ' : cell;
    });
    parts[i * 2] = lineIndent + (outLeadPipe ? '|' : '') + safeCells.join('|') + (outTrailPipe ? '|' : '') + trailWs;
  }
  return parts.join('');
}

/**
 * Insert a column to the `'left'` or `'right'` of `colIndex` (`0..cols-1`).
 * Preserves existing raw cell slices, alignments, escaped pipes, code-span pipes, indent, and EOLs.
 */
export function mdTableInsertCol(tableSrc, tok, colIndex, dir, activeRow = 0) {
  if (!tok || !Array.isArray(tok.header) || !Array.isArray(tok.rows)) return null;
  if (dir !== 'left' && dir !== 'right') return null;
  const cols = tok.header.length;
  if (cols < 1 || !Number.isInteger(colIndex) || colIndex < 0 || colIndex >= cols) return null;

  const insertAt = dir === 'left' ? colIndex : colIndex + 1;
  const nextSrc = mutateTableCols(tableSrc, tok, (cells, lineIdx) => {
    cells.splice(insertAt, 0, lineIdx === 1 ? ' --- ' : '  ');
  });
  if (nextSrc == null) return null;
  const r = Number.isFinite(activeRow) ? Math.max(0, Math.min(Math.trunc(activeRow), tok.rows.length)) : 0;
  return { from: 0, to: tableSrc.length, insert: nextSrc, focus: { r, c: insertAt } };
}

/**
 * Delete column `colIndex` (`0..cols-1`); returns `null` when only 1 column remains or out of range.
 * Preserves remaining raw cell slices, alignments, escaped pipes, code-span pipes, indent, and EOLs.
 */
export function mdTableDeleteCol(tableSrc, tok, colIndex, activeRow = 0) {
  if (!tok || !Array.isArray(tok.header) || !Array.isArray(tok.rows)) return null;
  const cols = tok.header.length;
  if (cols <= 1 || !Number.isInteger(colIndex) || colIndex < 0 || colIndex >= cols) return null;

  const nextSrc = mutateTableCols(tableSrc, tok, (cells) => {
    cells.splice(colIndex, 1);
  });
  if (nextSrc == null) return null;
  const r = Number.isFinite(activeRow) ? Math.max(0, Math.min(Math.trunc(activeRow), tok.rows.length)) : 0;
  return { from: 0, to: tableSrc.length, insert: nextSrc, focus: { r, c: Math.min(colIndex, cols - 2) } };
}

