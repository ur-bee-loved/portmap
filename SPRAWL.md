# SPRAWL interface

A second skin for the same app. `web/index.html` (the original interface) is
unchanged apart from a **SPRAWL UI** button in its header; `web/sprawl.html` is the same page logic with the SPRAWL design
system's look: a voltage header band with readouts, notched tabs, panels on a
deck ground with registration corners, hairline edges, radius 0, uppercase mono
labels, bracketed status words and a 2px ice focus ring.

```sh
./server.py --open     # then open http://localhost:8765/sprawl.html
```

The header has a **Classic UI** button back to `index.html`, and, behind the
hub, a **◀ Hub** link next to the site name. Both pages read and save the same
data file.

## What is where

| file | what |
|---|---|
| `web/sprawl.html` | page markup: header band, tabs, footer telemetry |
| `web/css/sprawl-tokens.css` | SPRAWL's token values, with its own names |
| `web/css/sprawl.css` | the whole skin; it does not load `app.css` |
| `web/js/sprawl.js` | header readouts and footer telemetry, computed from the loaded data |

The JavaScript that builds the panels, ports and editors is shared with the
classic page. The only change to it is a `data-state` attribute on every
state-colored element (and `data-cabling` on the cabling tag), which the
classic stylesheet ignores.

## States

SPRAWL keeps six signals for state and requires a glyph next to every one, so
`sprawl.css` maps each state id to a signal and a glyph and overrides the color
stored in the data file. The data file is not touched.

| state | signal | glyph |
|---|---|---|
| Em uso (`in_use`) | acid | ● |
| Habilitada (`enabled`) | ice | ▶ |
| Disponível (`available`) | uv | ◇ |
| Vital (`vital`) | hotwire | ■ |
| Danificado (`damaged`) | alarm | ✕ |
| Link Gateway (`gateway`) | flash | ◆ |
| Não identificado (`unidentified`) | static, hatched | ○ |

A new state needs one line in the `[data-state=…]` block of `sprawl.css`;
`tests/test_sprawl_ui.py` fails until it has one. A state id without a line
keeps the color from the data file and the default glyph.

## Known departures from the design system

- Edit, delete, close and drag controls are icon-only buttons (the system says
  not to). They have tooltips and accessible names; the classic markup builds
  them that way.
- The fonts (Archivo, JetBrains Mono) load from Google Fonts, as in the
  system's own stylesheet. Offline, the page falls back to system fonts.
- Rack positions show a glyph but are small; their words are in the hover card
  and the accessible label.
