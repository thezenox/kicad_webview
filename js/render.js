// Canvas renderer: each layer is drawn to its own offscreen canvas and
// composited with per-layer alpha (like KiCad's appearance panel).
import { DEG2RAD } from './kicad_parser.js?v=20261102';

const LAYER_COLORS = {
  'F.Cu': '#c83434', 'B.Cu': '#4d7fc4',
  'In1.Cu': '#7fc87f', 'In2.Cu': '#ce7d2c', 'In3.Cu': '#47bea7', 'In4.Cu': '#a7a652',
  'In5.Cu': '#c46da5', 'In6.Cu': '#628f5c',
  'F.SilkS': '#e8e4de', 'B.SilkS': '#e8b2a7',
  'F.Mask': '#9b26d4', 'B.Mask': '#26a8a0',
  'F.Paste': '#a9a9a9', 'B.Paste': '#00b6b0',
  'F.Adhes': '#c859ff', 'B.Adhes': '#3545a8',
  'Edge.Cuts': '#d0d2cd', 'Margin': '#ff26e2',
  'F.CrtYd': '#ff26e2', 'B.CrtYd': '#26e9ff',
  'F.Fab': '#afafaf', 'B.Fab': '#585d84',
  'Dwgs.User': '#c2c2c2', 'Cmts.User': '#7ac0f4',
  'Eco1.User': '#b3e600', 'Eco2.User': '#17e653',
};
const VIA_COLOR = '#ecd185';
const THT_COLOR = '#e0c568';
const BG_COLOR = '#101a2b';

export function layerColor(name) {
  if (LAYER_COLORS[name]) return LAYER_COLORS[name];
  if (/^In\d+\.Cu$/.test(name)) {
    const i = parseInt(name.slice(2)) % 6;
    return ['#7fc87f', '#ce7d2c', '#47bea7', '#a7a652', '#c46da5', '#628f5c'][i];
  }
  if (/^User\./.test(name)) return '#8f8f8f';
  return '#999999';
}

// display name of a net: strip hierarchical sheet path ("/sheet/NET" -> "NET")
export function netLabel(net) {
  const i = net.lastIndexOf('/');
  return i >= 0 ? net.slice(i + 1) : net;
}

function lighten(hex, f) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const L = (v) => Math.round(v + (255 - v) * f);
  return `rgb(${L(r)},${L(g)},${L(b)})`;
}

// KiCad panel order (top of list = front)
const PANEL_ORDER = [
  'F.Cu', 'In1.Cu', 'In2.Cu', 'In3.Cu', 'In4.Cu', 'In5.Cu', 'In6.Cu', 'B.Cu',
  'F.Adhes', 'B.Adhes', 'F.Paste', 'B.Paste', 'F.SilkS', 'B.SilkS', 'F.Mask', 'B.Mask',
  'Dwgs.User', 'Cmts.User', 'Eco1.User', 'Eco2.User', 'Edge.Cuts', 'Margin',
  'F.CrtYd', 'B.CrtYd', 'F.Fab', 'B.Fab',
];

// bottom-of-stack drawn first
function drawOrder(layerNames) {
  const order = [
    'B.Fab', 'B.CrtYd', 'B.Adhes', 'B.Paste', 'B.Mask',
    'B.Cu',
  ];
  const inner = layerNames.filter((l) => /^In\d+\.Cu$/.test(l)).sort((a, b) => parseInt(b.slice(2)) - parseInt(a.slice(2)));
  order.push(...inner, 'F.Cu', 'F.Mask', 'F.Paste', 'F.Adhes',
    'F.Fab', 'F.CrtYd',
    'Dwgs.User', 'Cmts.User', 'Eco1.User', 'Eco2.User', 'Margin',
    'B.SilkS', 'F.SilkS', // silkscreen in front, front silk topmost
  );
  for (const l of layerNames) if (!order.includes(l) && l !== 'Edge.Cuts') order.push(l);
  order.push('Edge.Cuts');
  return order.filter((l) => layerNames.includes(l));
}

const DEFAULT_VISIBLE = new Set([
  'F.Cu', 'B.Cu', 'F.SilkS', 'B.SilkS', 'Edge.Cuts',
]);

// ---------- geometry helpers ----------

function fpMatrix(fp) {
  return new DOMMatrix().translate(fp.x, fp.y).rotate(-fp.rot);
}

// world position of a point in footprint-local coords
function fpToWorld(fp, x, y) {
  const a = -fp.rot * DEG2RAD;
  const c = Math.cos(a), s = Math.sin(a);
  return { x: fp.x + c * x - s * y, y: fp.y + s * x + c * y };
}

function addRoundRect(path, w, h, r, m) {
  const x0 = -w / 2, y0 = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  const p = new Path2D();
  if (r <= 0.001) p.rect(x0, y0, w, h);
  else {
    p.moveTo(x0 + r, y0);
    p.lineTo(x0 + w - r, y0); p.arcTo(x0 + w, y0, x0 + w, y0 + r, r);
    p.lineTo(x0 + w, y0 + h - r); p.arcTo(x0 + w, y0 + h, x0 + w - r, y0 + h, r);
    p.lineTo(x0 + r, y0 + h); p.arcTo(x0, y0 + h, x0, y0 + h - r, r);
    p.lineTo(x0, y0 + r); p.arcTo(x0, y0, x0 + r, y0, r);
    p.closePath();
  }
  path.addPath(p, m);
}

function addOval(path, w, h, m) {
  const p = new Path2D();
  if (w === h) p.arc(0, 0, w / 2, 0, Math.PI * 2);
  else if (w > h) {
    const r = h / 2, dx = (w - h) / 2;
    p.moveTo(-dx, -r);
    p.lineTo(dx, -r); p.arc(dx, 0, r, -Math.PI / 2, Math.PI / 2);
    p.lineTo(-dx, r); p.arc(-dx, 0, r, Math.PI / 2, Math.PI * 1.5);
    p.closePath();
  } else {
    const r = w / 2, dy = (h - w) / 2;
    p.moveTo(r, -dy);
    p.lineTo(r, dy); p.arc(0, dy, r, 0, Math.PI);
    p.lineTo(-r, -dy); p.arc(0, -dy, r, Math.PI, Math.PI * 2);
    p.closePath();
  }
  path.addPath(p, m);
}

function addPolyPts(path, pts, m) {
  // Normalize winding (positive shoelace) so overlapping shapes combined in one
  // Path2D union under the nonzero fill rule instead of cancelling each other
  // (mirrored back-side pad primitives are stored with inverted winding).
  let area = 0;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    area += pts[j] * pts[i + 1] - pts[i] * pts[j + 1];
  }
  const p = new Path2D();
  if (area < 0) {
    p.moveTo(pts[pts.length - 2], pts[pts.length - 1]);
    for (let i = pts.length - 4; i >= 0; i -= 2) p.lineTo(pts[i], pts[i + 1]);
  } else {
    p.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
  }
  p.closePath();
  if (m) path.addPath(p, m); else path.addPath(p);
}

// pad shape in pad-local coords appended to path with matrix m
function addPadShape(path, pad, m) {
  switch (pad.shape) {
    case 'circle': {
      const p = new Path2D(); p.arc(0, 0, pad.w / 2, 0, Math.PI * 2);
      path.addPath(p, m);
      break;
    }
    case 'oval': addOval(path, pad.w, pad.h, m); break;
    case 'roundrect':
      addRoundRect(path, pad.w, pad.h, Math.min(pad.w, pad.h) * (pad.rratio || 0.25), m);
      break;
    case 'rect': case 'trapezoid': {
      const p = new Path2D(); p.rect(-pad.w / 2, -pad.h / 2, pad.w, pad.h);
      path.addPath(p, m);
      break;
    }
    case 'custom': {
      // anchor shape (rect or circle)
      const p = new Path2D();
      if (pad.anchor === 'rect') p.rect(-pad.w / 2, -pad.h / 2, pad.w, pad.h);
      else if (pad.w > 0) p.arc(0, 0, Math.min(pad.w, pad.h) / 2, 0, Math.PI * 2);
      path.addPath(p, m);
      if (pad.primitives) {
        for (const g of pad.primitives) {
          if (g.kind === 'poly' && g.pts && g.pts.length >= 6) addPolyPts(path, g.pts, m);
          else if (g.kind === 'circle') { const c = new Path2D(); c.arc(g.cx, g.cy, g.r, 0, Math.PI * 2); path.addPath(c, m); }
          else if (g.kind === 'rect' && g.pts) addPolyPts(path, g.pts, m);
          // stroked primitives approximated by their outline path with width -> skipped
        }
      }
      break;
    }
    default: {
      const p = new Path2D(); p.rect(-pad.w / 2, -pad.h / 2, pad.w, pad.h);
      path.addPath(p, m);
    }
  }
}

function padWorldMatrix(fp, pad) {
  const c = fpToWorld(fp, pad.x, pad.y);
  // pad angle in file is absolute (includes footprint rotation)
  return new DOMMatrix().translate(c.x, c.y).rotate(-pad.rot);
}

// ---------- layer cache ----------

class LayerCache {
  constructor() {
    this.zoneFill = null;            // Path2D
    this.strokes = new Map();        // width -> Path2D (tracks + graphics lines)
    this.fill = null;                // Path2D (smd pads, filled gfx)
    this.thtFill = null;             // Path2D (THT pads, copper only)
    this.viaFill = null;             // Path2D
    this.holes = null;               // Path2D (destination-out)
    this.texts = [];                 // {text,wx,wy,rot,eff}
    this.padLabels = [];             // {wx,wy,size,number,net}
    this.trackLabels = [];           // {x1,y1,x2,y2,width,net}
  }
  strokePath(w) {
    let p = this.strokes.get(w);
    if (!p) { p = new Path2D(); this.strokes.set(w, p); }
    return p;
  }
  ensure(prop) { if (!this[prop]) this[prop] = new Path2D(); return this[prop]; }
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.board = null;
    this.view = { scale: 5, tx: 0, ty: 0 };
    this.layerState = new Map();   // name -> {visible, alpha}
    this.layerCaches = new Map();  // name -> LayerCache
    this.layerCanvases = new Map();
    this.contentLayers = [];       // ordered for panel
    this.order = [];               // draw order
    this.showFills = true;
    this.showLabels = true;
    this.singleMode = false;
    this.activeLayer = 'F.Cu';
    this.dimFactor = 0.14;
    this.highlightNet = null;
    this.highlightCache = new Map(); // net -> Map<layer, {strokes:Map,fill,zone}>
    this.selectedFp = null;
    this._raf = 0;
    this._scratch = document.createElement('canvas').getContext('2d');
    this.onViewChange = null;
  }

  setBoard(board) {
    this.board = board;
    this.layerCaches.clear();
    this.highlightCache.clear();
    this.highlightNet = null;
    this.selectedFp = null;

    // which layers actually contain something
    const used = new Set();
    for (const t of board.tracks) used.add(t.layer);
    for (const a of board.trackArcs) used.add(a.layer);
    for (const v of board.vias) { used.add('F.Cu'); used.add('B.Cu'); }
    for (const z of board.zones) { for (const f of z.fills) used.add(f.layer); for (const l of z.layers) used.add(l); }
    for (const g of board.graphics) used.add(g.layer);
    for (const t of board.texts) used.add(t.layer);
    for (const fp of board.footprints) {
      for (const g of fp.graphics) used.add(g.layer);
      for (const t of fp.texts) used.add(t.layer);
      for (const p of fp.pads) for (const l of p.layers) used.add(l);
    }
    const known = board.layers.map((l) => l.name);
    const content = known.filter((n) => used.has(n));
    this.contentLayers = content.sort((a, b) => {
      const ia = PANEL_ORDER.indexOf(a), ib = PANEL_ORDER.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
    this.order = drawOrder(content);

    this.layerState.clear();
    for (const n of content) {
      this.layerState.set(n, { visible: DEFAULT_VISIBLE.has(n) || /\.Cu$/.test(n), alpha: 0.87 });
    }
    if (!content.includes(this.activeLayer)) this.activeLayer = content.includes('F.Cu') ? 'F.Cu' : content[0];
    this.buildCaches();
    this.fit();
  }

  // ---------- cache building ----------

  cacheFor(name) {
    let c = this.layerCaches.get(name);
    if (!c) { c = new LayerCache(); this.layerCaches.set(name, c); }
    return c;
  }

  buildCaches() {
    const b = this.board;
    // zones
    for (const z of b.zones) {
      for (const f of z.fills) {
        const cache = this.cacheFor(f.layer);
        addPolyPts(cache.ensure('zoneFill'), f.pts, null);
      }
    }
    // tracks
    for (const t of b.tracks) {
      const cache = this.cacheFor(t.layer);
      const p = cache.strokePath(t.width);
      p.moveTo(t.x1, t.y1); p.lineTo(t.x2, t.y2);
      if (t.net) cache.trackLabels.push(t);
    }
    for (const a of b.trackArcs) {
      const cache = this.cacheFor(a.layer);
      const p = cache.strokePath(a.width);
      p.moveTo(a.pts[0], a.pts[1]);
      for (let i = 2; i < a.pts.length; i += 2) p.lineTo(a.pts[i], a.pts[i + 1]);
    }
    // vias
    for (const v of b.vias) {
      for (const cu of this.copperSpan(v.layers)) {
        const cache = this.cacheFor(cu);
        const p = cache.ensure('viaFill');
        p.moveTo(v.x + v.size / 2, v.y);
        p.arc(v.x, v.y, v.size / 2, 0, Math.PI * 2);
        const hp = cache.ensure('holes');
        hp.moveTo(v.x + v.drill / 2, v.y);
        hp.arc(v.x, v.y, v.drill / 2, 0, Math.PI * 2);
      }
    }
    // board graphics + texts
    for (const g of b.graphics) this.addGraphic(this.cacheFor(g.layer), g, null);
    for (const t of b.texts) this.addText(this.cacheFor(t.layer), t, null, 0);
    // footprints
    for (const fp of b.footprints) {
      const m = fpMatrix(fp);
      for (const g of fp.graphics) this.addGraphic(this.cacheFor(g.layer), g, m);
      for (const t of fp.texts) this.addText(this.cacheFor(t.layer), t, fp, fp.rot);
      for (const pad of fp.pads) this.addPad(fp, pad);
    }
  }

  copperSpan(fromTo) {
    // via layer pair -> all copper layers in between (simplified: all coppers for through vias)
    const cus = this.board.copperLayers.length ? this.board.copperLayers : ['F.Cu', 'B.Cu'];
    if (!fromTo || fromTo.length < 2) return cus;
    const i1 = cus.indexOf(fromTo[0]), i2 = cus.indexOf(fromTo[1]);
    if (i1 === -1 || i2 === -1) return cus;
    const [a, bb] = i1 < i2 ? [i1, i2] : [i2, i1];
    return cus.slice(a, bb + 1);
  }

  addGraphic(cache, g, m) {
    if (g.kind === 'circle') {
      if (g.fill) {
        const p = new Path2D(); p.arc(g.cx, g.cy, g.r, 0, Math.PI * 2);
        const f = cache.ensure('fill');
        if (m) f.addPath(p, m); else f.addPath(p);
      } else {
        const p = new Path2D(); p.arc(g.cx, g.cy, g.r, 0, Math.PI * 2);
        const s = cache.strokePath(g.width || 0.1);
        if (m) s.addPath(p, m); else s.addPath(p);
      }
      return;
    }
    if (!g.pts || g.pts.length < 4) return;
    if (g.fill && g.pts.length >= 6) {
      addPolyPts(cache.ensure('fill'), g.pts, m);
      return;
    }
    const p = new Path2D();
    p.moveTo(g.pts[0], g.pts[1]);
    for (let i = 2; i < g.pts.length; i += 2) p.lineTo(g.pts[i], g.pts[i + 1]);
    if (g.closed) p.closePath();
    const s = cache.strokePath(g.width || 0.1);
    if (m) s.addPath(p, m); else s.addPath(p);
  }

  addText(cache, t, fp, fpRot) {
    let wx = t.x, wy = t.y;
    if (fp) { const w = fpToWorld(fp, t.x, t.y); wx = w.x; wy = w.y; }
    cache.texts.push({ text: t.text, wx, wy, rot: t.rot || 0, eff: t.eff });
  }

  addPad(fp, pad) {
    const m = padWorldMatrix(fp, pad);
    const isNpth = pad.type === 'np_thru_hole';
    for (const layer of pad.layers) {
      if (!this.layerState.has(layer) && !this.board.layers.some((l) => l.name === layer)) continue;
      const cache = this.cacheFor(layer);
      const isCu = /\.Cu$/.test(layer);
      if (isNpth && isCu) continue; // no copper, hole punched below
      const target = (isCu && (pad.type === 'thru_hole')) ? cache.ensure('thtFill') : cache.ensure('fill');
      addPadShape(target, pad, m);
    }
    // drill hole on all copper layers
    if (pad.drill && (pad.type === 'thru_hole' || isNpth)) {
      const cus = this.board.copperLayers.length ? this.board.copperLayers : ['F.Cu', 'B.Cu'];
      for (const cu of cus) {
        const cache = this.cacheFor(cu);
        const hp = cache.ensure('holes');
        const hm = new DOMMatrix().translate(m.e, m.f).rotate(-pad.rot).translate(pad.drill.offsetX, pad.drill.offsetY);
        if (pad.drill.w === pad.drill.h) {
          const p = new Path2D(); p.arc(0, 0, pad.drill.w / 2, 0, Math.PI * 2);
          hp.addPath(p, hm);
        } else addOval(hp, pad.drill.w, pad.drill.h, hm);
      }
    }
    // labels on primary copper layer
    const cuLayer = pad.layers.find((l) => /\.Cu$/.test(l));
    if (cuLayer && !isNpth && (pad.number || pad.net)) {
      this.cacheFor(cuLayer).padLabels.push({
        wx: m.e, wy: m.f,
        size: Math.min(pad.w, pad.h) || 0.5,
        number: pad.number, net: pad.net,
      });
    }
  }

  // ---------- view ----------

  fit() {
    if (!this.board) return;
    this.userMoved = false;
    const bb = this.board.bbox;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) { this._pendingFit = true; return; } // canvas not laid out yet
    this._pendingFit = false;
    const w = bb.maxX - bb.minX, h = bb.maxY - bb.minY;
    if (w <= 0 || h <= 0) return;
    this.view.scale = Math.min(cw / (w * 1.08), ch / (h * 1.08));
    this.view.tx = cw / 2 - (bb.minX + w / 2) * this.view.scale;
    this.view.ty = ch / 2 - (bb.minY + h / 2) * this.view.scale;
    this.requestRender();
  }

  // Keeps a fitted view fitted; a view the user moved keeps its center.
  handleResize() {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) return;
    if (!this.userMoved || this._pendingFit) this.fit();
    else if (this._lastW) {
      this.view.tx += (cw - this._lastW) / 2;
      this.view.ty += (ch - this._lastH) / 2;
    }
    this._lastW = cw; this._lastH = ch;
    this.render(); // before paint, so the stretched old bitmap is never shown
  }

  screenToWorld(px, py) {
    return { x: (px - this.view.tx) / this.view.scale, y: (py - this.view.ty) / this.view.scale };
  }

  zoomAt(px, py, factor) {
    this.userMoved = true;
    const w = this.screenToWorld(px, py);
    this.view.scale = Math.min(5000, Math.max(0.05, this.view.scale * factor));
    this.view.tx = px - w.x * this.view.scale;
    this.view.ty = py - w.y * this.view.scale;
    this.requestRender();
  }

  pan(dx, dy) {
    this.userMoved = true;
    this.view.tx += dx; this.view.ty += dy;
    this.requestRender();
  }

  centerOn(x, y) {
    this.userMoved = true;
    this.view.tx = this.canvas.clientWidth / 2 - x * this.view.scale;
    this.view.ty = this.canvas.clientHeight / 2 - y * this.view.scale;
    this.requestRender();
  }

  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); });
  }

  // ---------- rendering ----------

  layerCanvas(name, pw, ph) {
    let c = this.layerCanvases.get(name);
    if (!c) { c = document.createElement('canvas'); this.layerCanvases.set(name, c); }
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    return c;
  }

  effAlpha(name) {
    const st = this.layerState.get(name);
    if (!st || !st.visible) return 0;
    let a = st.alpha;
    if (this.singleMode && name !== this.activeLayer) a *= this.dimFactor;
    return a;
  }

  render() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) return; // drawImage throws on a zero-sized layer canvas
    if (this._pendingFit) { this.fit(); return; }
    const pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw; this.canvas.height = ph;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, pw, ph);
    if (!this.board) return;

    const { scale, tx, ty } = this.view;
    const dim = this.highlightNet ? 0.35 : 1;

    for (const name of this.order) {
      const alpha = this.effAlpha(name);
      if (alpha <= 0.004) continue;
      const lc = this.layerCanvas(name, pw, ph);
      const octx = lc.getContext('2d');
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.clearRect(0, 0, pw, ph);
      octx.setTransform(scale * dpr, 0, 0, scale * dpr, tx * dpr, ty * dpr);
      this.drawLayerContent(octx, name);
      ctx.globalAlpha = alpha * dim;
      ctx.drawImage(lc, 0, 0);
    }
    ctx.globalAlpha = 1;

    // net highlight overlay
    if (this.highlightNet) {
      ctx.setTransform(scale * dpr, 0, 0, scale * dpr, tx * dpr, ty * dpr);
      this.drawNetHighlight(ctx);
    }
    // selected footprint marker
    if (this.selectedFp) {
      ctx.setTransform(scale * dpr, 0, 0, scale * dpr, tx * dpr, ty * dpr);
      this.drawSelection(ctx, this.selectedFp);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.onViewChange) this.onViewChange();
  }

  drawLayerContent(ctx, name) {
    const cache = this.layerCaches.get(name);
    if (!cache) return;
    const color = layerColor(name);
    const isCu = /\.Cu$/.test(name);
    const scale = this.view.scale;
    const hairline = 1 / scale;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (cache.zoneFill && this.showFills) {
      ctx.fillStyle = color;
      ctx.fill(cache.zoneFill);
    }
    ctx.strokeStyle = color;
    for (const [w, path] of cache.strokes) {
      ctx.lineWidth = Math.max(w, hairline);
      ctx.stroke(path);
    }
    if (cache.fill) { ctx.fillStyle = color; ctx.fill(cache.fill); }
    if (cache.thtFill) { ctx.fillStyle = THT_COLOR; ctx.fill(cache.thtFill); }
    if (cache.viaFill) { ctx.fillStyle = VIA_COLOR; ctx.fill(cache.viaFill); }
    if (cache.holes) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fill(cache.holes);
      ctx.globalCompositeOperation = 'source-over';
    }
    // texts
    if (cache.texts.length) this.drawTexts(ctx, cache.texts, name, color);
    // pad / track labels
    if (this.showLabels && isCu) this.drawCopperLabels(ctx, cache);
  }

  drawTexts(ctx, texts, layerName, color) {
    const view = this.viewWorldRect();
    ctx.fillStyle = color;
    for (const t of texts) {
      if (t.wx < view.x0 - 20 || t.wx > view.x1 + 20 || t.wy < view.y0 - 20 || t.wy > view.y1 + 20) continue;
      const h = t.eff.h || 1;
      if (h * this.view.scale < 0.8) continue;
      // KiCad renders text WYSIWYG: stored angle + mirror, justification in the
      // text's local frame, multi-line with ~1.61x line pitch (trailing empty
      // lines count for alignment, matching KiCad).
      const lines = t.text.split('\n');
      const n = lines.length;
      const interline = h * 1.61;
      ctx.save();
      ctx.translate(t.wx, t.wy);
      ctx.rotate(-(t.rot || 0) * DEG2RAD);
      if (t.eff.mirror) ctx.scale(-1, 1);
      ctx.font = `${t.eff.bold ? 'bold ' : ''}${(h * 1.4).toFixed(3)}px system-ui, sans-serif`;
      ctx.textAlign = t.eff.halign === 'left' ? 'left' : t.eff.halign === 'right' ? 'right' : 'center';
      ctx.textBaseline = 'middle';
      let c0; // center y of the first line in local coords
      if (t.eff.valign === 'bottom') c0 = -h / 2 - (n - 1) * interline;
      else if (t.eff.valign === 'top') c0 = h / 2;
      else c0 = -((n - 1) * interline) / 2;
      for (let i = 0; i < n; i++) {
        if (lines[i]) ctx.fillText(lines[i], 0, c0 + i * interline);
      }
      ctx.restore();
    }
  }

  drawCopperLabels(ctx, cache) {
    const scale = this.view.scale;
    const view = this.viewWorldRect();
    ctx.textAlign = 'center';
    // pad numbers + net names
    for (const l of cache.padLabels) {
      const px = l.size * scale;
      if (px < 14) continue;
      if (l.wx < view.x0 || l.wx > view.x1 || l.wy < view.y0 || l.wy > view.y1) continue;
      const fs = l.size * 0.34;
      ctx.font = `${fs.toFixed(3)}px system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      if (l.net) {
        ctx.textBaseline = 'bottom';
        ctx.fillText(l.number, l.wx, l.wy - l.size * 0.02);
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        let short = netLabel(l.net);
        if (short.length > 12) short = short.slice(0, 12) + '…';
        ctx.fillText(short, l.wx, l.wy + l.size * 0.02);
      } else {
        ctx.textBaseline = 'middle';
        ctx.fillText(l.number, l.wx, l.wy);
      }
    }
    // net names along tracks
    if (scale > 18) {
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      for (const t of cache.trackLabels) {
        const mx = (t.x1 + t.x2) / 2, my = (t.y1 + t.y2) / 2;
        if (mx < view.x0 || mx > view.x1 || my < view.y0 || my > view.y1) continue;
        const dx = t.x2 - t.x1, dy = t.y2 - t.y1;
        const len = Math.hypot(dx, dy);
        if (len * scale < 60) continue;
        const fs = Math.min(t.width * 0.85, len / (t.net.length * 0.7));
        if (fs * scale < 6) continue;
        let ang = Math.atan2(dy, dx);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(ang);
        ctx.font = `${fs.toFixed(3)}px system-ui, sans-serif`;
        ctx.fillText(netLabel(t.net), 0, 0);
        ctx.restore();
      }
    }
  }

  viewWorldRect() {
    const a = this.screenToWorld(0, 0);
    const b = this.screenToWorld(this.canvas.clientWidth, this.canvas.clientHeight);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }

  // ---------- net highlight ----------

  netGeometry(net) {
    let byLayer = this.highlightCache.get(net);
    if (byLayer) return byLayer;
    byLayer = new Map();
    const get = (layer) => {
      let e = byLayer.get(layer);
      if (!e) { e = { strokes: new Map(), fill: new Path2D(), zone: new Path2D(), hasZone: false, hasFill: false }; byLayer.set(layer, e); }
      return e;
    };
    const b = this.board;
    for (const t of b.tracks) {
      if (t.net !== net) continue;
      const e = get(t.layer);
      let p = e.strokes.get(t.width);
      if (!p) { p = new Path2D(); e.strokes.set(t.width, p); }
      p.moveTo(t.x1, t.y1); p.lineTo(t.x2, t.y2);
    }
    for (const a of b.trackArcs) {
      if (a.net !== net) continue;
      const e = get(a.layer);
      let p = e.strokes.get(a.width);
      if (!p) { p = new Path2D(); e.strokes.set(a.width, p); }
      p.moveTo(a.pts[0], a.pts[1]);
      for (let i = 2; i < a.pts.length; i += 2) p.lineTo(a.pts[i], a.pts[i + 1]);
    }
    for (const v of b.vias) {
      if (v.net !== net) continue;
      for (const cu of this.copperSpan(v.layers)) {
        const e = get(cu);
        e.fill.moveTo(v.x + v.size / 2, v.y);
        e.fill.arc(v.x, v.y, v.size / 2, 0, Math.PI * 2);
        e.hasFill = true;
      }
    }
    for (const fp of b.footprints) {
      for (const pad of fp.pads) {
        if (pad.net !== net) continue;
        const m = padWorldMatrix(fp, pad);
        for (const layer of pad.layers) {
          if (!/\.Cu$/.test(layer)) continue;
          const e = get(layer);
          addPadShape(e.fill, pad, m);
          e.hasFill = true;
        }
      }
    }
    for (const z of b.zones) {
      if (z.net !== net) continue;
      for (const f of z.fills) {
        const e = get(f.layer);
        addPolyPts(e.zone, f.pts, null);
        e.hasZone = true;
      }
    }
    this.highlightCache.set(net, byLayer);
    return byLayer;
  }

  drawNetHighlight(ctx) {
    const geo = this.netGeometry(this.highlightNet);
    const hairline = 1 / this.view.scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const name of this.order) {
      if (this.effAlpha(name) <= 0.004) continue;
      const e = geo.get(name);
      if (!e) continue;
      const color = lighten(layerColor(name), 0.72);
      if (e.hasZone && this.showFills) {
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = color;
        ctx.fill(e.zone);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = color;
      for (const [w, p] of e.strokes) {
        ctx.lineWidth = Math.max(w, hairline);
        ctx.stroke(p);
      }
      if (e.hasFill) { ctx.fillStyle = color; ctx.fill(e.fill); }
    }
  }

  drawSelection(ctx, fp) {
    const bb = fp.bbox;
    const pad = 0.4;
    ctx.save();
    ctx.translate(fp.x, fp.y);
    ctx.rotate(-fp.rot * DEG2RAD);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.5 / this.view.scale;
    ctx.setLineDash([4 / this.view.scale, 3 / this.view.scale]);
    ctx.strokeRect(bb.minX - pad, bb.minY - pad, bb.maxX - bb.minX + 2 * pad, bb.maxY - bb.minY + 2 * pad);
    ctx.restore();
  }

  // ---------- hit testing ----------

  visibleCu(layer) {
    const st = this.layerState.get(layer);
    return st && st.visible && /\.Cu$/.test(layer);
  }

  hitTest(wx, wy) {
    // the active layer gets priority: a wire on the selected layer wins over
    // a pad on another layer behind it
    const st = this.layerState.get(this.activeLayer);
    if (st && st.visible) {
      const hit = this.hitTestPass(wx, wy, this.activeLayer);
      if (hit) return hit;
    }
    return this.hitTestPass(wx, wy, null);
  }

  // only: restrict matches to this layer (null = any visible layer)
  hitTestPass(wx, wy, only) {
    const tol = 4 / this.view.scale;
    const b = this.board;
    if (!b) return null;

    const padOk = (pad) => only
      ? pad.layers.includes(only)
      : pad.layers.some((l) => this.visibleCu(l) || /Mask|Paste/.test(l) && this.layerState.get(l) && this.layerState.get(l).visible);
    const cuOk = (layer) => only ? layer === only : this.visibleCu(layer) && this.effAlpha(layer) > 0.05;

    // pads first
    for (const fp of b.footprints) {
      const local = this.worldToFpLocal(fp, wx, wy);
      const bb = fp.bbox, slop = 1.5;
      if (local.x < bb.minX - slop || local.x > bb.maxX + slop || local.y < bb.minY - slop || local.y > bb.maxY + slop) continue;
      for (const pad of fp.pads) {
        if (!padOk(pad)) continue;
        const c = fpToWorld(fp, pad.x, pad.y);
        const a = pad.rot * DEG2RAD;
        const dx = wx - c.x, dy = wy - c.y;
        // rotate world delta into pad frame (inverse of rotate(-pad.rot))
        const lx = Math.cos(a) * dx - Math.sin(a) * dy;
        const ly = Math.sin(a) * dx + Math.cos(a) * dy;
        const hw = pad.w / 2 + tol / 2, hh = pad.h / 2 + tol / 2;
        let inside = false;
        if (pad.shape === 'circle') inside = Math.hypot(lx, ly) <= hw;
        else if (pad.shape === 'oval') inside = (lx * lx) / (hw * hw) + (ly * ly) / (hh * hh) <= 1.15;
        else inside = Math.abs(lx) <= hw && Math.abs(ly) <= hh;
        if (inside) return { type: 'pad', fp, pad, net: pad.net };
      }
    }
    // vias
    for (const v of b.vias) {
      if (Math.hypot(wx - v.x, wy - v.y) <= v.size / 2 + tol / 2) {
        const span = this.copperSpan(v.layers);
        if (only ? span.includes(only) : span.some((l) => this.visibleCu(l)))
          return { type: 'via', via: v, net: v.net };
      }
    }
    // tracks
    let best = null, bestD = Infinity;
    for (const t of b.tracks) {
      if (!cuOk(t.layer)) continue;
      const d = distToSegment(wx, wy, t.x1, t.y1, t.x2, t.y2);
      if (d <= t.width / 2 + tol && d < bestD) { bestD = d; best = { type: 'track', track: t, net: t.net }; }
    }
    if (best) return best;
    for (const a of b.trackArcs) {
      if (!cuOk(a.layer)) continue;
      for (let i = 2; i < a.pts.length; i += 2) {
        const d = distToSegment(wx, wy, a.pts[i - 2], a.pts[i - 1], a.pts[i], a.pts[i + 1]);
        if (d <= a.width / 2 + tol) return { type: 'track', track: a, net: a.net };
      }
    }
    // footprint body (unrestricted pass only)
    if (!only) {
      for (const fp of b.footprints) {
        const st = this.layerState.get(fp.layer);
        if (st && !st.visible) continue;
        const local = this.worldToFpLocal(fp, wx, wy);
        const bb = fp.bbox;
        if (local.x >= bb.minX && local.x <= bb.maxX && local.y >= bb.minY && local.y <= bb.maxY)
          return { type: 'footprint', fp, net: null };
      }
    }
    // zones (fills visible only)
    if (this.showFills) {
      const sc = this._scratch;
      for (const z of b.zones) {
        if (!z.net) continue;
        for (const f of z.fills) {
          if (only ? f.layer !== only : !(this.visibleCu(f.layer) && this.effAlpha(f.layer) > 0.05)) continue;
          const p = new Path2D();
          addPolyPts(p, f.pts, null);
          if (sc.isPointInPath(p, wx, wy)) return { type: 'zone', zone: z, net: z.net };
        }
      }
    }
    return null;
  }

  worldToFpLocal(fp, wx, wy) {
    const a = fp.rot * DEG2RAD;
    const dx = wx - fp.x, dy = wy - fp.y;
    return { x: Math.cos(a) * dx - Math.sin(a) * dy, y: Math.sin(a) * dx + Math.cos(a) * dy };
  }
}

export function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
