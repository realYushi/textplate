# textplate — 3D-printable text plates, offline

A self-contained reimplementation of the MakerWorld *KeyChain 2026* parametric
keychain maker, generalised: the plate follows the letters and how you hang it
up is a separate choice (ring tab, magnet, or nothing). No browser, no OpenSCAD,
no network: text in, printable **multi-colour 3MF** (or STL/OBJ) out.

Keychains are the common case, not the only one. Drop the ring (`--no-ring`) and
it makes luggage tags, desk nameplates, plant labels and fridge magnets without
changing anything else — the geometry never assumed a keyring.

```
pip install numpy shapely freetype-py
python -m textplate make --text 'Happy\nBirthday' -o out    # one design
python -m textplate batch names.txt -o out --icon heart     # one per line
```

**Browser version (recommended):** `web/dist/textplate.html` is a single
self-contained file — double-click it, no install, no server, no network. It is
the same pipeline re-implemented in JavaScript (Clipper for the 2D booleans,
earcut for caps, a hand-rolled software rasteriser for the preview),
live-previews in 3D and exports multi-colour 3MF directly, and will hand the
design to anyone as a link or a QR code, with nothing uploaded. See
[`web/README.md`](web/README.md). Use the Python CLI for batch runs.

Everything is generated procedurally: glyphs are flattened from the font with
FreeType, merged with shapely, triangulated with constrained Delaunay, and
extruded to watertight meshes. A tiny built-in rasteriser draws the previews, so
there is no OpenGL/rendering dependency.

---

## Install

```bash
git clone …/textplate && cd textplate
python3 -m venv .venv && .venv/bin/pip install numpy shapely freetype-py
.venv/bin/python -m textplate make --text Hello -o out

pnpm install --frozen-lockfile
pnpm build                      # editor and simple designer example
open web/dist/textplate.html
```

The CLI needs Python 3.10+. Use Node.js 22.12+ and pnpm 10 for the browser workspace.
See [Develop](web/README.md#develop) to run either designer locally.
The generated HTML opens directly in a browser.

Run `pnpm pack:designer --check` to build the designer archive in `build/` and test a standalone consumer. Change the package version for each new release. Consumers can resolve scripts through `@textplate/designer/runtime/` with the names `clipper`, `earcut`, `opentype` and `fflate`. Use `fonts/*.ttf` for fonts and `LICENSE`, `THIRD-PARTY-NOTICES.md` and `licenses/*.txt` for redistribution notices.

The browser app is not in the repository (`web/dist/` is generated) — build it
once with the command above. The 21 fonts are: they ship inside the Python
package at `textplate/fonts/`, and the app's build copies them from there —
into `dist/` for the page to fetch, or into the HTML itself for the standalone
file.

Live at **https://textplate.yushi91.com/**, served by **GitHub Pages** from
`.github/workflows/pages.yml` on every push to `main`: the workflow builds the
page with the locked Vite version, runs the mesh and icon checks, and
publishes `web/dist/`.

The custom domain is a DNS-only CNAME — `textplate` → `realyushi.github.io`,
proxy **off** — registered in the repo's Pages settings. GitHub serves the site
at the domain and 301s the `realyushi.github.io/textplate/` URL to it. The
proxied flag matters: orange-clouding a GitHub Pages CNAME puts Cloudflare's
TLS in front of GitHub's, and GitHub then cannot issue the certificate for the
hostname.

That single host is the whole deployment. There is no second origin, no deploy
command to remember, and no Cloudflare credential in this repository.

To host it somewhere else instead, upload `web/dist/` to any static host. The
build writes both `textplate.html` and `index.html`, so a host that serves
`index.html` by default needs no routing rules:

```bash
npx wrangler pages deploy web/dist    # any static host, e.g. a new Pages project
```

There is no server-side code and no API: the only thing the app stores is the
current design, in the visitor's own `localStorage`. GitHub Pages, Cloudflare
Pages, Netlify, S3, or `python3 -m http.server` all work the same way. See
[`web/README.md`](web/README.md#hosting) for the size and compression numbers.
---

## CLI

```
textplate make    build one plate
textplate batch   one plate per line of a text file
textplate fonts   list the font files textplate can use (--search)
textplate icons   list the built-in icon shapes
textplate inspect report size / volume / watertightness of an STL or 3MF
```

Common flags (`make` and `batch` both accept every `Config` field):

| flag | default | meaning |
| --- | --- | --- |
| `--text` | `Happy Birthday\nMy Sweetheart` | text; `\n` starts a new line |
| `--font` | `Arial Black` | font name, file name or path (see `textplate fonts`) |
| `--size-line1` | `7.5` | em size in mm (OpenSCAD `text(size=)` semantics) |
| `--size-line2` | `9.0` | size of lines 2+ when `--no-size-auto` |
| `--outline` | `2.6` | plate margin around the text (mm) |
| `--base-height` | `3.0` | plate thickness (mm) |
| `--raise-height` | `0.8` | relief height or engraving depth (mm) |
| `--mode` | `raised` | `raised` / `engraved` |
| `--inlay` | off | engraved mode: add a flush coloured inlay part |
| `--curve-deg` | `0` | bend the text along an arc |
| `--letter-spacing` | `0` | extra tracking in mm |
| `--line-gap` | `0.8` | extra gap between lines in mm |
| `--align` | `center` | `left` / `center` / `right` |
| `--uppercase` | off | force uppercase |
| `--max-width` | `0` | shrink the design to fit this width (off). Counts the outline, the keyring lug and any left/right icon; warns instead of overshooting silently |
| `--icons` | `{}` | JSON map of side to icon, e.g. `'{"left":"heart","top":"moon"}'` — four slots, one per side, each independently empty |
| `--icon` | — | shorthand for `'{"left":"NAME"}'`. `--icons` wins if both are given. Names come from `textplate icons` and also load in the web app |
| `--icon-size` | `16` | icon size in mm |
| `--ring` / `--no-ring` | on | keyring tab |
| `--ring-style` | `tab` | `tab` / `slot` / `hole` |
| `--ring-side` | `left` | `left` / `right` / `top` |
| `--ring-hole` | `4.0` | hole diameter mm |
| `--ring-wall` | `2.4` | material around the hole mm |
| `--magnet` | off | drill magnet pockets in the underside |
| `--magnet-diameter`, `--magnet-depth`, `--magnet-count`, `--magnet-spacing` | `6.0`, `2.0`, `1`, `14.0` | pocket geometry |
| `--base-color`, `--text-color`, `--icon-color` | `#D6202A`, `#FFFFFF`, `#FFFFFF` | hex colours — red, white, blue `#1B4EA0`, black `#1A1A1A` are the filaments on hand |
| `-o/--out`, `-n/--name` | `./out`, `plate` | output location |
| `--config` | — | start from a saved JSON config, in either format |

Every design also writes `<name>.json`, so `--config out/plate.json` reproduces
it (edit the JSON, then re-run).

The editor and CLI read both JSON formats. Keep the original browser file to
preserve exact dimension targets and scaling options that the CLI skips.

```bash
textplate config out/plate.json --to-web -o design.json   # for the app's Load config
textplate config design.json -o out/plate.json            # back to the CLI
```

The one field that changes units is `ring_slot`: the CLI
stores it as a multiple of `ring_hole`, the app as millimetres, and the
conversion happens on both sides.

`make --json` prints the full result (info, warnings, files) as JSON for scripts,
and nothing else — stdout carries only the JSON, so `| jq` works. Errors a config
can cause (empty text, an unknown `--mode`) print one line to stderr and exit 1
instead of a traceback.

---

## Modes

**raised** (default) — coloured plate, text and icon stand `--raise-height` above
it. Two filaments, no supports, nothing to align.

**engraved** — text and icon are cut into a full-thickness top plate. With
`--inlay`, the second colour fills the cavities flush with the plate.

There is no "no plate" mode. It existed as `floating` and was removed: a part
with no plate made the margin, the plate height, the magnets and the keyring tab
all silently inert, which is four controls that look live and do nothing. A
config saved in that mode still loads and is raised, with a note.

The keyring tab merges into the plate outline and travels with it. `tab` gives a
paddle with a round hole, `slot` a rectangular window (fits flat split rings),
`hole` a round lug.

## Output

| file | use |
| --- | --- |
| `<name>.3mf` | **use this** — one object per colour, Bambu Studio / Orca assign a filament to each |
| `<name>.stl` | whole design as one mesh (single colour) |
| `<name>_<part>.stl` | one file per colour, for slicers without multi-material 3MF |
| `<name>.obj` | same geometry with material groups |
| `<name>_preview.png` / `.svg` | picture / vector for docs |
| `<name>.json` | the config that produced it |

The 3MF stores one `<object>` per colour part with a mesh you can re-use; import
it into Bambu Studio, accept the multi-object prompt, and pick filaments. It is a
3MF Core file with no extension required, so any reader that follows the spec
takes it — `tests/test_3mf_reader.py` checks that with lib3mf.

---

## How it works

```
text ──FreeType──► contours ──even-odd fill──► shapely polygons
                                                   │
        plate  = text ⊕ outline ⊕ keyring ear ◄────┤
        relief = text (+ icon)                     │
                                                   ▼
                       constrained Delaunay ──► triangles ──► extrusion
                                                   │
                                            watertight meshes
                                                   ▼
                                     STL / OBJ / 3MF + PNG preview
```

* `textplate/text.py` — glyph flattening (`PX = 1024` px/em, 10 steps per curve),
  kerning, multi-line stacking, text-on-arc.
* `textplate/geom.py` — the CAD kernel: even-odd fill, `clean()`, Delaunay
  triangulation with hole rejection, `extrude` / `extrude_with_blind_holes`,
  writers.
* `textplate/model.py` — `Config`, `build()`: plate, relief, ear, magnets,
  fit-to-width, warnings.
* `textplate/config.py` — the config bridge with the browser app: spelling, the
  `ring_slot` unit, the six web-only keys.
* `textplate/render3d.py` — z-buffered software rasteriser (no GL).

Parts overlap by `OV = 0.15 mm` so slicers union them into one solid instead of
complaining about coincident faces.

Quality checks applied automatically (`warnings` in the JSON / CLI output):
mesh watertightness, plate area, thinnest text stroke vs. a 0.4 mm nozzle,
text height vs. layer height. `textplate inspect <file>.3mf` re-checks an exported
file independently, object by object as well as whole. `tests/` runs the same
promises end to end:

```bash
.venv/bin/python -m unittest discover tests
```

`tests/test_3mf_reader.py` reads the exported 3MF back with lib3mf, the 3MF
Consortium's reference reader and the criterion Bambu Studio's documentation
uses for compatibility. It skips unless you `pip install lib3mf`; CI installs it.

## Fonts

The package ships 21 heavy faces from Google Fonts, so `textplate make` works on
a machine with none installed and a design looks the same wherever it was made.
`--font DynaPuff` finds the bundled copy; `textplate fonts` lists it with the
rest. Any TTF/OTF/TTC on the system works too — `--font` accepts a family name
(`Futura`), a file name (`Impact.ttf`) or an absolute path. When a name does not
match anything installed, the build says which face it used instead, so a design
never comes out in a font you did not ask for without a line telling you. Bold,
heavy faces (Arial Black, Impact, Futura Bold, DIN Alternate Bold) print best;
hairline fonts get a warning when their strokes fall under ~0.4 mm.

The bundled set is the same one the [browser app](https://textplate.yushi91.com/)
offers in its picker — DynaPuff, AlfaSlabOne, TitanOne, Fredoka, and 17 more.
When the default (Arial Black) is not on the machine, the fallback is DynaPuff
then AlfaSlabOne, not whichever filename sorts first, and the build says so.
Their copyright notices and licence texts are in
[`textplate/fonts/`](textplate/fonts/), and both travel in the wheel.

## Printing

* Layer height 0.2 mm, 3 walls, 15 % infill; for `raised`/`engraved` you need
  colour changes at `--base-height − 0.15` (2.85 mm by default).
* Slicers: Bambu Studio, Orca — import the `.3mf`, set a filament per object.
  PrusaSlicer/Cura — import the per-part STLs and assign extruders, or use a
  colour change at the plate top.
* `--magnet` pockets are blind holes from the underside: pause or print
  face-down, press-fit Ø6 × 2 mm magnets. Deep engravings limit pocket depth.

## Config fields

See `textplate/model.py` — `Config` is the single source of truth; the CLI flags
and the JSON file both map 1:1 onto its fields.

---

## Licence

TextPlate is available under the [MIT License](LICENSE). Bundled libraries and
fonts are covered by their respective licences. See
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) for the details.
