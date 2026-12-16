// The difference between two versions of a paper, found the way a reader would look for it: first which lines
// are not in both, then, within those, which words. A differ that goes character by character from one end
// gives up between versions that are far apart (ten commits of a draft) and calls the whole file changed;
// lines that did not change hold everything else in place, however much did.
import { diff, Change } from '@codemirror/merge';

// A command with its backslash, a number with its decimal point, a word, a run of white space, or one other character.
const TOKEN = /\\[a-zA-Z@]+\*?|\d+(?:[.,]\d+)*|[\p{L}\p{N}_]+|\s+|[^]/gu;
const LINE = /[^\n]*\n|[^\n]+$/g;
const PARA = /\n[ \t]*\n/;
// Only a short plain word may be absorbed into a surrounding rewrite; never punctuation, math ($), commands (\) or braces.
const PLAIN_WORD = /^[\p{L}\p{N}'-]+$/u;
const FIRST = 0x100, LAST = 0xd7ff;        // one character for each distinct piece, short of the surrogates

/** The difference between two lists of strings, in items. Null when they hold more distinct strings than fit. */
function pieces(as, bs, conf) {
  const codes = new Map();
  let next = FIRST, full = false;
  const encode = (parts) => {
    let s = '';
    for (const p of parts) {
      let c = codes.get(p);
      if (c === undefined) { if (next > LAST) { full = true; return ''; } codes.set(p, c = next++); }
      s += String.fromCharCode(c);
    }
    return s;
  };
  const ca = encode(as), cb = encode(bs);
  return full ? null : diff(ca, cb, conf);
}

/** Where each item of a list starts in the text they make up, and where the last one ends. */
function starts(parts) {
  const at = new Array(parts.length + 1);
  at[0] = 0;
  for (let i = 0; i < parts.length; i++) at[i + 1] = at[i] + parts[i].length;
  return at;
}

/**
 * Two sentences that say different things still share their "the" and their "of". Kept as common text, such
 * words cut a rewritten passage into shreds: a struck phrase, a word that stayed, a new phrase, and so on. An
 * unchanged stretch that is shorter than the changes on both sides of it is such a coincidence, not text that
 * stayed: it goes into the change, which then reads as one passage replaced by another.
 */
function settle(changes, a, b) {
  const size = (c) => Math.max(c.toA - c.fromA, c.toB - c.fromB);
  for (let again = true; again && changes.length > 1;) {
    again = false;
    const out = [changes[0]];
    for (let i = 1; i < changes.length; i++) {
      const p = out[out.length - 1], c = changes[i];
      const gap = a.slice(p.toA, c.fromA), gapB = b.slice(p.toB, c.fromB), mid = gap.trim();
      let merge = false;
      if (!mid) {
        // Pure whitespace merges (except paragraph breaks, or a line break crossing into a LaTeX command).
        const cmdBreak = (gap.includes('\n') || gapB.includes('\n')) && (a[c.fromA] === '\\' || b[c.fromB] === '\\');
        merge = !PARA.test(gap) && !PARA.test(gapB) && !cmdBreak;
      } else if (mid.length <= 8 && PLAIN_WORD.test(mid) && p.toA > p.fromA && c.toA > c.fromA && (p.toB > p.fromB || c.toB > c.fromB)) {
        merge = mid.length <= Math.min(size(p), size(c)) && mid.length * 3 <= size(p) + size(c);
      }
      if (merge) {
        out[out.length - 1] = { fromA: p.fromA, toA: c.toA, fromB: p.fromB, toB: c.toB, ia0: p.ia0, ia1: c.ia1, ib0: p.ib0, ib1: c.ib1 };
        again = true;
      } else out.push(c);
    }
    changes = out;
  }
  return changes;
}

/** Emit raw whitespace differences inside a matched token range so every unchanged gap stays byte-identical. */
function emitWhitespaceGaps(ta, tb, oa, ob, ia0, ia1, ib0, baseA, baseB, out) {
  for (let k = 0, n = ia1 - ia0; k < n; k++) {
    const i = ia0 + k, j = ib0 + k;
    if (ta[i] !== tb[j]) out.push(new Change(baseA + oa[i], baseA + oa[i + 1], baseB + ob[j], baseB + ob[j + 1]));
  }
}

/** The words that differ between a and b, which stand at baseA and baseB of the whole texts. */
function words(a, b, baseA, baseB, out) {
  const ta = a.match(TOKEN) || [], tb = b.match(TOKEN) || [];
  // Treat soft line breaks and spaces as equal, and normalize paragraph breaks (\n\n vs \n  \n), before settle().
  const key = (t) => (/^\s+$/.test(t) ? (PARA.test(t) ? '\n\n' : ' ') : t);
  const d = pieces(ta.map(key), tb.map(key), { timeout: 250 });
  if (!d) {
    const found = diff(a, b, { scanLimit: 2000, timeout: 200 }).map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }));
    for (const c of settle(found, a, b)) out.push(new Change(baseA + c.fromA, baseA + c.toA, baseB + c.fromB, baseB + c.toB));
    return;
  }
  const oa = starts(ta), ob = starts(tb);
  const raw = d.map((c) => ({ fromA: oa[c.fromA], toA: oa[c.toA], fromB: ob[c.fromB], toB: ob[c.toB], ia0: c.fromA, ia1: c.toA, ib0: c.fromB, ib1: c.toB }));
  const settled = settle(raw, a, b);
  let ia = 0, ib = 0;
  for (const c of settled) {
    emitWhitespaceGaps(ta, tb, oa, ob, ia, c.ia0, ib, baseA, baseB, out);
    out.push(new Change(baseA + c.fromA, baseA + c.toA, baseB + c.fromB, baseB + c.toB));
    ia = c.ia1; ib = c.ib1;
  }
  emitWhitespaceGaps(ta, tb, oa, ob, ia, ta.length, ib, baseA, baseB, out);
}

/**
 * The changes from a to b, each a whole number of words, in the positions of the two texts.
 * Every gap between consecutive changes is strictly byte-identical in a and b.
 */
export function textDiff(a, b) {
  const out = [];
  if (a === b) return out;
  // Strip identical leading and trailing whole lines first so local edits on large papers skip unchanged regions.
  let p = 0;
  const minLen = Math.min(a.length, b.length);
  while (p < minLen && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  p = p > 0 ? a.lastIndexOf('\n', p - 1) + 1 : 0;
  let aEnd = a.length, bEnd = b.length;
  while (aEnd > p && bEnd > p && a.charCodeAt(aEnd - 1) === b.charCodeAt(bEnd - 1)) { aEnd--; bEnd--; }
  if (aEnd < a.length && ((aEnd > p && a.charCodeAt(aEnd - 1) !== 10) || (bEnd > p && b.charCodeAt(bEnd - 1) !== 10))) {
    const nl = a.indexOf('\n', aEnd);
    const advance = nl >= 0 ? nl + 1 - aEnd : a.length - aEnd;
    aEnd += advance; bEnd += advance;
  }
  const subA = a.slice(p, aEnd), subB = b.slice(p, bEnd);
  if (subA === subB) return out;
  const la = subA.match(LINE) || [], lb = subB.match(LINE) || [];
  const d = la.length + lb.length > 6 ? pieces(la, lb, { timeout: 500 }) : null;
  if (!d) { words(subA, subB, p, p, out); return out; }
  const oa = starts(la), ob = starts(lb);
  for (const c of d) words(subA.slice(oa[c.fromA], oa[c.toA]), subB.slice(ob[c.fromB], ob[c.toB]), p + oa[c.fromA], p + ob[c.fromB], out);
  return out;
}
