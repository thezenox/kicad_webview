# KiCad Web Viewer

A lightweight online viewer for KiCad boards (`.kicad_pcb`) and schematics
(`.kicad_sch`) — pure JavaScript, no backend, no build step. Inspired by
[KiCanvas](https://github.com/theacodes/kicanvas), but with better controls.

## Features

- **Mouse wheel zooms** to the cursor
- **Pan by dragging** with any mouse button (left, middle or right)
- **Per-layer alpha compositing**: layers are rendered individually and
  composited with a KiCad-like transparency, so lower layers shine through
- **Show/hide layers** (eye button); the selected layer gets click priority
- **Copper fills (zones) can be hidden** (toolbar checkbox)
- **Single layer mode** (key `S`): dims all layers except the active one
- **Net highlight on left click** on a track, via, pad or zone (`Esc` clears)
- **Part properties on click**: reference, value, footprint, pad/pin,
  net, **LCSC number (linked)**, datasheet link, description
- Pad numbers and net names on pads/tracks at sufficient zoom
- Drag & drop or file dialog for loading
- Drill holes are truly transparent (destination-out), THT pads and vias
  in KiCad colors

### Schematic viewer

- Load the `.kicad_sch` together with the board (multi-select, drag & drop
  or `&sch=` URL parameter)
- Rendered in eeschema's classic look: yellow symbol bodies, green wires,
  global label shapes, sheet frame and title block, DNP crosses
- **Side by side** with the PCB — drag the splitter to change the ratio,
  or undock it as a **picture-in-picture** window (movable, resizable)
- **Cross-probing**: clicking a net or component in either view highlights
  it in both (net names are matched across sheet paths)
- The schematic pane can be hidden via the toolbar button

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
| `&sch=path/board.kicad_sch` | Load the matching schematic (side-by-side view) |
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
| `js/sch_parser.js` | `.kicad_sch` → schematic model + net connectivity (union-find over wires/labels/power pins) |
| `js/sch_render.js` | Schematic renderer in eeschema classic style, hit testing |
| `js/main.js` | UI: toolbar, layer panel, mouse controls, part panel, panes/splitter/PiP, cross-probing, file/URL loading |

Supports KiCad 6–10 (nets by number or name). Single-sheet schematics only —
hierarchical sheets are not resolved yet.

Small debug/embedding API: `window.kicadViewer = { renderer, schRenderer, loadText, loadSchText, buildLayerPanel }`.
