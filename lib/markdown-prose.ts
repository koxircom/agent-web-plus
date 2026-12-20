/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/modes/view-model/prompt/markdown-prose.ts`
 * and `packages/coding-agent/src/utils/render-utils.ts` (MIT License).
 *
 * Masks fenced code blocks, inline code spans, and HTML/XML tags/comments
 * with spaces (preserving string length & line offsets) so keyword detection
 * triggers only on natural prose.
 */

const FENCE_RE = /^( {0,3})([`~]{3,})/;

export function openingFence(line: string): { char: string; len: number } | undefined {
  const open = FENCE_RE.exec(line);
  if (!open) return undefined;
  const marker = open[2]!;
  const char = marker[0]!;
  if (char === "`" && line.slice(open[1]!.length + marker.length).includes("`")) return undefined;
  return { char, len: marker.length };
}

export function closesFence(line: string, char: string, len: number): boolean {
  const close = FENCE_RE.exec(line);
  return (
    close !== null &&
    close[2]![0] === char &&
    close[2]!.length >= len &&
    line.slice(close[1]!.length + close[2]!.length).trim() === ""
  );
}

const TAG_NAME = /[A-Za-z][A-Za-z0-9-]*/y;

function backtickRunEnd(text: string, i: number, n: number): number {
  let j = i;
  while (j < n && text[j] === "`") j++;
  return j;
}

function findBacktickClose(text: string, from: number, n: number, runLen: number, masked: Uint8Array): number {
  let k = from;
  while (k < n) {
    if (masked[k]) {
      k++;
      continue;
    }
    if (text[k] === "`") {
      const e = backtickRunEnd(text, k, n);
      if (e - k === runLen) return e;
      k = e;
      continue;
    }
    k++;
  }
  return -1;
}

function findTagEnd(text: string, j: number, n: number): number {
  let quote = "";
  for (let k = j; k < n; k++) {
    const ch = text[k];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return k;
    if (ch === "<") return -1;
  }
  return -1;
}

function findMatchingClose(text: string, start: number, n: number, name: string, masked: Uint8Array): number {
  const lname = name.toLowerCase();
  let depth = 1;
  let k = start;
  while (k < n) {
    if (masked[k] || text[k] !== "<") {
      k++;
      continue;
    }
    let m = k + 1;
    let isClose = false;
    if (text[m] === "/") {
      isClose = true;
      m++;
    }
    TAG_NAME.lastIndex = m;
    const nm = TAG_NAME.exec(text);
    if (!nm) {
      k++;
      continue;
    }
    const gt = findTagEnd(text, TAG_NAME.lastIndex, n);
    if (gt < 0) {
      k++;
      continue;
    }
    if (nm[0].toLowerCase() === lname) {
      if (isClose) {
        depth--;
        if (depth === 0) return gt + 1;
      } else if (text[gt - 1] !== "/") {
        depth++;
      }
    }
    k = gt + 1;
  }
  return -1;
}

function maskTagAt(text: string, i: number, n: number, masked: Uint8Array): number {
  if (text.startsWith("<!--", i)) {
    const end = text.indexOf("-->", i + 4);
    const stop = end < 0 ? n : end + 3;
    for (let p = i; p < stop; p++) masked[p] = 1;
    return stop;
  }
  let j = i + 1;
  let closing = false;
  if (text[j] === "/") {
    closing = true;
    j++;
  }
  TAG_NAME.lastIndex = j;
  const nm = TAG_NAME.exec(text);
  if (!nm) return i;
  const gt = findTagEnd(text, TAG_NAME.lastIndex, n);
  if (gt < 0) return i;
  const tagEnd = gt + 1;
  const selfClosing = text[gt - 1] === "/";
  for (let p = i; p < tagEnd; p++) masked[p] = 1;
  if (closing || selfClosing) return tagEnd;
  const close = findMatchingClose(text, tagEnd, n, nm[0], masked);
  if (close < 0) return tagEnd;
  for (let p = tagEnd; p < close; p++) masked[p] = 1;
  return close;
}

export function maskNonProse(text: string): string {
  if (!text.includes("`") && !text.includes("<") && !text.includes("~~~")) {
    return text;
  }
  const n = text.length;
  const masked = new Uint8Array(n);

  let fenceChar = "";
  let fenceLen = 0;
  let lineStart = 0;
  while (lineStart <= n) {
    let nl = text.indexOf("\n", lineStart);
    if (nl < 0) nl = n;
    const line = text.slice(lineStart, nl);
    if (fenceChar) {
      for (let p = lineStart; p < nl; p++) masked[p] = 1;
      if (closesFence(line, fenceChar, fenceLen)) {
        fenceChar = "";
        fenceLen = 0;
      }
    } else {
      const fence = openingFence(line);
      if (fence) {
        fenceChar = fence.char;
        fenceLen = fence.len;
        for (let p = lineStart; p < nl; p++) masked[p] = 1;
      }
    }
    if (nl === n) break;
    lineStart = nl + 1;
  }

  let i = 0;
  while (i < n) {
    if (masked[i]) {
      i++;
      continue;
    }
    const c = text[i];
    if (c === "`") {
      const runEnd = backtickRunEnd(text, i, n);
      const close = findBacktickClose(text, runEnd, n, runEnd - i, masked);
      if (close >= 0) {
        for (let p = i; p < close; p++) masked[p] = 1;
        i = close;
      } else {
        i = runEnd;
      }
      continue;
    }
    if (c === "<") {
      const end = maskTagAt(text, i, n, masked);
      i = end > i ? end : i + 1;
      continue;
    }
    i++;
  }

  const arr = text.split("");
  for (let p = 0; p < n; p++) {
    if (masked[p] && arr[p] !== "\n") arr[p] = " ";
  }
  return arr.join("");
}

export function keywordInProse(text: string, word: RegExp): boolean {
  if (!word.test(text)) return false;
  return word.test(maskNonProse(text));
}
