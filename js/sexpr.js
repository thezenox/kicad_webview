// Minimal, fast s-expression parser for KiCad files.
// Returns nested arrays. Atoms are numbers when purely numeric, otherwise strings.

const NUM_RE = /^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?$/;

export function parseSExpr(text) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  }

  function parseString() {
    i++; // skip opening quote
    let s = '';
    let start = i;
    while (i < n) {
      const c = text[i];
      if (c === '\\') {
        s += text.slice(start, i);
        i++;
        const e = text[i];
        s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
        i++;
        start = i;
      } else if (c === '"') {
        s += text.slice(start, i);
        i++;
        return s;
      } else {
        i++;
      }
    }
    throw new Error('Unterminated string at ' + start);
  }

  function parseAtom() {
    const start = i;
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '(' || c === ')') break;
      i++;
    }
    const s = text.slice(start, i);
    if (NUM_RE.test(s)) return parseFloat(s);
    return s;
  }

  function parseList() {
    i++; // skip '('
    const list = [];
    for (;;) {
      skipWs();
      if (i >= n) throw new Error('Unexpected end of file');
      const c = text[i];
      if (c === ')') { i++; return list; }
      if (c === '(') list.push(parseList());
      else if (c === '"') list.push(parseString());
      else list.push(parseAtom());
    }
  }

  skipWs();
  if (text[i] !== '(') throw new Error('Not an s-expression file');
  return parseList();
}

// --- helpers to navigate parsed trees ---

// first child list whose head === key
export function sxChild(node, key) {
  for (let k = 1; k < node.length; k++) {
    const c = node[k];
    if (Array.isArray(c) && c[0] === key) return c;
  }
  return null;
}

// all child lists whose head === key
export function sxChildren(node, key) {
  const out = [];
  for (let k = 1; k < node.length; k++) {
    const c = node[k];
    if (Array.isArray(c) && c[0] === key) out.push(c);
  }
  return out;
}

// scalar value: (key value) -> value
export function sxValue(node, key, dflt = null) {
  const c = sxChild(node, key);
  return c ? c[1] : dflt;
}

// does node contain bare atom token? e.g. (fill yes) / (justify left mirror)
export function sxHasAtom(node, atom) {
  if (!node) return false;
  for (let k = 1; k < node.length; k++) if (node[k] === atom) return true;
  return false;
}
