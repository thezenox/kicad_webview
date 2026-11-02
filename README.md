# KiCad Web Viewer

A lightweight online viewer for KiCad boards (`.kicad_pcb`) and schematics
(`.kicad_sch`) — pure JavaScript, no backend, no build step. Inspired by
[KiCanvas](https://github.com/theacodes/kicanvas), but with better controls.

## Features

- **Mouse wheel zooms** to the cursor
- **Pan by dragging** with any mouse button (left, middle or right)
- **Per-layer alpha compositing**: layers are rendered individually and
  composited with a KiCad-like transparency, so lower layers shine through
- **Collapsible layer panel** with show/hide per layer; the selected layer gets
  click priority. Its toolbar button stays above the panel as long as the toolbar
  has room, also while the splitter moves
- **Copper fills (zones) can be hidden** (toolbar button)
- **Single layer mode** (key `S`): dims all layers except the active one
- **Net highlight on left click** on a track, via, pad or zone (`Esc` clears)
- **Part properties on click**: reference, value, footprint, pad/pin,
  net, **LCSC number (linked)**, datasheet link, description
- Pad numbers and net names on pads/tracks at sufficient zoom
- Components parked outside the board outline are not drawn; parts that overhang
  the edge (connectors, antennas) stay visible
- Drag & drop or file dialog for loading
- Drill holes are truly transparent (destination-out), THT pads and vias
  in KiCad colors
- Toolbar and panels follow the light or dark scheme of the page

### Schematic viewer

- Load the `.kicad_sch` together with the board (multi-select, drag & drop,
  `sch` attribute or `&sch=` URL parameter)
- **Schematic only** works too (e.g. wiring diagrams): leave the board out and
  the schematic takes the whole viewer
- Rendered in eeschema's classic look: yellow symbol bodies, green wires,
  global label shapes, sheet frame and title block, DNP crosses
- **Side by side** with the PCB — drag the splitter to change the ratio,
  or undock it as a **picture-in-picture** window (movable, resizable)
- **Cross-probing**: clicking a net or component in either view highlights
  it in both (net names are matched across sheet paths)
- The schematic pane can be hidden via the toolbar button

## Usage

Host statically (any web server) or locally. The viewer uses ES modules, so it
does not run from `file://`:

```
python -m http.server 8642
# -> http://localhost:8642/
```

### Embedding

Copy `js/` and `css/` next to your page and use the `<kicad-viewer>` element. It
needs no iframe: it lives in the page, keeps its styles to itself (shadow DOM)
and only fetches its files once it becomes visible, for example when a
surrounding `<details>` is opened.

```html
<script type="module" src="kicad/js/kicad-viewer.js?v=20261102"></script>

<kicad-viewer board="boards/rev2.kicad_pcb" sch="boards/rev2.kicad_sch"></kicad-viewer>
<kicad-viewer sch="boards/wiring.kicad_sch" style="height: 420px"></kicad-viewer>
```

The element is 560 px high by default; set `height` with CSS to change that. With
fixed files the Open button and drag & drop are gone. The **Fullscreen** button
covers the whole page and returns with its button or `Esc`.

| Attribute | Effect |
|---|---|
| `board` | Board file to load (other domains must allow CORS) |
| `sch` | Schematic file to load |
| `fills="0"` | Hide copper fills |
| `single="B.Cu"` | Start in single layer mode with this layer |
| `net="GND"` | Highlight a net from the start |
| `layers="F.Cu,Edge.Cuts"` | Show only these layers |
| `theme="light"` / `"dark"` | Force a scheme; by default it follows `data-theme` on `<html>`, then the system setting |

Scripting: `element.renderer`, `element.schRenderer`,
`element.loadBoardText(text, name)`, `element.loadSchematicText(text, name)` and
`element.setFullscreen(on)`.

The `?v=` on the script, on the imports between the modules and on `style.css`
keeps browsers from mixing old cached files with new ones. After changing the
viewer, raise it everywhere: in all of `js/`, in `index.html` and on the embedding
page.

### Linking to the viewer page

`index.html` is the same viewer filling the whole page, with the options as URL
parameters. It also works inside an iframe, but then it cannot cover the
surrounding page or see its theme, so it has no Fullscreen button.

```
viewer.example.com/?url=https://raw.githubusercontent.com/user/repo/main/board.kicad_pcb&fills=0&single=F.Cu
```

`url` (or `board`) and `sch` select the files; `fills`, `single`, `net`, `layers`
and `theme` work like the attributes above.

## Keyboard

Keys act on the viewer that has the focus (click into it first when embedded).

| Key | Function |
|---|---|
| `F` | Fit view |
| `S` | Toggle single layer mode |
| `Esc` | Clear selection / net highlight, then leave fullscreen |

## Structure

| File | Content |
|---|---|
| `js/sexpr.js` | S-expression tokenizer/parser |
| `js/kicad_parser.js` | `.kicad_pcb` → board model (footprints, pads, tracks, vias, zones, text) |
| `js/render.js` | Canvas 2D renderer: one offscreen canvas per layer, Path2D caches, hit testing |
| `js/sch_parser.js` | `.kicad_sch` → schematic model + net connectivity (union-find over wires/labels/power pins) |
| `js/sch_render.js` | Schematic renderer in eeschema classic style, hit testing |
| `js/kicad-viewer.js` | `<kicad-viewer>` element: toolbar, layer panel, mouse controls, part panel, panes/splitter/PiP, fullscreen, cross-probing, file/URL loading |
| `css/style.css` | Styles inside the element's shadow root, including both color schemes |

Supports KiCad 6–10 (nets by number or name). Single-sheet schematics only —
hierarchical sheets are not resolved yet.
