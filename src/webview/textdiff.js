// The difference between two versions of a paper, found the way a reader would look for it: first which lines
// are not in both, then, within those, which words. A differ that goes character by character from one end
// gives up between versions that are far apart (ten commits of a draft) and calls the whole file changed;
// lines that did not change hold everything else in place, however much did.
import { diff, Change } from '@codemirror/merge';

// A command with its backslash, a number with its decimal point, a word, a run of white space, or one other character.
const TOKEN = /\\[a-zA-Z@]+\*?|\d+(?:[.,]\d+)*|[\p{L}\p{N}_]+|\s+|[^]/gu;
const LINE = /[^\n]*\n|[^\n]+$/g;
const PARA = /\n[ \t]*\r?\n/;
// Only a short plain word may be absorbed into a surrounding rewrite; never punctuation, math ($), commands (\) or braces.
const PLAIN_WORD = /^[\p{L}\p{N}'-]+$/u;
const FIRST = 0x100, LAST = 0xd7ff;        // one character for each distinct piece, short of the surrogates

/**
 * Stabilize duplicate matches left behind by bidirectional Myers diff (which jumps between equal-cost
 * occurrences when edit lengths change). Shifts each non-skip, non-break unchanged gap toward the side
 * that actually removed/changed text (or left when tied) without crossing a break.
 */
function canonicalize(a, b, changes, skip, breaks) {
  if (!changes.length) return changes;
  let cur = changes.map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }));
  const movable = (lo, hi) => {
    let any = false;
    for (let i = lo; i < hi; i++) {
      const code = a.charCodeAt(i);
      if (breaks.has(code)) return false;
      if (!skip.has(code)) any = true;
    }
    return any;
  };
  const findFirst = (s, gap, lo, hi) => {
    let start = lo;
    for (let i = hi - 1; i >= lo; i--) if (breaks.has(s.charCodeAt(i))) { start = i + 1; break; }
    const at = s.indexOf(gap, start);
    return at >= 0 && at < hi ? at : -1;
  };
  const findLast = (s, gap, lo, hi) => {
    let end = hi;
    for (let i = lo; i < hi; i++) if (breaks.has(s.charCodeAt(i))) { end = i; break; }
    if (end - lo < gap.length) return -1;
    const at = s.lastIndexOf(gap, end - gap.length);
    return at > lo ? at : -1;
  };
  const compact = (items) => {
    const out = [];
    for (const c of items) {
      while (c.fromA < c.toA && c.fromB < c.toB && a.charCodeAt(c.fromA) === b.charCodeAt(c.fromB)) { c.fromA++; c.fromB++; }
      while (c.fromA < c.toA && c.fromB < c.toB && a.charCodeAt(c.toA - 1) === b.charCodeAt(c.toB - 1)) { c.toA--; c.toB--; }
      if (c.fromA < c.toA || c.fromB < c.toB) out.push(c);
    }
    return out;
  };
  // Drop any empty/untrimmed changes left by @codemirror/merge normalize() before shifting.
  cur = compact(cur);
  // Bounded fixpoint so secondary shifts unlocked by compact() or one-sided transitions converge idempotently.
  for (let pass = 0; pass < 6 && cur.length > 1; pass++) {
    let moved = false;
    // Pass 1 (right-to-left): when only the right change touches the old/new side, pull the gap toward it.
    for (let i = cur.length - 1; i >= 1; i--) {
      const p = cur[i - 1], c = cur[i], gapLen = c.fromA - p.toA;
      if (!gapLen || !movable(p.toA, c.fromA)) continue;
      const pDel = p.toA > p.fromA, pIns = p.toB > p.fromB, cDel = c.toA > c.fromA, cIns = c.toB > c.fromB;
      if (!pDel && cDel && cIns) {
        const at = findLast(b, b.slice(p.toB, c.fromB), p.toB, c.toB);
        if (at >= 0) { p.toB = at; c.fromB = at + gapLen; moved = true; }
      } else if (!pIns && cIns && cDel) {
        const at = findLast(a, a.slice(p.toA, c.fromA), p.toA, c.toA);
        if (at >= 0) { p.toA = at; c.fromA = at + gapLen; moved = true; }
      }
    }
    if (moved) cur = compact(cur);
    let movedLeft = false;
    // Pass 2 (left-to-right): otherwise anchor gaps at their earliest occurrence so typing downstream never jumps them.
    for (let i = 1; i < cur.length; i++) {
      const p = cur[i - 1], c = cur[i], gapLen = c.fromA - p.toA;
      if (!gapLen || !movable(p.toA, c.fromA)) continue;
      const pDel = p.toA > p.fromA, pIns = p.toB > p.fromB, cDel = c.toA > c.fromA, cIns = c.toB > c.fromB;
      if (pIns && !(!pDel && cDel)) {
        const at = findFirst(b, b.slice(p.toB, c.fromB), p.fromB, p.toB);
        if (at >= 0) { p.toB = at; c.fromB = at + gapLen; movedLeft = true; }
      }
      if (pDel && !(!pIns && cIns)) {
        const at = findFirst(a, a.slice(p.toA, c.fromA), p.fromA, p.toA);
        if (at >= 0) { p.toA = at; c.fromA = at + gapLen; movedLeft = true; }
      }
    }
    if (movedLeft) cur = compact(cur);
    if (!moved && !movedLeft) break;
  }
  return cur.map((c) => new Change(c.fromA, c.toA, c.fromB, c.toB));
}

/** Encode two string lists into single-character strings with skip/break code sets. Null if too many distinct items. */
function encodePieces(as, bs, isSkip, isBreak, keyFn) {
  const codes = new Map(), skip = new Set(), breaks = new Set();
  let next = FIRST, full = false;
  const encode = (parts) => {
    let s = '';
    for (const raw of parts) {
      const p = keyFn ? keyFn(raw) : raw;
      let c = codes.get(p);
      if (c === undefined) {
        if (next > LAST) { full = true; return ''; }
        c = next++;
        codes.set(p, c);
        if (isSkip && isSkip(p)) skip.add(c);
        if (isBreak && isBreak(p)) breaks.add(c);
      }
      s += String.fromCharCode(c);
    }
    return s;
  };
  const ca = encode(as);
  if (full) return null;
  const cb = encode(bs);
  return full ? null : { ca, cb, skip, breaks };
}

/** The difference between two lists of strings, in items. Null when they hold more distinct strings than fit. */
function pieces(as, bs, conf, isSkip, isBreak) {
  const enc = encodePieces(as, bs, isSkip, isBreak);
  if (!enc) return null;
  const found = diff(enc.ca, enc.cb, conf);
  return isSkip ? canonicalize(enc.ca, enc.cb, found, enc.skip, enc.breaks) : found;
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
  if (changes.length < 2) return changes;
  const size = (c) => Math.max(c.toA - c.fromA, c.toB - c.fromB);
  const canMerge = (p, c) => {
    const gap = a.slice(p.toA, c.fromA), gapB = b.slice(p.toB, c.fromB), mid = gap.trim();
    if (!mid) {
      // Pure whitespace merges (except paragraph breaks, or a line break crossing into a LaTeX command).
      const cmdBreak = (gap.includes('\n') || gapB.includes('\n')) && (a[c.fromA] === '\\' || b[c.fromB] === '\\');
      return !PARA.test(gap) && !PARA.test(gapB) && !cmdBreak;
    }
    return mid.length <= 8 && PLAIN_WORD.test(mid) && p.toA > p.fromA && c.toA > c.fromA && (p.toB > p.fromB || c.toB > c.fromB) &&
      mid.length <= Math.min(size(p), size(c)) && mid.length * 3 <= size(p) + size(c);
  };
  const out = [changes[0]];
  for (let i = 1; i < changes.length; i++) {
    out.push(changes[i]);
    while (out.length > 1 && canMerge(out[out.length - 2], out[out.length - 1])) {
      const c = out.pop(), p = out[out.length - 1];
      out[out.length - 1] = { fromA: p.fromA, toA: c.toA, fromB: p.fromB, toB: c.toB, ia0: p.ia0, ia1: c.ia1, ib0: p.ib0, ib1: c.ib1 };
    }
  }
  return out;
}

// Tokens eligible as Patience unique anchors: LaTeX commands or 2+ char words/numbers (never single punctuation or breaks).
const ANCHOR_TOKEN = /^(?:\\|[\p{L}\p{N}_]{2,})/u;

/** Extract non-whitespace tokens plus paragraph breaks (\n\n), omitting ordinary spaces so spaces can never outvote words. */
function keptTokens(s) {
  const keys = [], start = [], end = [];
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(s)) !== null) {
    const t = m[0];
    if (/^\s+$/.test(t)) {
      if (!PARA.test(t)) continue;
      keys.push('\n\n');
    } else {
      keys.push(t);
    }
    start.push(m.index);
    end.push(m.index + t.length);
  }
  return { keys, start, end };
}

/** Compute the Longest Increasing Subsequence of [iA, iB] pairs (already sorted by ascending iA). */
function pairLIS(pairs) {
  if (!pairs.length) return [];
  const tails = [], prev = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const y = pairs[i][1];
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < y) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const lis = new Array(tails.length);
  for (let k = tails.length - 1, cur = tails[tails.length - 1]; k >= 0; k--, cur = prev[cur]) lis[k] = pairs[cur];
  return lis;
}

/**
 * Patience-diff anchor pre-pass over encoded token strings: lock the LIS of unique anchor tokens first so
 * unique words always beat repeated stopwords and downstream keystrokes never flip equal-cost ties upstream.
 */
function patienceDiff(ca, cb, anchors, breaks, a0, a1, b0, b1, out, depth = 0) {
  while (a0 < a1 && b0 < b1 && ca.charCodeAt(a0) === cb.charCodeAt(b0)) { a0++; b0++; }
  while (a1 > a0 && b1 > b0 && ca.charCodeAt(a1 - 1) === cb.charCodeAt(b1 - 1)) { a1--; b1--; }
  if (a0 === a1 || b0 === b1) {
    if (a0 < a1 || b0 < b1) out.push(new Change(a0, a1, b0, b1));
    return;
  }
  if (depth < 64 && Date.now() <= deadline) {
    const posA = new Map(), posB = new Map();
    for (let i = a0; i < a1; i++) {
      const c = ca.charCodeAt(i);
      if (!anchors.has(c) && !breaks.has(c)) continue;
      posA.set(c, posA.has(c) ? -1 : i);
    }
    for (let j = b0; j < b1; j++) {
      const c = cb.charCodeAt(j);
      if ((!anchors.has(c) && !breaks.has(c)) || !(posA.get(c) >= 0)) continue;
      posB.set(c, posB.has(c) ? -1 : j);
    }
    const pairs = [];
    let uniqBreak = null;
    for (const [c, iA] of posA) {
      if (iA < 0) continue;
      const iB = posB.get(c);
      if (!(iB >= 0)) continue;
      const pair = [iA, iB];
      if (breaks.has(c)) uniqBreak = pair;
      else pairs.push(pair);
    }
    if (pairs.length || uniqBreak) {
      let lis = pairLIS(pairs);
      // Prefer keeping a unique paragraph break (\n\n) intact over 1-2 stray words crossing it.
      if (uniqBreak) {
        const [brA, brB] = uniqBreak;
        const pre = pairLIS(pairs.filter(([iA, iB]) => iA < brA && iB < brB));
        const post = pairLIS(pairs.filter(([iA, iB]) => iA > brA && iB > brB));
        if (pre.length + post.length + 3 >= lis.length) lis = [...pre, uniqBreak, ...post];
      }
      if (lis.length) {
        let pa = a0, pb = b0;
        for (const [iA, iB] of lis) {
          patienceDiff(ca, cb, anchors, breaks, pa, iA, pb, iB, out, depth + 1);
          pa = iA + 1; pb = iB + 1;
        }
        patienceDiff(ca, cb, anchors, breaks, pa, a1, pb, b1, out, depth + 1);
        return;
      }
    }
  }
  const found = diff(ca.slice(a0, a1), cb.slice(b0, b1), { timeout: within(250) });
  for (const c of found) out.push(new Change(a0 + c.fromA, a0 + c.toA, b0 + c.fromB, b0 + c.toB));
}

/** Emit raw whitespace/break differences across a matched kept-token stretch so every gap stays byte-identical. */
function emitMatchedGaps(a, b, sa, sb, ia0, ia1, ib0, curA, curB, endA, endB, baseA, baseB, out) {
  for (let k = 0, n = ia1 - ia0; k < n; k++) {
    const i = ia0 + k, j = ib0 + k;
    const gA = sa.start[i], gB = sb.start[j];
    if (a.slice(curA, gA) !== b.slice(curB, gB)) out.push(new Change(baseA + curA, baseA + gA, baseB + curB, baseB + gB));
    const tA = sa.end[i], tB = sb.end[j];
    if (a.slice(gA, tA) !== b.slice(gB, tB)) out.push(new Change(baseA + gA, baseA + tA, baseB + gB, baseB + tB));
    curA = tA; curB = tB;
  }
  if (a.slice(curA, endA) !== b.slice(curB, endB)) out.push(new Change(baseA + curA, baseA + endA, baseB + curB, baseB + endB));
}

// The time one textDiff call may take, shared by all its steps; @codemirror/merge treats 0 as none, hence at least 1.
let deadline = Infinity;
const within = (ms) => Math.max(1, Math.min(ms, deadline - Date.now()));

/** The words that differ between a and b, which stand at baseA and baseB of the whole texts. */
function words(a, b, baseA, baseB, out) {
  const sa = keptTokens(a), sb = keptTokens(b);
  const isBreak = (s) => s === '\n\n';
  const enc = encodePieces(sa.keys, sb.keys, isBreak, isBreak);
  if (!enc) {
    const found = diff(a, b, { scanLimit: 2000, timeout: within(200) }).map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }));
    for (const c of settle(found, a, b)) out.push(new Change(baseA + c.fromA, baseA + c.toA, baseB + c.fromB, baseB + c.toB));
    return;
  }
  const { ca, cb, skip, breaks } = enc;
  const anchors = new Set();
  for (let i = 0; i < sa.keys.length; i++) if (ANCHOR_TOKEN.test(sa.keys[i])) anchors.add(ca.charCodeAt(i));
  const rawDiff = [];
  patienceDiff(ca, cb, anchors, breaks, 0, ca.length, 0, cb.length, rawDiff);
  // Shift pure deletions/insertions left across identical tokens if that aligns them cleanly to a line start (e.g. \item).
  const startsLine = (s, pos) => pos === 0 || s.charCodeAt(pos - 1) === 10;
  for (let idx = 0; idx < rawDiff.length; idx++) {
    const c = rawDiff[idx];
    const minA = idx > 0 ? rawDiff[idx - 1].toA : 0;
    const minB = idx > 0 ? rawDiff[idx - 1].toB : 0;
    if (c.fromB === c.toB && c.toA > c.fromA && !startsLine(a, sa.start[c.fromA])) {
      let fa = c.fromA, ta = c.toA, fb = c.fromB;
      while (fa > minA && fb > minB && ca.charCodeAt(fa - 1) === ca.charCodeAt(ta - 1) && !breaks.has(ca.charCodeAt(fa - 1))) {
        fa--; ta--; fb--;
        if (startsLine(a, sa.start[fa]) && startsLine(a, sa.start[ta])) { rawDiff[idx] = new Change(fa, ta, fb, fb); break; }
      }
    } else if (c.fromA === c.toA && c.toB > c.fromB && !startsLine(b, sb.start[c.fromB])) {
      let fa = c.fromA, fb = c.fromB, tb = c.toB;
      while (fa > minA && fb > minB && cb.charCodeAt(fb - 1) === cb.charCodeAt(tb - 1) && !breaks.has(cb.charCodeAt(fb - 1))) {
        fa--; fb--; tb--;
        if (startsLine(b, sb.start[fb]) && startsLine(b, sb.start[tb])) { rawDiff[idx] = new Change(fa, fa, fb, tb); break; }
      }
    }
  }
  const d = canonicalize(ca, cb, rawDiff, skip, breaks);
  const toRaw = (cs) => cs.map((c) => {
    if (c.fromA < c.toA && c.fromB < c.toB) {
      return { fromA: sa.start[c.fromA], toA: sa.end[c.toA - 1], fromB: sb.start[c.fromB], toB: sb.end[c.toB - 1], ia0: c.fromA, ia1: c.toA, ib0: c.fromB, ib1: c.toB };
    }
    let fa = c.fromA > 0 ? sa.end[c.fromA - 1] : 0;
    let ta = c.toA < sa.keys.length ? sa.start[c.toA] : a.length;
    let fb = c.fromB > 0 ? sb.end[c.fromB - 1] : 0;
    let tb = c.toB < sb.keys.length ? sb.start[c.toB] : b.length;
    // Trim only identical leading/trailing whitespace so pure insertions/deletions align cleanly without slicing words.
    while (fa < ta && fb < tb && a.charCodeAt(fa) === b.charCodeAt(fb) && a.charCodeAt(fa) <= 32) { fa++; fb++; }
    while (ta > fa && tb > fb && a.charCodeAt(ta - 1) === b.charCodeAt(tb - 1) && a.charCodeAt(ta - 1) <= 32) { ta--; tb--; }
    return { fromA: fa, toA: ta, fromB: fb, toB: tb, ia0: c.fromA, ia1: c.toA, ib0: c.fromB, ib1: c.toB };
  });
  let settled = settle(toRaw(d), a, b);
  // Re-canonicalize if settle() merged changes across whitespace/short words (exposing a deletion on one side).
  if (settled.length < d.length) {
    const recan = canonicalize(ca, cb, settled.map((c) => new Change(c.ia0, c.ia1, c.ib0, c.ib1)), skip, breaks);
    const moved = recan.length !== settled.length || recan.some((c, i) => c.fromA !== settled[i].ia0 || c.toA !== settled[i].ia1 || c.fromB !== settled[i].ib0 || c.toB !== settled[i].ib1);
    if (moved) settled = settle(toRaw(recan), a, b);
  }
  let ia = 0, ib = 0, curA = 0, curB = 0;
  for (const c of settled) {
    emitMatchedGaps(a, b, sa, sb, ia, c.ia0, ib, curA, curB, c.fromA, c.fromB, baseA, baseB, out);
    if (c.fromA < c.toA || c.fromB < c.toB) out.push(new Change(baseA + c.fromA, baseA + c.toA, baseB + c.fromB, baseB + c.toB));
    ia = c.ia1; ib = c.ib1; curA = c.toA; curB = c.toB;
  }
  emitMatchedGaps(a, b, sa, sb, ia, sa.keys.length, ib, curA, curB, a.length, b.length, baseA, baseB, out);
}

/**
 * The changes from a to b, each a whole number of words, in the positions of the two texts.
 * Every gap between consecutive changes is strictly byte-identical in a and b.
 */
export function textDiff(a, b, budget = 1000) {
  const out = [];
  if (a === b) return out;
  deadline = Date.now() + budget;
  try {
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
    const isBlankLine = (s) => /^[ \t]*\r?\n?$/.test(s);
    const d = la.length > 1 && lb.length > 1 ? pieces(la, lb, { timeout: within(500) }, isBlankLine, isBlankLine) : null;
    if (!d) { words(subA, subB, p, p, out); return out; }
    // Blank-only lines must not anchor a hunk split: edited neighbors separated only by blank lines
    // need to reach words() together so paragraph splits and inserted blocks align accurately.
    const merged = [];
    for (const c of d) {
      const prev = merged[merged.length - 1];
      let blankGap = !!prev;
      if (blankGap) {
        for (let i = prev.toA; i < c.fromA; i++) if (!isBlankLine(la[i])) { blankGap = false; break; }
      }
      if (blankGap) { prev.toA = c.toA; prev.toB = c.toB; }
      else merged.push({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB });
    }
    const oa = starts(la), ob = starts(lb);
    for (const c of merged) {
      const fa = p + oa[c.fromA], ta = p + oa[c.toA], fb = p + ob[c.fromB], tb = p + ob[c.toB];
      if (Date.now() > deadline) out.push(new Change(fa, ta, fb, tb));
      else words(a.slice(fa, ta), b.slice(fb, tb), fa, fb, out);
    }
    return out;
  } finally {
    deadline = Infinity;
  }
}
