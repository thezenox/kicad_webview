// <kicad-viewer> custom element: toolbar, layer panel, mouse controls, part info panel,
// PCB + schematic panes (side by side / picture-in-picture), cross-probing, fullscreen.
import { parseKicadPcb } from './kicad_parser.js?v=20261102';
import { Renderer, layerColor, netLabel } from './render.js?v=20261102';
import { parseKicadSch } from './sch_parser.js?v=20261102';
import { SchRenderer } from './sch_render.js?v=20261102';

const STYLE_URL = new URL('../css/style.css?v=20261102', import.meta.url).href;

const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  open: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  layers: svg('<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="m2.5 12.5 9.5 5 9.5-5"/><path d="m2.5 17 9.5 5 9.5-5"/>'),
  single: svg('<path d="M12 4 2.5 9 12 14l9.5-5z" fill="currentColor"/><path d="m2.5 15 9.5 5 9.5-5" opacity=".45"/>'),
  fills: svg('<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 12 12 3.5M3.5 20 20 3.5M11 20.5l9.5-9.5"/>'),
  labels: svg('<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.2"/>'),
  schematic: svg('<path d="M2 12h4l2-5 4 10 4-10 2 5h4"/>'),
  fullscreen: svg('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
  exitFullscreen: svg('<path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/>'),
};

const TEMPLATE = `
  <style>
    :host { display: block; height: 560px; }
    :host([hidden]) { display: none; }
  </style>
  <link rel="stylesheet" href="${STYLE_URL}">
  <div id="root" class="kv-root" tabindex="-1" style="visibility: hidden">
    <header id="toolbar">
      <button id="btn-open" title="Open .kicad_pcb / .kicad_sch files">${ICONS.open}<span class="lbl">Open</span></button>
      <input type="file" id="file-input" accept=".kicad_pcb,.kicad_sch" multiple hidden>
      <button id="btn-fit" title="Fit view (F)">${ICONS.fit}<span class="lbl">Fit</span></button>
      <button id="btn-single" title="Single layer mode: dim all other layers (S)">${ICONS.single}<span class="lbl">Single layer</span></button>
      <button id="btn-fills" class="toggled" title="Show/hide copper fills (zones)">${ICONS.fills}<span class="lbl">Copper fills</span></button>
      <button id="btn-labels" class="toggled" title="Show/hide pad and net names">${ICONS.labels}<span class="lbl">Pad/net names</span></button>
      <button id="btn-schematic" class="hidden" title="Show/hide schematic">${ICONS.schematic}<span class="lbl">Schematic</span></button>
      <button id="btn-layers" class="toggled" title="Show/hide the layer panel">${ICONS.layers}<span class="lbl">Layers</span></button>
      <span id="board-title"></span>
      <button id="btn-fullscreen" title="Fullscreen">${ICONS.fullscreen}<span class="lbl">Fullscreen</span></button>
    </header>

    <main id="content">
      <div id="pcb-pane">
        <canvas id="view" role="img" aria-label="Board view"></canvas>

        <aside id="sidebar" class="hidden">
          <div class="sidebar-title">Layers</div>
          <div id="layer-list"></div>
          <div class="opacity-row" title="Opacity of all layers">
            <span>Opacity</span>
            <input type="range" id="alpha-all" min="50" max="100" value="87" aria-label="Opacity of all layers">
          </div>
          <div class="sidebar-hint">
            Click: active layer (has click priority)<br>
            Left click: net/part (cross-probes)<br>
            Drag (any button): pan<br>
            Mouse wheel: zoom
          </div>
        </aside>
      </div>

      <div id="splitter" class="hidden" title="Drag to resize"></div>

      <div id="sch-pane" class="hidden">
        <div id="sch-header">
          <span>Schematic</span>
          <span class="spacer"></span>
          <button id="btn-pip" title="Undock (picture in picture)">⧉</button>
          <button id="btn-sch-close" title="Hide schematic">×</button>
        </div>
        <canvas id="sch-view" role="img" aria-label="Schematic view"></canvas>
      </div>

      <div id="part-panel"></div>

      <div id="drop-hint">
        <div class="dh-inner">
          <h2>KiCad Web Viewer</h2>
          <p>Drop <b>.kicad_pcb</b> and/or <b>.kicad_sch</b> files here<br>or load them via Open</p>
          <p class="small">Fixed files: <code>?url=board.kicad_pcb&amp;sch=board.kicad_sch</code></p>
        </div>
      </div>

      <div id="message" class="hidden"></div>
    </main>

    <footer id="statusbar">
      <span id="coords"></span>
      <span id="zoom"></span>
      <span id="netinfo"></span>
    </footer>
  </div>
`;

const fileName = (url) => decodeURIComponent(url.split(/[?#]/)[0].split('/').pop());

// Attributes win; the standalone page falls back to its URL parameters.
function readSource(host) {
  const query = host.hasAttribute('standalone') ? new URLSearchParams(location.search) : null;
  const get = (...names) => {
    for (const n of names) {
      const v = host.getAttribute(n) ?? (query && query.get(n));
      if (v) return v;
    }
    return null;
  };
  return {
    board: get('board', 'url'),
    sch: get('sch'),
    fills: get('fills'),
    single: get('single'),
    net: get('net'),
    layers: get('layers'),
    theme: get('theme'),
  };
}

function createViewer(host, shadow) {
  const el = (id) => shadow.getElementById(id);
  const root = el('root');
  const canvas = el('view');
  const schCanvas = el('sch-view');
  const renderer = new Renderer(canvas);
  const schRenderer = new SchRenderer(schCanvas);

  const layerList = el('layer-list');
  const partPanel = el('part-panel');
  const titleEl = el('board-title');
  const dropHint = el('drop-hint');
  const messageEl = el('message');
  const pcbPane = el('pcb-pane');
  const sidebar = el('sidebar');
  const schPane = el('sch-pane');
  const splitter = el('splitter');
  const btnSch = el('btn-schematic');
  const btnFullscreen = el('btn-fullscreen');
  const boardControls = [el('btn-layers'), el('btn-single'), el('btn-fills'), el('btn-labels')];
  const titleRange = document.createRange();

  const standalone = host.hasAttribute('standalone');
  const source = readSource(host);
  const fixedFiles = !!(source.board || source.sch);

  let schLoaded = false;
  let schVisible = false;
  let pipMode = false;
  let fullscreen = false;
  let pageOverflow = '';
  let boardPending = false;
  let loadsPending = 0;
  let layersOpen = true;
  let layersDefaulted = false;
  let started = false;
  const errors = [];

  shadow.querySelector('link').addEventListener('load', () => { root.style.visibility = ''; });
  shadow.querySelector('link').addEventListener('error', () => { root.style.visibility = ''; });
  shadow.querySelectorAll('button[title]').forEach((b) => b.setAttribute('aria-label', b.title));

  el('btn-open').classList.toggle('hidden', fixedFiles);
  btnFullscreen.classList.toggle('hidden', standalone);
  dropHint.classList.toggle('hidden', fixedFiles);

  const setToggled = (btn, on) => {
    btn.classList.toggle('toggled', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  for (const b of [...boardControls, btnSch]) setToggled(b, b.classList.contains('toggled'));

  // ---------- theme ----------

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function applyTheme() {
    const isTheme = (t) => t === 'light' || t === 'dark';
    const pageTheme = document.documentElement.getAttribute('data-theme');
    root.dataset.theme = isTheme(source.theme) ? source.theme
      : isTheme(pageTheme) ? pageTheme
        : darkQuery.matches ? 'dark' : 'light';
  }
  const themeObserver = new MutationObserver(applyTheme);

  // ---------- layout ----------

  function updateLayout() {
    const hasBoard = !!renderer.board || boardPending;
    const schOnly = !hasBoard && schLoaded;
    root.classList.toggle('sch-only', schOnly);
    pcbPane.classList.toggle('hidden', schOnly);
    for (const b of boardControls) b.classList.toggle('hidden', !hasBoard);
    btnSch.classList.toggle('hidden', !hasBoard || !schLoaded);
    el('btn-fit').classList.toggle('hidden', !hasBoard && !schLoaded);
    sidebar.classList.toggle('hidden', !renderer.board || !layersOpen);
    schPane.classList.toggle('hidden', !schVisible);
    splitter.classList.toggle('hidden', !schVisible || pipMode || !hasBoard);
    setToggled(btnSch, schVisible);
    setToggled(el('btn-layers'), layersOpen);
    messageEl.classList.toggle('hidden', !loadsPending && !errors.length);
    messageEl.classList.toggle('error', errors.length > 0);
    messageEl.textContent = errors.length ? errors.join('\n') : loadsPending ? 'Loading …' : '';
    positionLayersButton();
  }

  // The button sits above the layer panel as far as the free toolbar space allows;
  // the board title keeps its room.
  function positionLayersButton() {
    const btn = el('btn-layers');
    btn.style.marginLeft = '0';
    if (btn.classList.contains('hidden') || pcbPane.classList.contains('hidden')) return;
    const toolbar = el('toolbar');
    const toolbarStyle = getComputedStyle(toolbar);
    const gap = parseFloat(toolbarStyle.columnGap) || 0;
    const btnRight = btn.getBoundingClientRect().right;
    const panelRight = pcbPane.getBoundingClientRect().right - parseFloat(getComputedStyle(sidebar).right);
    let free;
    if (getComputedStyle(titleEl).display !== 'none') {
      titleRange.selectNodeContents(titleEl);
      free = titleEl.clientWidth - titleRange.getBoundingClientRect().width - gap;
    } else {
      const limit = btnFullscreen.classList.contains('hidden')
        ? toolbar.getBoundingClientRect().right - parseFloat(toolbarStyle.paddingRight)
        : btnFullscreen.getBoundingClientRect().left - gap;
      free = limit - btnRight;
    }
    btn.style.marginLeft = Math.max(0, Math.min(panelRight - btnRight, free)) + 'px';
  }

  function setSchVisible(v) {
    schVisible = v && schLoaded;
    updateLayout();
  }

  function setPipMode(v) {
    pipMode = v;
    schPane.classList.toggle('pip', pipMode);
    el('btn-pip').textContent = pipMode ? '⇤' : '⧉';
    el('btn-pip').title = pipMode ? 'Dock side by side' : 'Undock (picture in picture)';
    if (!pipMode) { schPane.style.left = ''; schPane.style.top = ''; schPane.style.right = ''; schPane.style.bottom = ''; schPane.style.width = ''; schPane.style.height = ''; }
    updateLayout();
  }

  // The top layer escapes ancestors with transform/filter/overflow, which would
  // otherwise trap position: fixed inside the host page's card.
  function setFullscreen(on) {
    if (on === fullscreen) return;
    fullscreen = on;
    if (on && root.showPopover) {
      root.setAttribute('popover', 'manual');
      root.showPopover();
    } else if (!on && root.hasAttribute('popover')) {
      root.hidePopover();
      root.removeAttribute('popover');
    }
    root.classList.toggle('fullscreen', on);
    // Hides the page's scrollbars, which would otherwise paint over the viewer.
    if (on) {
      pageOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = 'hidden';
    } else {
      document.documentElement.style.overflow = pageOverflow;
    }
    btnFullscreen.innerHTML = (on ? ICONS.exitFullscreen : ICONS.fullscreen) + `<span class="lbl">${on ? 'Exit fullscreen' : 'Fullscreen'}</span>`;
    btnFullscreen.title = on ? 'Exit fullscreen (Esc)' : 'Fullscreen';
    btnFullscreen.setAttribute('aria-label', btnFullscreen.title);
    root.focus({ preventScroll: true });
  }

  // ---------- layer panel ----------

  function buildLayerPanel() {
    // apply the global opacity slider to freshly loaded boards
    const globalAlpha = el('alpha-all').value / 100;
    for (const [, s] of renderer.layerState) s.alpha = globalAlpha;
    layerList.innerHTML = '';
    for (const name of renderer.contentLayers) {
      const st = renderer.layerState.get(name);
      const row = document.createElement('div');
      row.className = 'layer-row' + (name === renderer.activeLayer ? ' active' : '');
      row.dataset.layer = name;

      const eye = document.createElement('button');
      eye.className = 'eye' + (st.visible ? ' on' : '');
      eye.title = 'Toggle layer visibility';
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        st.visible = !st.visible;
        eye.classList.toggle('on', st.visible);
        renderer.requestRender();
      });

      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = layerColor(name);

      const label = document.createElement('span');
      label.className = 'lname';
      label.textContent = name;

      row.addEventListener('click', () => {
        renderer.activeLayer = name;
        layerList.querySelectorAll('.layer-row').forEach((r) => r.classList.toggle('active', r.dataset.layer === name));
        if (renderer.singleMode) renderer.requestRender();
      });

      row.append(eye, swatch, label);
      layerList.appendChild(row);
    }
  }

  // ---------- toolbar ----------

  el('btn-open').addEventListener('click', () => el('file-input').click());
  el('file-input').addEventListener('change', (e) => {
    loadFiles(e.target.files);
    e.target.value = '';
  });
  el('btn-fit').addEventListener('click', () => { renderer.fit(); schRenderer.fit(); });
  el('btn-layers').addEventListener('click', () => {
    layersOpen = !layersOpen;
    updateLayout();
  });
  el('btn-fills').addEventListener('click', () => {
    renderer.showFills = !renderer.showFills;
    setToggled(el('btn-fills'), renderer.showFills);
    renderer.requestRender();
  });
  el('btn-labels').addEventListener('click', () => {
    renderer.showLabels = !renderer.showLabels;
    setToggled(el('btn-labels'), renderer.showLabels);
    renderer.requestRender();
  });
  el('alpha-all').addEventListener('input', () => {
    const a = el('alpha-all').value / 100;
    for (const [, s] of renderer.layerState) s.alpha = a;
    renderer.requestRender();
  });
  el('btn-single').addEventListener('click', () => {
    renderer.singleMode = !renderer.singleMode;
    setToggled(el('btn-single'), renderer.singleMode);
    renderer.requestRender();
  });
  btnSch.addEventListener('click', () => setSchVisible(!schVisible));
  el('btn-sch-close').addEventListener('click', () => setSchVisible(false));
  el('btn-pip').addEventListener('click', () => setPipMode(!pipMode));
  btnFullscreen.addEventListener('click', () => setFullscreen(!fullscreen));

  // splitter drag (side-by-side ratio)
  (function () {
    let dragging = false;
    splitter.addEventListener('pointerdown', (e) => {
      dragging = true;
      splitter.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    splitter.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const content = el('content').getBoundingClientRect();
      const ratio = Math.min(0.85, Math.max(0.15, 1 - (e.clientX - content.left) / content.width));
      schPane.style.flexBasis = (ratio * 100).toFixed(1) + '%';
    });
    splitter.addEventListener('pointerup', () => { dragging = false; });
  })();

  // PiP window dragging via its header
  (function () {
    const header = el('sch-header');
    let drag = null;
    header.addEventListener('pointerdown', (e) => {
      if (!pipMode || e.target.tagName === 'BUTTON') return;
      const r = schPane.getBoundingClientRect();
      const c = el('content').getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, c };
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const x = Math.max(0, Math.min(drag.c.width - 60, e.clientX - drag.c.left - drag.dx));
      const y = Math.max(0, Math.min(drag.c.height - 30, e.clientY - drag.c.top - drag.dy));
      schPane.style.left = x + 'px';
      schPane.style.top = y + 'px';
      schPane.style.right = 'auto';
      schPane.style.bottom = 'auto';
    });
    header.addEventListener('pointerup', () => { drag = null; });
  })();

  // ---------- shared view controls (zoom with wheel, pan with any drag, click selects) ----------

  function bindViewControls(cv, r, onClick) {
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const mult = e.deltaMode === 1 ? 16 : 1;
      const factor = Math.pow(1.0022, -e.deltaY * mult);
      const rect = cv.getBoundingClientRect();
      r.zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
      trackPointer(cv, r, e);
    }, { passive: false });

    let drag = null;
    cv.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false };
      cv.setPointerCapture(e.pointerId);
      root.focus({ preventScroll: true });
      if (e.button !== 0) { cv.style.cursor = 'grabbing'; e.preventDefault(); }
    });
    cv.addEventListener('pointermove', (e) => {
      if (drag) {
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
          drag.moved = true;
          cv.style.cursor = 'grabbing';
        }
        if (drag.moved) {
          r.pan(e.clientX - drag.x, e.clientY - drag.y);
          drag.x = e.clientX; drag.y = e.clientY;
        }
      }
      trackPointer(cv, r, e);
    });
    cv.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const wasClick = drag.button === 0 && !drag.moved;
      drag = null;
      cv.style.cursor = '';
      if (wasClick) {
        const rect = cv.getBoundingClientRect();
        const w = r.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        onClick(w);
      }
    });
    cv.addEventListener('pointercancel', () => { drag = null; cv.style.cursor = ''; });
  }

  bindViewControls(canvas, renderer, onPcbClick);
  bindViewControls(schCanvas, schRenderer, onSchClick);

  // Several viewers can share a page, so keys only act on the focused one.
  function onKeyDown(e) {
    if (!standalone && !fullscreen && !shadow.activeElement) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.composedPath()[0].tagName === 'INPUT') return;
    if (e.key === 'Escape') {
      if (renderer.highlightNet || renderer.selectedFp || schRenderer.highlightName || schRenderer.selectedSym) clearSelection();
      else setFullscreen(false);
    } else if (e.key === 'f' || e.key === 'F') { renderer.fit(); schRenderer.fit(); }
    else if ((e.key === 's' || e.key === 'S') && renderer.board) el('btn-single').click();
  }

  // ---------- cross-probing ----------

  // schematic net name -> PCB net name ("TX1" -> "/TX1" or exact)
  function pcbNetForSchName(name) {
    if (!renderer.board || !name) return null;
    if (renderer.board.netNames.has(name)) return name;
    for (const n of renderer.board.netNames) {
      if (n.endsWith('/' + name)) return n;
    }
    return null;
  }

  function clearSelection() {
    renderer.highlightNet = null;
    renderer.selectedFp = null;
    schRenderer.clearSelection();
    hidePartPanel();
    renderer.requestRender();
    updateNetStatus();
  }

  function selectNet(pcbNet, schName) {
    renderer.highlightNet = pcbNet || null;
    renderer.selectedFp = null;
    schRenderer.selectedSym = null;
    schRenderer.highlightNetName(schName || (pcbNet ? netLabel(pcbNet) : null));
    hidePartPanel();
    renderer.requestRender();
    updateNetStatus();
  }

  function selectPart(fp, sym, pad, from) {
    renderer.selectedFp = fp || null;
    schRenderer.selectedSym = sym || null;
    if (pad && pad.net) {
      renderer.highlightNet = pad.net;
      schRenderer.highlightNetName(netLabel(pad.net));
    } else {
      renderer.highlightNet = null;
      schRenderer.highlightNetName(null);
    }
    if (fp) showPartPanel(fp, pad || null);
    else if (sym) showPartPanel({ props: sym.props, lib: sym.props.Footprint || '' }, null);
    // pan the other pane to the selection
    if (from === 'pcb' && sym && schVisible) {
      const bb = sym._bbox;
      schRenderer.centerOn((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2);
    } else if (from === 'sch' && fp) {
      renderer.centerOn(fp.x, fp.y);
    }
    renderer.requestRender();
    schRenderer.requestRender();
    updateNetStatus();
  }

  function onPcbClick(w) {
    if (!renderer.board) return;
    const hit = renderer.hitTest(w.x, w.y);
    if (!hit) { clearSelection(); return; }
    if (hit.type === 'pad' || hit.type === 'footprint') {
      const ref = hit.fp.props.Reference;
      const sym = schLoaded && ref ? schRenderer.sch.symbols.find((s) => s.props.Reference === ref) || null : null;
      selectPart(hit.fp, sym, hit.type === 'pad' ? hit.pad : null, 'pcb');
    } else {
      selectNet(hit.net, hit.net ? netLabel(hit.net) : null);
    }
  }

  function onSchClick(w) {
    if (!schRenderer.sch) return;
    const hit = schRenderer.hitTest(w.x, w.y);
    if (!hit) { clearSelection(); return; }
    if (hit.type === 'symbol') {
      const ref = hit.sym.props.Reference;
      const fp = renderer.board && ref ? renderer.board.footprints.find((f) => f.props.Reference === ref) || null : null;
      selectPart(fp, hit.sym, null, 'sch');
    } else { // net
      schRenderer.selectedSym = null;
      schRenderer.highlightRoots = hit.root >= 0 ? new Set([hit.root]) : null;
      // include all islands with the same name
      if (hit.name) {
        const roots = schRenderer.netlist.rootsOfName(hit.name);
        if (roots) schRenderer.highlightRoots = roots;
      }
      schRenderer.highlightName = hit.name || null;
      schRenderer.requestRender();
      renderer.selectedFp = null;
      renderer.highlightNet = pcbNetForSchName(hit.name);
      hidePartPanel();
      renderer.requestRender();
      updateNetStatus();
    }
  }

  // ---------- part info panel ----------

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function showPartPanel(fp, pad) {
    const p = fp.props;
    const rows = [];
    const add = (k, v, html) => { if (v) rows.push(`<tr><td>${k}</td><td>${html || esc(v)}</td></tr>`); };
    add('Reference', p.Reference);
    add('Value', p.Value);
    add('Footprint', fp.lib);
    if (pad) {
      add('Pad', pad.number, esc(pad.number) + (pad.pinfunction ? ` <span class="muted">(${esc(pad.pinfunction)})</span>` : ''));
      add('Net', pad.net || '–');
    }
    if (p.LCSC) {
      add('LCSC', p.LCSC, `<a href="https://www.lcsc.com/search?q=${encodeURIComponent(p.LCSC)}" target="_blank" rel="noopener">${esc(p.LCSC)}</a>`);
    }
    if (p.Datasheet && /^https?:/.test(p.Datasheet)) {
      add('Datasheet', p.Datasheet, `<a href="${esc(p.Datasheet)}" target="_blank" rel="noopener">open ↗</a>`);
    }
    const desc = p.Description; // part description only, not the footprint generator text
    partPanel.innerHTML =
      `<div class="pp-head"><b>${esc(p.Reference || '?')}</b> <span class="muted">${esc(p.Value || '')}</span>` +
      `<button id="pp-close" title="Close">×</button></div>` +
      `<table>${rows.join('')}</table>` +
      (desc ? `<div class="pp-desc">${esc(desc)}</div>` : '');
    partPanel.classList.add('show');
    el('pp-close').addEventListener('click', hidePartPanel);
  }

  function hidePartPanel() {
    partPanel.classList.remove('show');
  }

  // ---------- status bar ----------

  let pointer = null;

  function trackPointer(cv, r, e) {
    pointer = { cv, r, x: e.clientX, y: e.clientY };
    showPointerStatus();
  }

  function showPointerStatus() {
    if (!pointer || !(pointer.r.board || pointer.r.sch)) return;
    const rect = pointer.cv.getBoundingClientRect();
    const w = pointer.r.screenToWorld(pointer.x - rect.left, pointer.y - rect.top);
    el('coords').textContent = `x ${w.x.toFixed(3)}  y ${w.y.toFixed(3)} mm`;
    el('zoom').textContent = `${pointer.r.view.scale.toFixed(1)} px/mm`;
  }
  renderer.onViewChange = showPointerStatus;
  schRenderer.onViewChange = showPointerStatus;

  function updateNetStatus() {
    const net = renderer.highlightNet || schRenderer.highlightName;
    el('netinfo').textContent = net ? `Net: ${net}  (Esc to clear)` : '';
  }

  // ---------- file loading ----------

  function reportError(message) {
    errors.push(message);
    updateLayout();
  }

  function loadText(text, name) {
    try {
      const t0 = performance.now();
      const board = parseKicadPcb(text);
      renderer.setBoard(board);
      buildLayerPanel();
      hidePartPanel();
      updateNetStatus();
      dropHint.classList.add('hidden');
      titleEl.textContent = board.title || name || '';
      if (!layersDefaulted) {
        layersDefaulted = true;
        layersOpen = root.clientWidth >= 640; // the panel would hide a small board view
      }
      console.log(`Board parsed in ${(performance.now() - t0).toFixed(0)} ms:`,
        board.footprints.length, 'footprints,', board.offBoardFootprints.length, 'off board,',
        board.tracks.length, 'segments,', board.vias.length, 'vias,', board.zones.length, 'zones');
    } catch (err) {
      console.error(err);
      reportError(`Failed to load ${name || 'board'}: ${err.message}`);
    }
    boardPending = false;
    updateLayout();
  }

  function loadSchText(text, name) {
    try {
      const t0 = performance.now();
      const sch = parseKicadSch(text);
      sch.file = name || '';
      schRenderer.setSchematic(sch);
      schLoaded = true;
      schVisible = true;
      dropHint.classList.add('hidden');
      if (!renderer.board && !boardPending) titleEl.textContent = sch.title || name || '';
      console.log(`Schematic parsed in ${(performance.now() - t0).toFixed(0)} ms:`,
        sch.symbols.length, 'symbols,', sch.wires.length, 'wires,', sch.libSymbols.size, 'lib symbols');
    } catch (err) {
      console.error(err);
      reportError(`Failed to load ${name || 'schematic'}: ${err.message}`);
    }
    updateLayout();
  }

  function loadFiles(files) {
    errors.length = 0;
    for (const file of files) {
      const reader = new FileReader();
      if (/\.kicad_pcb$/i.test(file.name)) {
        boardPending = true;
        reader.onload = () => loadText(reader.result, file.name);
      } else if (/\.kicad_sch$/i.test(file.name)) {
        reader.onload = () => loadSchText(reader.result, file.name);
      } else {
        errors.push(file.name + ': please load .kicad_pcb / .kicad_sch files.');
        continue;
      }
      reader.readAsText(file);
    }
    updateLayout();
  }

  function fetchInto(url, load, onFailure) {
    loadsPending++;
    updateLayout();
    fetch(url)
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then((text) => { loadsPending--; load(text, fileName(url)); })
      .catch((err) => {
        loadsPending--;
        onFailure();
        // fetch rejects with a TypeError on network and CORS failures
        const hint = err instanceof TypeError ? ' (the server must allow CORS)' : '';
        reportError(`Could not load ${fileName(url)}: ${err.message}${hint}`);
      });
  }

  function applyBoardOptions() {
    if (!renderer.board) return;
    if (source.fills === '0') {
      renderer.showFills = false;
      setToggled(el('btn-fills'), false);
    }
    if (source.single && renderer.layerState.has(source.single)) {
      renderer.activeLayer = source.single;
      renderer.singleMode = true;
      setToggled(el('btn-single'), true);
      buildLayerPanel();
    }
    if (source.layers) {
      const want = new Set(source.layers.split(','));
      for (const [n, s] of renderer.layerState) s.visible = want.has(n);
      buildLayerPanel();
    }
    const net = pcbNetForSchName(source.net);
    if (net) {
      renderer.highlightNet = net;
      updateNetStatus();
    }
    renderer.requestRender();
  }

  // Fetching and parsing is heavy, so it waits until the viewer is first visible
  // (a closed <details> around it counts as not visible).
  function start() {
    if (started) return;
    started = true;
    if (source.board) {
      boardPending = true;
      fetchInto(source.board, (text, name) => {
        loadText(text, name);
        applyBoardOptions();
      }, () => { boardPending = false; });
    }
    if (source.sch) {
      fetchInto(source.sch, (text, name) => {
        loadSchText(text, name);
        if (source.net) schRenderer.highlightNetName(netLabel(source.net));
      }, () => {});
    }
  }

  // ---------- page-level listeners ----------

  let abort = null;
  let visibility = null;

  function connect() {
    abort = new AbortController();
    const { signal } = abort;
    document.addEventListener('keydown', onKeyDown, { signal });
    darkQuery.addEventListener('change', applyTheme, { signal });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    applyTheme();

    if (!fixedFiles) {
      const dropTarget = standalone ? window : host;
      dropTarget.addEventListener('dragover', (e) => { e.preventDefault(); dropHint.classList.add('over'); }, { signal });
      dropTarget.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) dropHint.classList.remove('over'); }, { signal });
      dropTarget.addEventListener('drop', (e) => {
        e.preventDefault();
        dropHint.classList.remove('over');
        if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
      }, { signal });
    }

    if (!started) {
      visibility = new IntersectionObserver((entries) => {
        if (!entries.some((en) => en.isIntersecting)) return;
        visibility.disconnect();
        start();
      }, { rootMargin: '200px' });
      visibility.observe(host);
    }
  }

  function disconnect() {
    setFullscreen(false);
    abort.abort();
    themeObserver.disconnect();
    if (visibility) visibility.disconnect();
  }

  new ResizeObserver(() => renderer.handleResize()).observe(canvas);
  new ResizeObserver(() => schRenderer.handleResize()).observe(schCanvas);
  const layersButtonObserver = new ResizeObserver(positionLayersButton);
  layersButtonObserver.observe(pcbPane);
  layersButtonObserver.observe(el('toolbar'));
  updateLayout();

  return { renderer, schRenderer, loadText, loadSchText, loadFiles, setFullscreen, connect, disconnect };
}

class KicadViewerElement extends HTMLElement {
  connectedCallback() {
    if (!this._viewer) {
      const shadow = this.attachShadow({ mode: 'open' });
      shadow.innerHTML = TEMPLATE;
      this._viewer = createViewer(this, shadow);
    }
    this._viewer.connect();
  }

  disconnectedCallback() {
    this._viewer.disconnect();
  }

  get renderer() { return this._viewer && this._viewer.renderer; }
  get schRenderer() { return this._viewer && this._viewer.schRenderer; }

  loadBoardText(text, name) { this._viewer.loadText(text, name); }
  loadSchematicText(text, name) { this._viewer.loadSchText(text, name); }
  setFullscreen(on) { this._viewer.setFullscreen(on); }
}

if (!customElements.get('kicad-viewer')) customElements.define('kicad-viewer', KicadViewerElement);
