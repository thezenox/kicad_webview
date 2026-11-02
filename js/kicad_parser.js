// Parses a .kicad_pcb s-expression tree into a render-friendly board model.
// Supports KiCad 6..10 files (nets referenced by id or by name).
import { parseSExpr, sxChild, sxChildren, sxValue, sxHasAtom } from './sexpr.js?v=20261102';

export const DEG2RAD = Math.PI / 180;

export function parseAt(node) {
  const at = sxChild(node, 'at');
  if (!at) return { x: 0, y: 0, rot: 0 };
  return { x: at[1] || 0, y: at[2] || 0, rot: typeof at[3] === 'number' ? at[3] : 0 };
}

export function parseXY(node, key) {
  const c = sxChild(node, key);
  return c ? { x: c[1], y: c[2] } : null;
}

function parseStroke(node) {
  // KiCad >=7: (stroke (width w) (type t)); older: (width w)
  const stroke = sxChild(node, 'stroke');
  if (stroke) return { width: sxValue(stroke, 'width', 0) };
  return { width: sxValue(node, 'width', 0) };
}

function parseFill(node) {
  // (fill yes/no/none/solid) or (fill (type ...)) legacy
  const f = sxChild(node, 'fill');
  if (!f) return false;
  if (f[1] === 'yes' || f[1] === 'solid') return true;
  const t = sxChild(f, 'type');
  if (t && (t[1] === 'solid' || t[1] === 'yes')) return true;
  return false;
}

// Flatten an arc given by 3 points into a polyline (appended to out).
// Includes the end point, not the start point.
export function flattenArc(sx, sy, mx, my, ex, ey, out) {
  // circumcenter
  const ax = sx, ay = sy, bx = mx, by = my, cx = ex, cy = ey;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) { out.push(ex, ey); return; } // collinear
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  let a0 = Math.atan2(ay - uy, ax - ux);
  let a1 = Math.atan2(by - uy, bx - ux);
  let a2 = Math.atan2(ey - uy, ex - ux);
  // determine sweep direction so that we pass through the midpoint
  let sweepCCW = a1 - a0, total = a2 - a0;
  const norm = (a) => { while (a < 0) a += 2 * Math.PI; return a; };
  const midCCW = norm(sweepCCW), endCCW = norm(total);
  let sweep;
  if (midCCW <= endCCW) sweep = endCCW;           // going CCW (in math coords)
  else sweep = endCCW - 2 * Math.PI;              // going CW
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) * r / 0.15), Math.ceil(Math.abs(sweep) / 0.35));
  for (let s = 1; s <= steps; s++) {
    const a = a0 + sweep * (s / steps);
    out.push(ux + r * Math.cos(a), uy + r * Math.sin(a));
  }
}

// (pts (xy ..) (xy ..) (arc (start..)(mid..)(end..)) ...) -> flat [x,y,...]
export function parsePts(ptsNode) {
  const out = [];
  if (!ptsNode) return out;
  for (let k = 1; k < ptsNode.length; k++) {
    const c = ptsNode[k];
    if (!Array.isArray(c)) continue;
    if (c[0] === 'xy') out.push(c[1], c[2]);
    else if (c[0] === 'arc') {
      const s = parseXY(c, 'start'), m = parseXY(c, 'mid'), e = parseXY(c, 'end');
      if (out.length === 0) out.push(s.x, s.y);
      flattenArc(s.x, s.y, m.x, m.y, e.x, e.y, out);
    }
  }
  return out;
}

export function parseTextEffects(node) {
  const fx = sxChild(node, 'effects');
  const eff = { w: 1, h: 1, thickness: 0.15, halign: 'center', valign: 'center', mirror: false, hide: false, bold: false, italic: false };
  if (fx) {
    const font = sxChild(fx, 'font');
    if (font) {
      const size = sxChild(font, 'size');
      if (size) { eff.h = size[1]; eff.w = size[2]; }
      eff.thickness = sxValue(font, 'thickness', eff.h * 0.15);
      eff.bold = sxHasAtom(font, 'bold') || sxValue(font, 'bold') === 'yes';
      eff.italic = sxHasAtom(font, 'italic') || sxValue(font, 'italic') === 'yes';
    }
    const just = sxChild(fx, 'justify');
    if (just) {
      if (sxHasAtom(just, 'left')) eff.halign = 'left';
      if (sxHasAtom(just, 'right')) eff.halign = 'right';
      if (sxHasAtom(just, 'top')) eff.valign = 'top';
      if (sxHasAtom(just, 'bottom')) eff.valign = 'bottom';
      if (sxHasAtom(just, 'mirror')) eff.mirror = true;
    }
    if (sxHasAtom(fx, 'hide') || sxValue(fx, 'hide') === 'yes') eff.hide = true;
  }
  if (sxHasAtom(node, 'hide') || sxValue(node, 'hide') === 'yes') eff.hide = true;
  return eff;
}

class KicadBoard {
  constructor() {
    this.layers = [];          // {ord, name, type, userName}
    this.copperLayers = [];    // names, front..back order
    this.netByIdx = new Map(); // id -> name (older formats)
    this.netNames = new Set();
    this.footprints = [];
    this.offBoardFootprints = []; // parked next to the outline, not drawn
    this.tracks = [];          // {x1,y1,x2,y2,width,layer,net}
    this.trackArcs = [];       // {pts:[..flattened], width, layer, net}
    this.vias = [];            // {x,y,size,drill,layers:[from,to],net}
    this.zones = [];           // {net, layers:[], fills:[{layer,pts}], outlinePts}
    this.graphics = [];        // board-level gr_* items {kind, layer, ...}
    this.texts = [];           // board-level gr_text
    this.bbox = null;
    this.title = '';
  }

  netOf(node) {
    const net = sxChild(node, 'net');
    if (!net) return null;
    if (typeof net[1] === 'number') {
      const name = typeof net[2] === 'string' ? net[2] : (this.netByIdx.get(net[1]) || null);
      if (typeof net[2] === 'string') this.netByIdx.set(net[1], net[2]);
      return name || (net[1] === 0 ? null : 'net#' + net[1]);
    }
    return typeof net[1] === 'string' && net[1] !== '' ? net[1] : null;
  }

  expandPadLayers(list) {
    const out = [];
    for (const l of list) {
      if (typeof l !== 'string') continue;
      if (l.startsWith('*.')) {
        const suffix = l.slice(1); // ".Cu", ".Mask", ...
        out.push('F' + suffix, 'B' + suffix);
      } else if (l.startsWith('F&B.')) {
        const suffix = l.slice(3);
        out.push('F' + suffix, 'B' + suffix);
      } else out.push(l);
    }
    return out;
  }
}

function parseGraphicItem(node, isFp) {
  const kind = node[0].replace(/^(gr_|fp_)/, '');
  const layer = sxValue(node, 'layer', null);
  const stroke = parseStroke(node);
  const g = { kind, layer, width: stroke.width || 0, fill: parseFill(node) };
  switch (kind) {
    case 'line': {
      const s = parseXY(node, 'start'), e = parseXY(node, 'end');
      if (!s || !e) return null;
      g.pts = [s.x, s.y, e.x, e.y];
      break;
    }
    case 'arc': {
      const s = parseXY(node, 'start'), m = parseXY(node, 'mid'), e = parseXY(node, 'end');
      if (!s || !e) return null;
      const pts = [s.x, s.y];
      if (m) flattenArc(s.x, s.y, m.x, m.y, e.x, e.y, pts);
      else pts.push(e.x, e.y);
      g.pts = pts;
      break;
    }
    case 'circle': {
      const c = parseXY(node, 'center'), e = parseXY(node, 'end');
      if (!c || !e) return null;
      g.cx = c.x; g.cy = c.y; g.r = Math.hypot(e.x - c.x, e.y - c.y);
      break;
    }
    case 'rect': {
      const s = parseXY(node, 'start'), e = parseXY(node, 'end');
      if (!s || !e) return null;
      g.pts = [s.x, s.y, e.x, s.y, e.x, e.y, s.x, e.y];
      g.closed = true;
      break;
    }
    case 'poly': {
      g.pts = parsePts(sxChild(node, 'pts'));
      g.closed = true;
      break;
    }
    case 'curve': { // bezier - approximate with line segments
      const pts = parsePts(sxChild(node, 'pts'));
      if (pts.length >= 8) {
        const out = [];
        for (let t = 0; t <= 24; t++) {
          const u = t / 24, v = 1 - u;
          out.push(
            v * v * v * pts[0] + 3 * v * v * u * pts[2] + 3 * v * u * u * pts[4] + u * u * u * pts[6],
            v * v * v * pts[1] + 3 * v * v * u * pts[3] + 3 * v * u * u * pts[5] + u * u * u * pts[7]
          );
        }
        g.kind = 'line'; g.pts = out;
      } else return null;
      break;
    }
    default:
      return null;
  }
  return g;
}

function parseTextItem(node) {
  // gr_text / fp_text / property
  let content, typeTag = null;
  if (node[0] === 'fp_text') { typeTag = node[1]; content = node[2]; }
  else if (node[0] === 'property') { typeTag = node[1]; content = node[2]; }
  else content = node[1];
  if (typeof content !== 'string') return null;
  const at = parseAt(node);
  const eff = parseTextEffects(node);
  return {
    kind: 'text', text: content, typeTag,
    x: at.x, y: at.y, rot: at.rot,
    layer: sxValue(node, 'layer', null),
    eff,
  };
}

function parsePad(node, board) {
  const pad = {
    number: String(node[1]),
    type: node[2],                  // smd | thru_hole | np_thru_hole | connect
    shape: node[3],                 // circle | rect | oval | roundrect | trapezoid | custom
    x: 0, y: 0, rot: 0,
    w: 0, h: 0,
    drill: null,                    // {w, h, offsetX, offsetY}
    layers: [],
    rratio: 0.25,
    chamferRatio: 0,
    chamfer: null,
    net: null,
    pinfunction: sxValue(node, 'pinfunction', null),
    pintype: sxValue(node, 'pintype', null),
    primitives: null,
  };
  const at = parseAt(node);
  pad.x = at.x; pad.y = at.y; pad.rot = at.rot;
  const size = sxChild(node, 'size');
  if (size) { pad.w = size[1]; pad.h = size[2] != null ? size[2] : size[1]; }
  const drill = sxChild(node, 'drill');
  if (drill) {
    let dw, dh;
    if (drill[1] === 'oval') { dw = drill[2]; dh = drill[3] != null ? drill[3] : drill[2]; }
    else { dw = dh = typeof drill[1] === 'number' ? drill[1] : 0; }
    const off = parseXY(drill, 'offset') || { x: 0, y: 0 };
    pad.drill = { w: dw, h: dh, offsetX: off.x, offsetY: off.y };
  }
  const layersNode = sxChild(node, 'layers');
  if (layersNode) pad.layers = board.expandPadLayers(layersNode.slice(1));
  pad.rratio = sxValue(node, 'roundrect_rratio', 0.25);
  pad.chamferRatio = sxValue(node, 'chamfer_ratio', 0);
  const cham = sxChild(node, 'chamfer');
  if (cham) pad.chamfer = cham.slice(1);
  pad.net = board.netOf(node);
  const opts = sxChild(node, 'options');
  pad.anchor = opts ? sxValue(opts, 'anchor', 'circle') : 'circle';
  const prim = sxChild(node, 'primitives');
  if (prim) {
    pad.primitives = [];
    for (let k = 1; k < prim.length; k++) {
      const c = prim[k];
      if (!Array.isArray(c)) continue;
      const g = parseGraphicItem(c, false);
      if (g) pad.primitives.push(g);
    }
  }
  return pad;
}

function parseFootprint(node, board) {
  const fp = {
    lib: node[1],
    layer: sxValue(node, 'layer', 'F.Cu'),
    x: 0, y: 0, rot: 0,
    props: {},          // Reference, Value, LCSC, Datasheet, Description, ...
    pads: [],
    graphics: [],       // fp_line/arc/circle/rect/poly in local coords
    texts: [],          // visible text items in local coords
    descr: sxValue(node, 'descr', ''),
    bbox: null,         // local-coord bbox of graphics+pads
  };
  const at = parseAt(node);
  fp.x = at.x; fp.y = at.y; fp.rot = at.rot;

  for (let k = 1; k < node.length; k++) {
    const c = node[k];
    if (!Array.isArray(c)) continue;
    const head = c[0];
    if (head === 'property') {
      if (typeof c[1] === 'string' && typeof c[2] === 'string' && !c[1].startsWith('ki_')) {
        fp.props[c[1]] = c[2];
        const t = parseTextItem(c);
        if (t && !t.eff.hide && t.layer) fp.texts.push(t);
      }
    } else if (head === 'fp_text') {
      const t = parseTextItem(c);
      if (t) {
        if (t.typeTag === 'reference') fp.props.Reference = fp.props.Reference || t.text;
        if (t.typeTag === 'value') fp.props.Value = fp.props.Value || t.text;
        if (!t.eff.hide && t.layer) fp.texts.push(t);
      }
    } else if (head === 'pad') {
      fp.pads.push(parsePad(c, board));
    } else if (head === 'fp_line' || head === 'fp_arc' || head === 'fp_circle' || head === 'fp_rect' || head === 'fp_poly' || head === 'fp_curve') {
      const g = parseGraphicItem(c, true);
      if (g && g.layer) fp.graphics.push(g);
    }
  }

  // local bbox (pads + graphics)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const acc = (x, y) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  for (const p of fp.pads) {
    const r = Math.max(p.w, p.h) / 2;
    acc(p.x - r, p.y - r); acc(p.x + r, p.y + r);
  }
  for (const g of fp.graphics) {
    if (g.pts) for (let i = 0; i < g.pts.length; i += 2) acc(g.pts[i], g.pts[i + 1]);
    else if (g.r != null) { acc(g.cx - g.r, g.cy - g.r); acc(g.cx + g.r, g.cy + g.r); }
  }
  if (minX === Infinity) { minX = minY = -0.5; maxX = maxY = 0.5; }
  fp.bbox = { minX, minY, maxX, maxY };
  return fp;
}

export function parseKicadPcb(text) {
  const root = parseSExpr(text);
  if (root[0] !== 'kicad_pcb') throw new Error('Not a .kicad_pcb file (root: ' + root[0] + ')');
  const board = new KicadBoard();

  const layersNode = sxChild(root, 'layers');
  if (layersNode) {
    for (let k = 1; k < layersNode.length; k++) {
      const l = layersNode[k];
      if (!Array.isArray(l)) continue;
      const entry = { ord: l[0], name: l[1], type: l[2], userName: typeof l[3] === 'string' ? l[3] : null };
      board.layers.push(entry);
      if (entry.type === 'signal' || entry.type === 'power' || entry.type === 'mixed' || /\.Cu$/.test(entry.name)) {
        if (/\.Cu$/.test(entry.name) || /^In\d+/.test(entry.name)) board.copperLayers.push(entry.name);
      }
    }
  }

  for (let k = 1; k < root.length; k++) {
    const c = root[k];
    if (!Array.isArray(c)) continue;
    switch (c[0]) {
      case 'net': // (net 1 "GND") old-style declarations
        if (typeof c[1] === 'number' && typeof c[2] === 'string') board.netByIdx.set(c[1], c[2]);
        break;
      case 'footprint':
      case 'module':
        board.footprints.push(parseFootprint(c, board));
        break;
      case 'segment': {
        const s = parseXY(c, 'start'), e = parseXY(c, 'end');
        board.tracks.push({
          x1: s.x, y1: s.y, x2: e.x, y2: e.y,
          width: sxValue(c, 'width', 0.2),
          layer: sxValue(c, 'layer', 'F.Cu'),
          net: board.netOf(c),
        });
        break;
      }
      case 'arc': {
        const s = parseXY(c, 'start'), m = parseXY(c, 'mid'), e = parseXY(c, 'end');
        const pts = [s.x, s.y];
        flattenArc(s.x, s.y, m.x, m.y, e.x, e.y, pts);
        board.trackArcs.push({
          pts,
          width: sxValue(c, 'width', 0.2),
          layer: sxValue(c, 'layer', 'F.Cu'),
          net: board.netOf(c),
        });
        break;
      }
      case 'via': {
        const at = parseAt(c);
        const layersN = sxChild(c, 'layers');
        board.vias.push({
          x: at.x, y: at.y,
          size: sxValue(c, 'size', 0.6),
          drill: sxValue(c, 'drill', 0.3),
          layers: layersN ? layersN.slice(1) : ['F.Cu', 'B.Cu'],
          net: board.netOf(c),
        });
        break;
      }
      case 'zone': {
        const isKeepout = !!sxChild(c, 'keepout');
        const layersN = sxChild(c, 'layers');
        const layerSingle = sxValue(c, 'layer', null);
        let zlayers = layersN ? board.expandPadLayers(layersN.slice(1)) : (layerSingle ? [layerSingle] : []);
        const zone = {
          net: board.netOf(c),
          name: sxValue(c, 'name', null),
          layers: zlayers,
          keepout: isKeepout,
          fills: [],
          outline: [],
        };
        for (const poly of sxChildren(c, 'polygon')) {
          zone.outline.push(parsePts(sxChild(poly, 'pts')));
        }
        for (const fpoly of sxChildren(c, 'filled_polygon')) {
          const layer = sxValue(fpoly, 'layer', zlayers[0] || 'F.Cu');
          const pts = parsePts(sxChild(fpoly, 'pts'));
          if (pts.length >= 6) zone.fills.push({ layer, pts });
        }
        if (!isKeepout) board.zones.push(zone);
        break;
      }
      case 'gr_line': case 'gr_arc': case 'gr_circle': case 'gr_rect': case 'gr_poly': case 'gr_curve': {
        const g = parseGraphicItem(c, false);
        if (g && g.layer) board.graphics.push(g);
        break;
      }
      case 'gr_text': {
        const t = parseTextItem(c);
        if (t && !t.eff.hide && t.layer) board.texts.push(t);
        break;
      }
      case 'title_block': {
        board.title = sxValue(c, 'title', '') || '';
        break;
      }
    }
  }

  board.bbox = computeBoardBBox(board);
  splitOffBoardFootprints(board);

  for (const fp of board.footprints) {
    for (const p of fp.pads) if (p.net) board.netNames.add(p.net);
  }
  for (const t of board.tracks) if (t.net) board.netNames.add(t.net);

  return board;
}

function computeBoardBBox(board) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const acc = (x, y) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  // prefer Edge.Cuts
  let found = false;
  const scanG = (g, tf) => {
    if (g.layer !== 'Edge.Cuts') return;
    found = true;
    if (g.pts) for (let i = 0; i < g.pts.length; i += 2) { const p = tf(g.pts[i], g.pts[i + 1]); acc(p.x, p.y); }
    else if (g.r != null) {
      const p = tf(g.cx, g.cy);
      acc(p.x - g.r, p.y - g.r); acc(p.x + g.r, p.y + g.r);
    }
  };
  const ident = (x, y) => ({ x, y });
  for (const g of board.graphics) scanG(g, ident);
  for (const fp of board.footprints) {
    const cosr = Math.cos(-fp.rot * DEG2RAD), sinr = Math.sin(-fp.rot * DEG2RAD);
    const tf = (x, y) => ({ x: fp.x + cosr * x - sinr * y, y: fp.y + sinr * x + cosr * y });
    for (const g of fp.graphics) scanG(g, tf);
  }
  if (!found) {
    for (const t of board.tracks) { acc(t.x1, t.y1); acc(t.x2, t.y2); }
    for (const v of board.vias) acc(v.x, v.y);
    for (const fp of board.footprints) acc(fp.x, fp.y);
  }
  if (minX === Infinity) { minX = minY = 0; maxX = maxY = 100; }
  board.hasOutline = found;
  return { minX, minY, maxX, maxY };
}

// Parts that overhang the edge (connectors, antennas) overlap the outline and stay.
function splitOffBoardFootprints(board) {
  if (!board.hasOutline) return;
  const b = board.bbox;
  const onBoard = [];
  for (const fp of board.footprints) {
    const w = footprintWorldBBox(fp);
    const overlaps = w.maxX > b.minX && w.minX < b.maxX && w.maxY > b.minY && w.minY < b.maxY;
    (overlaps ? onBoard : board.offBoardFootprints).push(fp);
  }
  board.footprints = onBoard;
}

function footprintWorldBBox(fp) {
  const a = -fp.rot * DEG2RAD;
  const c = Math.cos(a), s = Math.sin(a);
  const { minX, minY, maxX, maxY } = fp.bbox;
  const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]) {
    const wx = fp.x + c * x - s * y, wy = fp.y + s * x + c * y;
    out.minX = Math.min(out.minX, wx); out.maxX = Math.max(out.maxX, wx);
    out.minY = Math.min(out.minY, wy); out.maxY = Math.max(out.maxY, wy);
  }
  return out;
}
