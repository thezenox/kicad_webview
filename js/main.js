// UI wiring: toolbar, layer panel, mouse controls, part info panel,
// PCB + schematic panes (side by side / picture-in-picture), cross-probing.
'use strict';

(function () {
  const el = (id) => document.getElementById(id);
  const canvas = el('view');
  const schCanvas = el('sch-view');
  const renderer = new Renderer(canvas);
  const schRenderer = new SchRenderer(schCanvas);

  const layerList = el('layer-list');
  const partPanel = el('part-panel');
  const statusEl = el('status');
  const titleEl = el('board-title');
  const dropHint = el('drop-hint');
  const schPane = el('sch-pane');
  const splitter = el('splitter');
  const btnSch = el('btn-schematic');

  let schLoaded = false;
  let schVisible = false;
  let pipMode = false;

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
  el('file-input').addEventListener('change', (e) => loadFiles(e.target.files));
  el('btn-fit').addEventListener('click', () => { renderer.fit(); schRenderer.fit(); });
  el('btn-fills').addEventListener('click', () => {
    renderer.showFills = !renderer.showFills;
    el('btn-fills').classList.toggle('toggled', renderer.showFills);
    renderer.requestRender();
  });
  el('btn-labels').addEventListener('click', () => {
    renderer.showLabels = !renderer.showLabels;
    el('btn-labels').classList.toggle('toggled', renderer.showLabels);
    renderer.requestRender();
  });
  el('alpha-all').addEventListener('input', () => {
    const a = el('alpha-all').value / 100;
    for (const [, s] of renderer.layerState) s.alpha = a;
    renderer.requestRender();
  });
  el('btn-single').addEventListener('click', () => {
    renderer.singleMode = !renderer.singleMode;
    el('btn-single').classList.toggle('toggled', renderer.singleMode);
    renderer.requestRender();
  });
  btnSch.addEventListener('click', () => setSchVisible(!schVisible));
  el('btn-sch-close').addEventListener('click', () => setSchVisible(false));
  el('btn-pip').addEventListener('click', () => setPipMode(!pipMode));

  function setSchVisible(v) {
    schVisible = v && schLoaded;
    schPane.classList.toggle('hidden', !schVisible);
    splitter.classList.toggle('hidden', !schVisible || pipMode);
    btnSch.classList.toggle('toggled', schVisible);
    requestAnimationFrame(() => { schRenderer.fit(); renderer.fit(); });
  }

  function setPipMode(v) {
    pipMode = v;
    schPane.classList.toggle('pip', pipMode);
    splitter.classList.toggle('hidden', !schVisible || pipMode);
    el('btn-pip').textContent = pipMode ? '⇤' : '⧉';
    el('btn-pip').title = pipMode ? 'Dock side by side' : 'Undock (picture in picture)';
    if (!pipMode) { schPane.style.left = ''; schPane.style.top = ''; schPane.style.width = ''; schPane.style.height = ''; }
    requestAnimationFrame(() => { schRenderer.requestRender(); renderer.requestRender(); });
  }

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
      updateStatus(e);
    }, { passive: false });

    let drag = null;
    cv.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false };
      cv.setPointerCapture(e.pointerId);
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
      if (cv === canvas) updateStatus(e);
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

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape') clearSelection();
    else if (e.key === 'f' || e.key === 'F') { renderer.fit(); schRenderer.fit(); }
    else if (e.key === 's' || e.key === 'S') el('btn-single').click();
  });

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

  function selectNet(pcbNet, schName, from) {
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
      selectNet(hit.net, hit.net ? netLabel(hit.net) : null, 'pcb');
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

  let lastMouse = null;
  function updateStatus(e) {
    if (e) lastMouse = e;
    if (!lastMouse || !renderer.board) return;
    const rect = canvas.getBoundingClientRect();
    const w = renderer.screenToWorld(lastMouse.clientX - rect.left, lastMouse.clientY - rect.top);
    el('coords').textContent = `x ${w.x.toFixed(3)}  y ${w.y.toFixed(3)} mm`;
    el('zoom').textContent = `${renderer.view.scale.toFixed(1)} px/mm`;
  }
  renderer.onViewChange = () => updateStatus();

  function updateNetStatus() {
    const net = renderer.highlightNet || schRenderer.highlightName;
    el('netinfo').textContent = net ? `Net: ${net}  (Esc to clear)` : '';
  }

  // ---------- file loading ----------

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
      statusEl.textContent = '';
      console.log(`Board parsed in ${(performance.now() - t0).toFixed(0)} ms:`,
        board.footprints.length, 'footprints,', board.tracks.length, 'segments,',
        board.vias.length, 'vias,', board.zones.length, 'zones');
    } catch (err) {
      console.error(err);
      alert('Failed to load: ' + err.message);
    }
  }

  function loadSchText(text, name) {
    try {
      const t0 = performance.now();
      const sch = parseKicadSch(text);
      sch.file = name || '';
      schRenderer.setSchematic(sch);
      schLoaded = true;
      btnSch.classList.remove('hidden');
      setSchVisible(true);
      dropHint.classList.add('hidden');
      console.log(`Schematic parsed in ${(performance.now() - t0).toFixed(0)} ms:`,
        sch.symbols.length, 'symbols,', sch.wires.length, 'wires,', sch.libSymbols.size, 'lib symbols');
    } catch (err) {
      console.error(err);
      alert('Failed to load schematic: ' + err.message);
    }
  }

  function loadFiles(files) {
    for (const file of files) {
      const reader = new FileReader();
      if (/\.kicad_pcb$/i.test(file.name)) {
        reader.onload = () => loadText(reader.result, file.name);
      } else if (/\.kicad_sch$/i.test(file.name)) {
        reader.onload = () => loadSchText(reader.result, file.name);
      } else {
        alert(file.name + ': please load .kicad_pcb / .kicad_sch files.');
        continue;
      }
      reader.readAsText(file);
    }
  }

  // drag & drop
  window.addEventListener('dragover', (e) => { e.preventDefault(); dropHint.classList.add('over'); });
  window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) dropHint.classList.remove('over'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dropHint.classList.remove('over');
    if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
  });

  // URL parameters: ?url=<pcb> &sch=<schematic> (+ fills=0, single=<layer>, net=<name>, layers=a,b)
  const params = new URLSearchParams(location.search);
  const url = params.get('url') || params.get('board');
  const schUrl = params.get('sch');
  const fetchText = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
  if (url) {
    statusEl.textContent = 'Loading ' + url + ' …';
    fetchText(url)
      .then((text) => {
        loadText(text, url.split('/').pop());
        if (params.get('fills') === '0') { renderer.showFills = false; el('btn-fills').classList.remove('toggled'); }
        const single = params.get('single');
        if (single && renderer.layerState.has(single)) {
          renderer.activeLayer = single;
          renderer.singleMode = true;
          el('btn-single').classList.add('toggled');
          buildLayerPanel();
        }
        const net = params.get('net');
        if (net && renderer.board.netNames.has(net)) { renderer.highlightNet = net; updateNetStatus(); }
        const layers = params.get('layers');
        if (layers) {
          const want = new Set(layers.split(','));
          for (const [n, s] of renderer.layerState) s.visible = want.has(n);
          buildLayerPanel();
        }
        renderer.requestRender();
      })
      .catch((err) => {
        statusEl.textContent = '';
        alert('Could not load ' + url + ': ' + err.message + '\n(Note: the server must allow CORS.)');
      });
  }
  if (schUrl) {
    fetchText(schUrl)
      .then((text) => loadSchText(text, schUrl.split('/').pop()))
      .catch((err) => alert('Could not load ' + schUrl + ': ' + err.message));
  }

  // resize
  new ResizeObserver(() => renderer.requestRender()).observe(canvas);
  new ResizeObserver(() => schRenderer.requestRender()).observe(schCanvas);
  renderer.requestRender();

  // small embedding/debug API
  window.kicadViewer = { renderer, schRenderer, loadText, loadSchText, buildLayerPanel };
})();
