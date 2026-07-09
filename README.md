# KiCad Web Viewer

A lightweight online viewer for KiCad boards (`.kicad_pcb`) — pure JavaScript,
no backend, no build step. Inspired by [KiCanvas](https://github.com/theacodes/kicanvas),
but with better controls.

## Features

- **Mouse wheel zooms** to the cursor
- **Pan by dragging** with any mouse button (left, middle or right)
- **Per-layer alpha**: opacity slider for every layer (layers are rendered
  individually and composited — alpha behaves like in KiCad, not per graphic element)
- **Show/hide layers** (eye button), double-click a layer row = solo
- **Copper fills (zones) can be hidden** (toolbar checkbox)
- **Single layer mode** (key `S`): dims all layers except the active one
- **Net highlight on left click** on a track, via, pad or zone (`Esc` clears)
- **Part properties on click**: reference, value, footprint, pad/pin,
  net, **LCSC number (linked)**, datasheet link, description
- Pad numbers and net names on pads/tracks at sufficient zoom
- Drag & drop or file dialog for loading
- Drill holes are truly transparent (destination-out), THT pads and vias
  in KiCad colors

## Usage

Host statically (any web server) or locally:

```
python -m http.server 8642
# -> http://localhost:8642/
```

### Embedding fixed files via link

| Parameter | Effect |
|---|---|
| `?url=path/board.kicad_pcb` | Load a board automatically (server must allow CORS for foreign domains) |
| `&fills=0` | Hide copper fills |
| `&single=B.Cu` | Start in single layer mode with this layer |
| `&net=GND` | Highlight a net from the start |
| `&layers=F.Cu,Edge.Cuts` | Show only these layers |

Example:

```
viewer.example.com/?url=https://raw.githubusercontent.com/user/repo/main/board.kicad_pcb&fills=0&single=F.Cu
```

Embedding via iframe:

```html
<iframe src="https://viewer.example.com/?url=boards/rev2.kicad_pcb" width="900" height="600"></iframe>
```

## Keyboard

| Key | Function |
|---|---|
| `F` | Fit view |
| `S` | Toggle single layer mode |
| `Esc` | Clear selection / net highlight |

## Structure

| File | Content |
|---|---|
| `js/sexpr.js` | S-expression tokenizer/parser |
| `js/kicad_parser.js` | `.kicad_pcb` → board model (footprints, pads, tracks, vias, zones, text) |
| `js/render.js` | Canvas 2D renderer: one offscreen canvas per layer, Path2D caches, hit testing |
| `js/main.js` | UI: toolbar, layer panel, mouse controls, part panel, file/URL loading |

Supports KiCad 6–10 (nets by number or name). Schematics (`.kicad_sch`)
are not supported (yet).

Small debug/embedding API: `window.kicadViewer = { renderer, loadText, buildLayerPanel }`.
