// Parses a .kicad_sch s-expression tree into a render-friendly model.
import { parseSExpr, sxChild, sxChildren, sxValue, sxHasAtom } from './sexpr.js?v=20261102';
import { parseAt, parseXY, parsePts, parseTextEffects, flattenArc } from './kicad_parser.js?v=20261102';
import { distToSegment } from './render.js?v=20261102';

function schParseFillType(node) {
  const f = sxChild(node, 'fill');
  if (!f) return 'none';
  const t = sxValue(f, 'type', 'none');
  return t; // none | outline | background
}

function schParseGraphic(node) {
  const kind = node[0];
  const width = (function () {
    const s = sxChild(node, 'stroke');
    return s ? sxValue(s, 'width', 0) : 0;
  })();
  const fill = schParseFillType(node);
  switch (kind) {
    case 'rectangle': {
      const s = parseXY(node, 'start'), e = parseXY(node, 'end');
      return { kind: 'rect', x0: s.x, y0: s.y, x1: e.x, y1: e.y, width, fill };
    }
    case 'polyline': {
      const pts = parsePts(sxChild(node, 'pts'));
      return { kind: 'poly', pts, width, fill };
    }
    case 'circle': {
      const c = parseXY(node, 'center');
      return { kind: 'circle', cx: c.x, cy: c.y, r: sxValue(node, 'radius', 1), width, fill };
    }
    case 'arc': {
      const s = parseXY(node, 'start'), m = parseXY(node, 'mid'), e = parseXY(node, 'end');
      const pts = [s.x, s.y];
      if (m) flattenArc(s.x, s.y, m.x, m.y, e.x, e.y, pts);
      else pts.push(e.x, e.y);
      return { kind: 'poly', pts, width, fill };
    }
    case 'bezier': {
      const p = parsePts(sxChild(node, 'pts'));
      if (p.length < 8) return null;
      const out = [];
      for (let t = 0; t <= 16; t++) {
        const u = t / 16, v = 1 - u;
        out.push(
          v * v * v * p[0] + 3 * v * v * u * p[2] + 3 * v * u * u * p[4] + u * u * u * p[6],
          v * v * v * p[1] + 3 * v * v * u * p[3] + 3 * v * u * u * p[5] + u * u * u * p[7]
        );
      }
      return { kind: 'poly', pts: out, width, fill };
    }
    case 'text': {
      const at = parseAt(node);
      return { kind: 'text', text: node[1], x: at.x, y: at.y, rot: at.rot, eff: parseTextEffects(node) };
    }
  }
  return null;
}

function schParsePin(node) {
  const at = sxChild(node, 'at');
  const pin = {
    type: node[1], style: node[2],
    x: at ? at[1] : 0, y: at ? at[2] : 0, angle: at && typeof at[3] === 'number' ? at[3] : 0,
    length: sxValue(node, 'length', 2.54),
    name: '~', number: '', nameSize: 1.27, numSize: 1.27,
    hide: sxHasAtom(node, 'hide') || sxValue(node, 'hide') === 'yes',
  };
  const nameN = sxChild(node, 'name');
  if (nameN) {
    pin.name = String(nameN[1]);
    const fx = sxChild(nameN, 'effects');
    if (fx) { const f = sxChild(fx, 'font'); const s = f && sxChild(f, 'size'); if (s) pin.nameSize = s[1]; }
  }
  const numN = sxChild(node, 'number');
  if (numN) {
    pin.number = String(numN[1]);
    const fx = sxChild(numN, 'effects');
    if (fx) { const f = sxChild(fx, 'font'); const s = f && sxChild(f, 'size'); if (s) pin.numSize = s[1]; }
  }
  return pin;
}

function schParseLibSymbol(node) {
  const lib = {
    name: node[1],
    extends: sxValue(node, 'extends', null),
    power: !!sxChild(node, 'power'),
    pinNamesOffset: 0.508,
    pinNamesHide: false,
    pinNumbersHide: false,
    props: {},
    units: [], // {unit, style, graphics:[], pins:[]}
  };
  const pn = sxChild(node, 'pin_names');
  if (pn) {
    lib.pinNamesOffset = sxValue(pn, 'offset', 0.508);
    if (sxHasAtom(pn, 'hide') || sxValue(pn, 'hide') === 'yes') lib.pinNamesHide = true;
  }
  const pnum = sxChild(node, 'pin_numbers');
  if (pnum && (sxHasAtom(pnum, 'hide') || sxValue(pnum, 'hide') === 'yes')) lib.pinNumbersHide = true;

  for (const p of sxChildren(node, 'property')) {
    if (typeof p[1] === 'string' && typeof p[2] === 'string') lib.props[p[1]] = p[2];
  }
  for (const sub of sxChildren(node, 'symbol')) {
    const m = /_(\d+)_(\d+)$/.exec(sub[1]);
    const unit = { unit: m ? parseInt(m[1]) : 0, style: m ? parseInt(m[2]) : 1, graphics: [], pins: [] };
    for (let k = 2; k < sub.length; k++) {
      const c = sub[k];
      if (!Array.isArray(c)) continue;
      if (c[0] === 'pin') unit.pins.push(schParsePin(c));
      else {
        const g = schParseGraphic(c);
        if (g) unit.graphics.push(g);
      }
    }
    lib.units.push(unit);
  }
  return lib;
}

function schParseLabel(node, kind) {
  const at = parseAt(node);
  return {
    kind, text: String(node[1]),
    shape: sxValue(node, 'shape', 'input'),
    x: at.x, y: at.y, rot: at.rot,
    eff: parseTextEffects(node),
  };
}

export function parseKicadSch(text) {
  const root = parseSExpr(text);
  if (root[0] !== 'kicad_sch') throw new Error('Not a .kicad_sch file (root: ' + root[0] + ')');
  const sch = {
    paper: sxValue(root, 'paper', 'A4'),
    title: '', date: '', rev: '', company: '',
    generatorVersion: sxValue(root, 'generator_version', ''),
    libSymbols: new Map(),
    symbols: [],
    wires: [], buses: [],
    junctions: [], noConnects: [],
    labels: [], globalLabels: [], hierLabels: [],
    texts: [],
  };

  const tb = sxChild(root, 'title_block');
  if (tb) {
    sch.title = sxValue(tb, 'title', '') || '';
    sch.date = sxValue(tb, 'date', '') || '';
    sch.rev = sxValue(tb, 'rev', '') || '';
    sch.company = sxValue(tb, 'company', '') || '';
  }

  const libs = sxChild(root, 'lib_symbols');
  if (libs) {
    for (const s of sxChildren(libs, 'symbol')) {
      const lib = schParseLibSymbol(s);
      sch.libSymbols.set(lib.name, lib);
    }
    // resolve (extends "Parent") — parent is in the same lib namespace
    for (const [name, lib] of sch.libSymbols) {
      if (!lib.extends) continue;
      const ns = name.includes(':') ? name.split(':')[0] + ':' : '';
      const parent = sch.libSymbols.get(ns + lib.extends) || sch.libSymbols.get(lib.extends);
      if (parent) {
        lib.units = parent.units;
        lib.power = lib.power || parent.power;
        lib.pinNamesOffset = parent.pinNamesOffset;
        lib.pinNamesHide = parent.pinNamesHide;
        lib.pinNumbersHide = parent.pinNumbersHide;
      }
    }
  }

  for (let k = 1; k < root.length; k++) {
    const c = root[k];
    if (!Array.isArray(c)) continue;
    switch (c[0]) {
      case 'symbol': { // placed instance
        const at = parseAt(c);
        const mirrorN = sxChild(c, 'mirror');
        const sym = {
          libId: sxValue(c, 'lib_id', ''),
          x: at.x, y: at.y, rot: at.rot,
          mirror: mirrorN ? mirrorN[1] : null,
          unit: sxValue(c, 'unit', 1),
          dnp: sxValue(c, 'dnp', 'no') === 'yes',
          props: {},
          fields: [], // visible property texts (absolute sheet coords)
          uuid: sxValue(c, 'uuid', ''),
        };
        for (const p of sxChildren(c, 'property')) {
          if (typeof p[1] !== 'string' || typeof p[2] !== 'string') continue;
          sym.props[p[1]] = p[2];
          const at2 = parseAt(p);
          const eff = parseTextEffects(p);
          if (!eff.hide && p[2] !== '' && !p[2].startsWith('${')) {
            sym.fields.push({ name: p[1], text: p[2], x: at2.x, y: at2.y, rot: at2.rot, eff });
          }
        }
        sch.symbols.push(sym);
        break;
      }
      case 'wire': case 'bus': {
        const pts = parsePts(sxChild(c, 'pts'));
        if (pts.length >= 4) (c[0] === 'wire' ? sch.wires : sch.buses).push({ pts });
        break;
      }
      case 'junction': {
        const at = parseAt(c);
        sch.junctions.push({ x: at.x, y: at.y });
        break;
      }
      case 'no_connect': {
        const at = parseAt(c);
        sch.noConnects.push({ x: at.x, y: at.y });
        break;
      }
      case 'label': sch.labels.push(schParseLabel(c, 'local')); break;
      case 'global_label': sch.globalLabels.push(schParseLabel(c, 'global')); break;
      case 'hierarchical_label': sch.hierLabels.push(schParseLabel(c, 'hier')); break;
      case 'text': {
        const at = parseAt(c);
        sch.texts.push({ text: String(c[1]), x: at.x, y: at.y, rot: at.rot, eff: parseTextEffects(c) });
        break;
      }
    }
  }
  return sch;
}

// ---------- connectivity (for net highlighting / cross-probing) ----------

// Union-find over wire endpoints + label/junction/power-pin attachment points.
// Points lying in the middle of a wire segment are merged with that segment.
export function buildSchNetlist(sch, symWorldPin) {
  const key = (x, y) => Math.round(x * 100) + ',' + Math.round(y * 100);
  const ids = new Map();
  const parent = [];
  const pts = [];
  function pid(x, y) {
    const k = key(x, y);
    let id = ids.get(k);
    if (id === undefined) {
      id = parent.length;
      ids.set(k, id);
      parent.push(id);
      pts.push([x, y]);
    }
    return id;
  }
  function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
  function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }

  const wireEnds = [];
  for (const w of sch.wires) {
    const a = pid(w.pts[0], w.pts[1]);
    const b = pid(w.pts[2], w.pts[3]);
    union(a, b);
    wireEnds.push([a, b]);
  }
  // attachment points
  const attach = []; // {id, name?, labelRef?}
  for (const j of sch.junctions) pid(j.x, j.y);
  for (const l of sch.labels) attach.push({ id: pid(l.x, l.y), name: l.text, obj: l });
  for (const l of sch.globalLabels) attach.push({ id: pid(l.x, l.y), name: l.text, obj: l });
  for (const l of sch.hierLabels) attach.push({ id: pid(l.x, l.y), name: l.text, obj: l });
  for (const sym of sch.symbols) {
    const lib = sch.libSymbols.get(sym.libId);
    if (!lib) continue;
    for (const u of lib.units) {
      if (u.unit !== 0 && u.unit !== sym.unit) continue;
      for (const pin of u.pins) {
        const wp = symWorldPin(sym, pin);
        const id = pid(wp.x, wp.y);
        if (lib.power) attach.push({ id, name: sym.props.Value || '', obj: sym });
      }
    }
  }
  // merge points that sit on the interior of a wire segment
  const EPS = 0.02;
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = pts[i];
    for (let w = 0; w < sch.wires.length; w++) {
      const p = sch.wires[w].pts;
      const d = distToSegment(px, py, p[0], p[1], p[2], p[3]);
      if (d < EPS) union(i, wireEnds[w][0]);
    }
  }
  // name resolution
  const compNames = new Map(); // root -> Set(names)
  for (const a of attach) {
    if (!a.name) continue;
    const r = find(a.id);
    let s = compNames.get(r);
    if (!s) { s = new Set(); compNames.set(r, s); }
    s.add(a.name);
  }
  const nameToRoots = new Map();
  for (const [r, names] of compNames) {
    for (const n of names) {
      let s = nameToRoots.get(n);
      if (!s) { s = new Set(); nameToRoots.set(n, s); }
      s.add(r);
    }
  }
  return {
    rootOfWire: (i) => find(wireEnds[i][0]),
    rootOfPoint: (x, y) => { const k = key(x, y); const id = ids.get(k); return id === undefined ? -1 : find(id); },
    namesOfRoot: (r) => compNames.get(r) || null,
    rootsOfName: (n) => nameToRoots.get(n) || null,
  };
}
