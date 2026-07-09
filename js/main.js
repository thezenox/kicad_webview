// UI wiring: toolbar, layer panel, mouse controls, part info panel, file loading.
'use strict';

(function () {
  const canvas = document.getElementById('view');
  const renderer = new Renderer(canvas);

  const el = (id) => document.getElementById(id);
  const layerList = el('layer-list');
  const partPanel = el('part-panel');
  const statusEl = el('status');
  const titleEl = el('board-title');
  const dropHint = el('drop-hint');

  // ---------- layer panel ----------

  function buildLayerPanel() {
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

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = 0; slider.max = 100; slider.value = Math.round(st.alpha * 100);
      slider.className = 'alpha';
      slider.title = 'Opacity (alpha)';
      slider.addEventListener('input', () => {
        st.alpha = slider.value / 100;
        renderer.requestRender();
      });
      slider.addEventListener('pointerdown', (e) => e.stopPropagation());

      row.addEventListener('click', () => {
        renderer.activeLayer = name;
        layerList.querySelectorAll('.layer-row').forEach((r) => r.classList.toggle('active', r.dataset.layer === name));
        if (renderer.singleMode) renderer.requestRender();
      });
      row.addEventListener('dblclick', () => {
        // double click: solo this layer visibility
        for (const [n, s] of renderer.layerState) s.visible = n === name || n === 'Edge.Cuts';
        buildLayerPanel();
        renderer.requestRender();
      });

      row.append(eye, swatch, label, slider);
      layerList.appendChild(row);
    }
  }

  // ---------- toolbar ----------

  el('btn-open').addEventListener('click', () => el('file-input').click());
  el('file-input').addEventListener('change', (e) => {
    if (e.target.files.length) loadFile(e.target.files[0]);
  });
  el('btn-fit').addEventListener('click', () => renderer.fit());
  el('chk-fills').addEventListener('change', (e) => {
    renderer.showFills = e.target.checked;
    renderer.requestRender();
  });
  el('chk-labels').addEventListener('change', (e) => {
    renderer.showLabels = e.target.checked;
    renderer.requestRender();
  });
  el('btn-single').addEventListener('click', () => {
    renderer.singleMode = !renderer.singleMode;
    el('btn-single').classList.toggle('toggled', renderer.singleMode);
    renderer.requestRender();
  });

  // ---------- mouse controls ----------

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const mult = e.deltaMode === 1 ? 16 : 1; // line mode
    const factor = Math.pow(1.0022, -e.deltaY * mult);
    renderer.zoomAt(e.offsetX, e.offsetY, factor);
    updateStatus(e);
  }, { passive: false });

  // drag with any button pans; a left click without movement selects
  let drag = null;

  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false };
    canvas.setPointerCapture(e.pointerId);
    if (e.button !== 0) {
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
        drag.moved = true;
        canvas.style.cursor = 'grabbing';
      }
      if (drag.moved) {
        renderer.pan(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX; drag.y = e.clientY;
      }
    }
    updateStatus(e);
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const wasClick = drag.button === 0 && !drag.moved;
    drag = null;
    canvas.style.cursor = '';
    if (wasClick) handleClick(e);
  });

  canvas.addEventListener('pointercancel', () => {
    drag = null;
    canvas.style.cursor = '';
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape') {
      renderer.highlightNet = null;
      renderer.selectedFp = null;
      hidePartPanel();
      renderer.requestRender();
      updateNetStatus();
    } else if (e.key === 'f' || e.key === 'F') {
      renderer.fit();
    } else if (e.key === 's' || e.key === 'S') {
      el('btn-single').click();
    }
  });

  // ---------- selection ----------

  function handleClick(e) {
    if (!renderer.board) return;
    const rect = canvas.getBoundingClientRect();
    const w = renderer.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const hit = renderer.hitTest(w.x, w.y);

    if (!hit) {
      renderer.highlightNet = null;
      renderer.selectedFp = null;
      hidePartPanel();
      renderer.requestRender();
      updateNetStatus();
      return;
    }
    if (hit.type === 'pad') {
      renderer.selectedFp = hit.fp;
      renderer.highlightNet = hit.net || null;
      showPartPanel(hit.fp, hit.pad);
    } else if (hit.type === 'footprint') {
      renderer.selectedFp = hit.fp;
      renderer.highlightNet = null;
      showPartPanel(hit.fp, null);
    } else { // track / via / zone
      renderer.selectedFp = null;
      renderer.highlightNet = hit.net || null;
      hidePartPanel();
    }
    renderer.requestRender();
    updateNetStatus();
  }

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
    el('netinfo').textContent = renderer.highlightNet
      ? `Net: ${renderer.highlightNet}  (Esc to clear)` : '';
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

  function loadFile(file) {
    if (!/\.kicad_pcb$/i.test(file.name)) {
      alert('Please load a .kicad_pcb file (schematics are not supported yet).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadText(reader.result, file.name);
    reader.readAsText(file);
  }

  // drag & drop
  window.addEventListener('dragover', (e) => { e.preventDefault(); dropHint.classList.add('over'); });
  window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) dropHint.classList.remove('over'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dropHint.classList.remove('over');
    if (e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
  });

  // URL parameter: ?url=... (+ optional &fills=0, &single=F.Cu, &net=GND)
  const params = new URLSearchParams(location.search);
  const url = params.get('url') || params.get('board');
  if (url) {
    statusEl.textContent = 'Loading ' + url + ' …';
    fetch(url)
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then((text) => {
        loadText(text, url.split('/').pop());
        if (params.get('fills') === '0') { renderer.showFills = false; el('chk-fills').checked = false; }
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

  // resize
  new ResizeObserver(() => renderer.requestRender()).observe(canvas);
  renderer.requestRender();

  // small embedding/debug API
  window.kicadViewer = { renderer, loadText, buildLayerPanel };
})();
