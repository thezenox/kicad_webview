// Canvas renderer for KiCad schematics, styled after eeschema's classic theme.
import { DEG2RAD } from './kicad_parser.js?v=20261102';
import { distToSegment } from './render.js?v=20261102';
import { buildSchNetlist } from './sch_parser.js?v=20261102';

const SCH_COLORS = {
  bg: 'rgb(245,244,239)',
  bodyFill: 'rgb(255,255,194)',
  outline: 'rgb(132,0,0)',
  pin: 'rgb(132,0,0)',
  pinName: 'rgb(0,100,100)',
  pinNumber: 'rgb(169,0,0)',
  fields: 'rgb(0,100,100)',
  wire: 'rgb(0,150,0)',
  bus: 'rgb(0,0,132)',
  junction: 'rgb(0,150,0)',
  labelLocal: 'rgb(0,0,0)',
  labelGlobal: 'rgb(132,0,0)',
  labelHier: 'rgb(114,86,0)',
  noConnect: 'rgb(0,0,132)',
  notes: 'rgb(0,0,0)',
  frame: 'rgb(132,0,0)',
  dnp: 'rgba(200,0,0,0.9)',
  highlight: 'rgba(255,40,215,0.55)',
  highlightSolid: 'rgb(230,20,190)',
};

const PAPER_SIZES = {
  A5: [210, 148], A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841],
  USLetter: [279.4, 215.9], USLegal: [355.6, 215.9],
};

const SCH_WIRE_W = 0.1524;   // default wire/pin width in mm
const SCH_LINE_W = 0.1524;

// symbol instance transform: lib coords are y-up; sheet coords are y-down.
function symMatrix(sym) {
  let m = new DOMMatrix().translate(sym.x, sym.y).rotate(-(sym.rot || 0));
  if (sym.mirror === 'x') m = m.scale(1, -1);
  if (sym.mirror === 'y') m = m.scale(-1, 1);
  return m.scale(1, -1); // y-up -> y-down
}

function matApply(m, x, y) {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

// split KiCad text markup into runs:
// "~{B}" = overline (negated signal), "_{B}" = subscript, "^{B}" = superscript
function schMarkupRuns(s) {
  const runs = [];
  const re = /([~_^])\{([^}]*)\}/g;
  let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) runs.push({ t: s.slice(last, m.index) });
    runs.push({ t: m[2], over: m[1] === '~', sub: m[1] === '_', sup: m[1] === '^' });
    last = re.lastIndex;
  }
  if (last < s.length) runs.push({ t: s.slice(last) });
  if (!runs.length) runs.push({ t: '' });
  return runs;
}

function schStripMarkup(s) {
  return String(s).replace(/[~_^]\{([^}]*)\}/g, '$1');
}

export class SchRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sch = null;
    this.view = { scale: 4, tx: 0, ty: 0 };
    this.netlist = null;
    this.highlightRoots = null;   // Set of connectivity roots
    this.highlightName = null;
    this.selectedSym = null;
    this._raf = 0;
    this.onViewChange = null;
    this.onSelect = null;         // cross-probe callback: ({type:'net'|'symbol'|null, ...})
  }

  setSchematic(sch) {
    this.sch = sch;
    this.highlightRoots = null;
    this.highlightName = null;
    this.selectedSym = null;
    const p = PAPER_SIZES[sch.paper] || PAPER_SIZES.A4;
    this.paperW = p[0]; this.paperH = p[1];
    // world bbox of each symbol (graphics + pins)
    for (const sym of sch.symbols) {
      sym._m = symMatrix(sym);
      sym._bbox = this.symbolBBox(sym);
    }
    this.netlist = buildSchNetlist(sch, (sym, pin) => matApply(sym._m || symMatrix(sym), pin.x, pin.y));
    this.fit();
  }

  libFor(sym) { return this.sch.libSymbols.get(sym.libId) || null; }

  activeUnits(sym) {
    const lib = this.libFor(sym);
    if (!lib) return [];
    return lib.units.filter((u) => (u.unit === 0 || u.unit === sym.unit) && (u.style === 0 || u.style === 1));
  }

  symbolBBox(sym) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const acc = (p) => {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    };
    const m = sym._m;
    for (const u of this.activeUnits(sym)) {
      for (const g of u.graphics) {
        if (g.kind === 'rect') { acc(matApply(m, g.x0, g.y0)); acc(matApply(m, g.x1, g.y1)); }
        else if (g.kind === 'circle') { acc(matApply(m, g.cx - g.r, g.cy - g.r)); acc(matApply(m, g.cx + g.r, g.cy + g.r)); }
        else if (g.pts) for (let i = 0; i < g.pts.length; i += 2) acc(matApply(m, g.pts[i], g.pts[i + 1]));
      }
      for (const pin of u.pins) {
        acc(matApply(m, pin.x, pin.y));
        acc(matApply(m, pin.x + pin.length * Math.cos(pin.angle * DEG2RAD), pin.y + pin.length * Math.sin(pin.angle * DEG2RAD)));
      }
    }
    if (minX === Infinity) { minX = sym.x - 1; maxX = sym.x + 1; minY = sym.y - 1; maxY = sym.y + 1; }
    return { minX, minY, maxX, maxY };
  }

  // ---------- view ----------

  fit() {
    if (!this.sch) return;
    this.userMoved = false;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) { this._pendingFit = true; return; }
    this._pendingFit = false;
    this.view.scale = Math.min(cw / (this.paperW * 1.04), ch / (this.paperH * 1.04));
    this.view.tx = cw / 2 - (this.paperW / 2) * this.view.scale;
    this.view.ty = ch / 2 - (this.paperH / 2) * this.view.scale;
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
    this.view.scale = Math.min(2000, Math.max(0.1, this.view.scale * factor));
    this.view.tx = px - w.x * this.view.scale;
    this.view.ty = py - w.y * this.view.scale;
    this.requestRender();
  }

  pan(dx, dy) { this.userMoved = true; this.view.tx += dx; this.view.ty += dy; this.requestRender(); }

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

  render() {
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) return;
    if (this._pendingFit) { this.fit(); return; }
    const pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph; }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#31363b';
    ctx.fillRect(0, 0, pw, ph);
    if (!this.sch) return;
    const { scale, tx, ty } = this.view;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, tx * dpr, ty * dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // paper
    ctx.fillStyle = SCH_COLORS.bg;
    ctx.fillRect(0, 0, this.paperW, this.paperH);
    this.drawFrame(ctx);

    const hairline = 1 / scale;
    const lw = (w) => Math.max(w || SCH_LINE_W, hairline);

    // net highlight underlay
    if (this.highlightRoots && this.highlightRoots.size) this.drawNetHighlight(ctx);

    // wires + buses
    ctx.strokeStyle = SCH_COLORS.wire;
    ctx.lineWidth = lw(SCH_WIRE_W);
    ctx.beginPath();
    for (const w of this.sch.wires) { ctx.moveTo(w.pts[0], w.pts[1]); ctx.lineTo(w.pts[2], w.pts[3]); }
    ctx.stroke();
    if (this.sch.buses.length) {
      ctx.strokeStyle = SCH_COLORS.bus;
      ctx.lineWidth = lw(SCH_WIRE_W * 3);
      ctx.beginPath();
      for (const b of this.sch.buses) { ctx.moveTo(b.pts[0], b.pts[1]); ctx.lineTo(b.pts[2], b.pts[3]); }
      ctx.stroke();
    }
    // junctions
    ctx.fillStyle = SCH_COLORS.junction;
    for (const j of this.sch.junctions) {
      ctx.beginPath();
      ctx.arc(j.x, j.y, 0.4572, 0, Math.PI * 2);
      ctx.fill();
    }
    // no-connect
    ctx.strokeStyle = SCH_COLORS.noConnect;
    ctx.lineWidth = lw(SCH_LINE_W);
    const nc = 0.635;
    for (const n of this.sch.noConnects) {
      ctx.beginPath();
      ctx.moveTo(n.x - nc, n.y - nc); ctx.lineTo(n.x + nc, n.y + nc);
      ctx.moveTo(n.x - nc, n.y + nc); ctx.lineTo(n.x + nc, n.y - nc);
      ctx.stroke();
    }
    // symbols
    for (const sym of this.sch.symbols) this.drawSymbol(ctx, sym);
    // labels
    for (const l of this.sch.labels) this.drawLocalLabel(ctx, l);
    for (const l of this.sch.globalLabels) this.drawGlobalLabel(ctx, l);
    for (const l of this.sch.hierLabels) this.drawHierLabel(ctx, l);
    // free text
    for (const t of this.sch.texts) {
      this.drawText(ctx, t.text, t.x, t.y, t.rot, t.eff, SCH_COLORS.notes);
    }
    // selection
    if (this.selectedSym) {
      const bb = this.selectedSym._bbox;
      ctx.fillStyle = SCH_COLORS.highlight.replace('0.55', '0.18');
      ctx.strokeStyle = SCH_COLORS.highlightSolid;
      ctx.lineWidth = Math.max(0.3, 2 / scale);
      const pad = 1;
      ctx.beginPath();
      ctx.rect(bb.minX - pad, bb.minY - pad, bb.maxX - bb.minX + 2 * pad, bb.maxY - bb.minY + 2 * pad);
      ctx.fill();
      ctx.stroke();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.onViewChange) this.onViewChange();
  }

  drawNetHighlight(ctx) {
    const w = Math.max(1.2, 6 / this.view.scale);
    ctx.strokeStyle = SCH_COLORS.highlight;
    ctx.lineWidth = w;
    ctx.beginPath();
    const wires = this.sch.wires;
    for (let i = 0; i < wires.length; i++) {
      if (!this.highlightRoots.has(this.netlist.rootOfWire(i))) continue;
      ctx.moveTo(wires[i].pts[0], wires[i].pts[1]);
      ctx.lineTo(wires[i].pts[2], wires[i].pts[3]);
    }
    ctx.stroke();
    // mark attached labels
    ctx.fillStyle = SCH_COLORS.highlight;
    const mark = (l) => {
      if (this.netlist.rootOfPoint(l.x, l.y) >= 0 && this.highlightRoots.has(this.netlist.rootOfPoint(l.x, l.y))) {
        ctx.beginPath();
        ctx.arc(l.x, l.y, w * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    for (const l of this.sch.labels) mark(l);
    for (const l of this.sch.globalLabels) mark(l);
    for (const l of this.sch.hierLabels) mark(l);
  }

  // multi-line schematic text with eeschema "spin" normalization:
  // 180/270 degree text is drawn readable with flipped justification.
  // Supports KiCad's ~{TEXT} markup (overline = negated signal).
  drawText(ctx, text, x, y, rot, eff, color, boldOverride) {
    let halign = eff.halign, valign = eff.valign;
    let r = ((rot || 0) % 360 + 360) % 360;
    if (r >= 180) {
      r -= 180;
      halign = halign === 'left' ? 'right' : halign === 'right' ? 'left' : halign;
      valign = valign === 'top' ? 'bottom' : valign === 'bottom' ? 'top' : valign;
    }
    const h = eff.h || 1.27;
    if (h * this.view.scale < 0.5) return; // truly invisible below half a pixel
    const lines = String(text).split('\n');
    const n = lines.length;
    const interline = h * 1.61;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-r * DEG2RAD);
    ctx.font = `${eff.bold || boldOverride ? 'bold ' : ''}${eff.italic ? 'italic ' : ''}${(h * 1.4).toFixed(3)}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    let c0;
    if (valign === 'bottom') c0 = -h / 2 - (n - 1) * interline;
    else if (valign === 'top') c0 = h / 2;
    else c0 = -((n - 1) * interline) / 2;
    for (let i = 0; i < n; i++) {
      if (lines[i]) this.drawRuns(ctx, lines[i], 0, c0 + i * interline, halign, h, color);
    }
    ctx.restore();
  }

  // draw one line of text (with ~{...} overline runs) in the current transform.
  // caller must have set ctx.font and textBaseline='middle'.
  drawRuns(ctx, line, x, y, halign, h, color) {
    const runs = schMarkupRuns(line);
    ctx.fillStyle = color;
    if (runs.length === 1 && !runs[0].over && !runs[0].sub && !runs[0].sup) {
      ctx.textAlign = halign === 'left' ? 'left' : halign === 'right' ? 'right' : 'center';
      ctx.fillText(runs[0].t, x, y);
      return;
    }
    const baseFont = ctx.font;
    const smallFont = baseFont.replace(/([\d.]+)px/, (m, n) => (parseFloat(n) * 0.7).toFixed(3) + 'px');
    const ws = runs.map((r) => {
      ctx.font = r.sub || r.sup ? smallFont : baseFont;
      return ctx.measureText(r.t).width;
    });
    const total = ws.reduce((a, b) => a + b, 0);
    let sx = x + (halign === 'left' ? 0 : halign === 'right' ? -total : -total / 2);
    ctx.textAlign = 'left';
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      ctx.font = r.sub || r.sup ? smallFont : baseFont;
      const dy = r.sub ? h * 0.28 : r.sup ? -h * 0.42 : 0;
      ctx.fillText(r.t, sx, y + dy);
      if (r.over && r.t) {
        ctx.strokeStyle = color;
        ctx.lineWidth = h * 0.1;
        ctx.beginPath();
        ctx.moveTo(sx, y - h * 0.68);
        ctx.lineTo(sx + ws[i], y - h * 0.68);
        ctx.stroke();
      }
      sx += ws[i];
    }
    ctx.font = baseFont;
  }

  drawSymbol(ctx, sym) {
    const lib = this.libFor(sym);
    if (!lib) return;
    const m = sym._m;
    const scale = this.view.scale;
    const hairline = 1 / scale;
    ctx.save();
    const dm = new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]);

    for (const u of this.activeUnits(sym)) {
      // graphics (background fills first, then outlines)
      for (const pass of [0, 1]) {
        for (const g of u.graphics) {
          if (g.kind === 'text') { if (pass === 1) this.drawLibText(ctx, sym, g); continue; }
          const path = new Path2D();
          if (g.kind === 'rect') {
            const r = new Path2D();
            r.rect(Math.min(g.x0, g.x1), Math.min(g.y0, g.y1), Math.abs(g.x1 - g.x0), Math.abs(g.y1 - g.y0));
            path.addPath(r, dm);
          } else if (g.kind === 'circle') {
            const r = new Path2D();
            r.arc(g.cx, g.cy, g.r, 0, Math.PI * 2);
            path.addPath(r, dm);
          } else if (g.pts && g.pts.length >= 4) {
            const r = new Path2D();
            r.moveTo(g.pts[0], g.pts[1]);
            for (let i = 2; i < g.pts.length; i += 2) r.lineTo(g.pts[i], g.pts[i + 1]);
            if (g.fill !== 'none') r.closePath();
            path.addPath(r, dm);
          } else continue;
          if (pass === 0 && g.fill === 'background') {
            ctx.fillStyle = SCH_COLORS.bodyFill;
            ctx.fill(path);
          } else if (pass === 1) {
            if (g.fill === 'outline') { ctx.fillStyle = SCH_COLORS.outline; ctx.fill(path); }
            ctx.strokeStyle = SCH_COLORS.outline;
            ctx.lineWidth = Math.max(g.width || 0.254, hairline);
            ctx.stroke(path);
          }
        }
      }
      // pins
      for (const pin of u.pins) {
        if (pin.hide) continue;
        this.drawPin(ctx, sym, lib, pin, dm);
      }
    }
    // fields: absolute sheet coords, but the drawn angle is field angle plus
    // symbol rotation (eeschema rotates field text with the symbol transform)
    for (const f of sym.fields) {
      this.drawText(ctx, f.text, f.x, f.y, (f.rot || 0) + (sym.rot || 0), f.eff, SCH_COLORS.fields);
    }
    // DNP marker
    if (sym.dnp) {
      const bb = sym._bbox;
      ctx.strokeStyle = SCH_COLORS.dnp;
      ctx.lineWidth = Math.max(0.4, 2 / scale);
      ctx.beginPath();
      ctx.moveTo(bb.minX, bb.minY); ctx.lineTo(bb.maxX, bb.maxY);
      ctx.moveTo(bb.minX, bb.maxY); ctx.lineTo(bb.maxX, bb.minY);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawLibText(ctx, sym, g) {
    const p = matApply(sym._m, g.x, g.y);
    // lib text rotation combines with instance rotation; keep it simple & readable
    let rot = (g.rot || 0) + (sym.rot || 0);
    this.drawText(ctx, g.text, p.x, p.y, rot, g.eff, SCH_COLORS.notes);
  }

  drawPin(ctx, sym, lib, pin, dm) {
    const scale = this.view.scale;
    const a = pin.angle * DEG2RAD;
    const ex = pin.x + pin.length * Math.cos(a);
    const ey = pin.y + pin.length * Math.sin(a);
    const p1 = matApply(dm, pin.x, pin.y);   // electrical endpoint
    const p2 = matApply(dm, ex, ey);         // body end
    ctx.strokeStyle = SCH_COLORS.pin;
    ctx.lineWidth = Math.max(SCH_WIRE_W, 1 / scale);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    if (scale < 2.5) return; // pin labels below ~2px are invisible anyway
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const horiz = Math.abs(ux) > Math.abs(uy);

    // pin number: above the pin line, centered
    if (!lib.pinNumbersHide && pin.number) {
      const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
      const off = 0.35 + pin.numSize * 0.35;
      const eff = { h: pin.numSize * 0.82, halign: 'center', valign: 'center', mirror: false };
      if (horiz) this.drawText(ctx, pin.number, mx, my - off, 0, eff, SCH_COLORS.pinNumber);
      else this.drawText(ctx, pin.number, mx - off, my, 90, eff, SCH_COLORS.pinNumber);
    }
    // pin name: past the body end, reading along the pin
    if (!lib.pinNamesHide && pin.name && pin.name !== '~') {
      const off = lib.pinNamesOffset || 0.508;
      const nx = p2.x + ux * off, ny = p2.y + uy * off;
      const eff = { h: pin.nameSize * 0.9, halign: 'left', valign: 'center', mirror: false };
      if (horiz) {
        eff.halign = ux > 0 ? 'left' : 'right';
        this.drawText(ctx, pin.name, nx, ny, 0, eff, SCH_COLORS.pinName);
      } else {
        eff.halign = uy < 0 ? 'left' : 'right';
        this.drawText(ctx, pin.name, nx, ny, 90, eff, SCH_COLORS.pinName);
      }
    }
  }

  drawLocalLabel(ctx, l) {
    this.drawText(ctx, l.text, l.x, l.y, l.rot, l.eff, SCH_COLORS.labelLocal);
  }

  drawHierLabel(ctx, l) {
    this.drawGlobalLabel(ctx, l, SCH_COLORS.labelHier);
  }

  // global label with its pentagon outline; anchor is the wire connection point.
  drawGlobalLabel(ctx, l, colorOverride) {
    const color = colorOverride || SCH_COLORS.labelGlobal;
    const h = l.eff.h || 1.27;
    if (h * this.view.scale < 3) return;
    let r = ((l.rot || 0) % 360 + 360) % 360;
    let halign = l.eff.halign;
    if (r >= 180) { r -= 180; } // justification already encodes the direction
    const e = halign === 'right' ? -1 : 1; // text extension direction in rotated frame
    ctx.save();
    ctx.translate(l.x, l.y);
    ctx.rotate(-r * DEG2RAD);
    ctx.font = `${(h * 1.4).toFixed(3)}px system-ui, sans-serif`;
    const tw = ctx.measureText(schStripMarkup(l.text)).width;
    const hh = h * 0.9;
    const pad = h * 0.45;
    // pentagon: tip at anchor
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(SCH_LINE_W, 1 / this.view.scale);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(e * hh, -hh);
    ctx.lineTo(e * (tw + 2 * pad + hh), -hh);
    ctx.lineTo(e * (tw + 2 * pad + hh), hh);
    ctx.lineTo(e * hh, hh);
    ctx.closePath();
    ctx.stroke();
    ctx.textBaseline = 'middle';
    this.drawRuns(ctx, l.text, e * (hh + pad), 0, e > 0 ? 'left' : 'right', h, color);
    ctx.restore();
  }

  // ---------- sheet frame / title block ----------

  drawFrame(ctx) {
    const W = this.paperW, H = this.paperH;
    const m = 10;
    ctx.strokeStyle = SCH_COLORS.frame;
    ctx.lineWidth = Math.max(0.15, 1 / this.view.scale);
    ctx.strokeRect(m, m, W - 2 * m, H - 2 * m);
    ctx.strokeRect(m - 2, m - 2, W - 2 * (m - 2), H - 2 * (m - 2));
    // grid reference divisions
    const fs = 2.2;
    ctx.fillStyle = SCH_COLORS.frame;
    ctx.font = `${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const nx = Math.max(2, Math.round((W - 2 * m) / 50));
    const ny = Math.max(2, Math.round((H - 2 * m) / 50));
    for (let i = 1; i < nx; i++) {
      const x = m + (W - 2 * m) * (i / nx);
      ctx.beginPath(); ctx.moveTo(x, m - 2); ctx.lineTo(x, m); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x, H - m); ctx.lineTo(x, H - m + 2); ctx.stroke();
    }
    for (let i = 0; i < nx; i++) {
      const x = m + (W - 2 * m) * ((i + 0.5) / nx);
      ctx.fillText(String(i + 1), x, m - 1);
      ctx.fillText(String(i + 1), x, H - m + 1);
    }
    for (let i = 1; i < ny; i++) {
      const y = m + (H - 2 * m) * (i / ny);
      ctx.beginPath(); ctx.moveTo(m - 2, y); ctx.lineTo(m, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(W - m, y); ctx.lineTo(W - m + 2, y); ctx.stroke();
    }
    for (let i = 0; i < ny; i++) {
      const y = m + (H - 2 * m) * ((i + 0.5) / ny);
      ctx.fillText(String.fromCharCode(65 + i), m - 1, y);
      ctx.fillText(String.fromCharCode(65 + i), W - m + 1, y);
    }
    // title block
    const s = this.sch;
    const tbW = 110, rows = [
      ['Sheet: /', 5],
      ['File: ' + (s.file || ''), 5],
      ['Title: ' + (s.title || ''), 7],
      ['Size: ' + s.paper + '   Date: ' + (s.date || '') + '   Rev: ' + (s.rev || ''), 5],
      ['KiCad E.D.A. ' + (s.generatorVersion || ''), 5],
    ];
    let tbH = 0;
    for (const r of rows) tbH += r[1];
    const x0 = W - m - tbW, y0 = H - m - tbH;
    ctx.strokeRect(x0, y0, tbW, tbH);
    ctx.textAlign = 'left';
    let y = y0;
    for (const [textRow, rh] of rows) {
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + tbW, y); ctx.stroke();
      ctx.font = `${textRow.startsWith('Title') ? 'bold ' : ''}${Math.min(rh * 0.5, 2.6)}px system-ui, sans-serif`;
      ctx.fillText(textRow, x0 + 1.5, y + rh / 2);
      y += rh;
    }
  }

  // ---------- highlighting API (cross-probe) ----------

  highlightNetName(name) {
    this.highlightName = name || null;
    this.highlightRoots = null;
    if (name && this.netlist) {
      const roots = this.netlist.rootsOfName(name);
      if (roots) this.highlightRoots = roots;
    }
    this.requestRender();
  }

  selectSymbolByRef(ref) {
    this.selectedSym = this.sch ? this.sch.symbols.find((s) => s.props.Reference === ref) || null : null;
    this.requestRender();
    return this.selectedSym;
  }

  clearSelection() {
    this.selectedSym = null;
    this.highlightRoots = null;
    this.highlightName = null;
    this.requestRender();
  }

  // ---------- hit testing ----------

  hitTest(wx, wy) {
    if (!this.sch) return null;
    const tol = 5 / this.view.scale;
    // wires first (thin targets)
    for (let i = 0; i < this.sch.wires.length; i++) {
      const p = this.sch.wires[i].pts;
      if (distToSegment(wx, wy, p[0], p[1], p[2], p[3]) < tol) {
        const root = this.netlist.rootOfWire(i);
        const names = this.netlist.namesOfRoot(root);
        return { type: 'net', root, name: names ? names.values().next().value : null };
      }
    }
    // labels
    const labelHit = (l) => {
      const h = l.eff.h || 1.27;
      const w = l.text.length * h * 0.9 + 2;
      return Math.abs(wx - l.x) < w && Math.abs(wy - l.y) < h * 1.5;
    };
    for (const arr of [this.sch.labels, this.sch.globalLabels, this.sch.hierLabels]) {
      for (const l of arr) {
        if (labelHit(l)) {
          const root = this.netlist.rootOfPoint(l.x, l.y);
          return { type: 'net', root, name: l.text };
        }
      }
    }
    // symbols (skip power symbols in favor of their net)
    for (const sym of this.sch.symbols) {
      const bb = sym._bbox;
      if (wx < bb.minX - 0.5 || wx > bb.maxX + 0.5 || wy < bb.minY - 0.5 || wy > bb.maxY + 0.5) continue;
      const lib = this.libFor(sym);
      if (lib && lib.power) {
        const name = sym.props.Value;
        const roots = this.netlist.rootsOfName(name);
        return { type: 'net', root: roots ? roots.values().next().value : -1, name };
      }
      return { type: 'symbol', sym };
    }
    return null;
  }
}
