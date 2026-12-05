# keygen web

A one-file, offline keychain designer that runs in the browser. No install, no
server, no network: everything (OpenType shaping, 2D booleans, meshing, 3MF
packing, preview renderer, fonts) is vendored and inlined.

## Open it

```bash
open dist/keygen.html            # macOS
xdg-open dist/keygen.html        # Linux
start dist\keygen.html           # Windows
```

`dist/keygen.html` (~1.75 MB) is the whole app. Double-clicking works; there is
nothing to start and nothing to install. It also runs from a USB stick.

This is the recommended way to use keygen — it is the fastest of the three
front-ends (the Python GUI and CLI in `../keygen` do the same job with a more
forgiving kernel, and are useful for batch runs).

## Simple and Advanced

The panel opens in **Simple**: text, font, size, an emoji, an icon, the build
style, the four filaments and the keyring. That is enough for a finished
keychain, and it is one scroll instead of three tabs.

**Advanced** (the switch in the header) adds the controls that have a good
default — per-line size, line gap, tracking, curve, align,
uppercase, icon size and side, margin, plate and relief height, inlay, max
width, and the magnet pockets. It splits the panel back into the Text / Style /
Ring tabs.

Simple is a view, not a reduced feature set: every value it hides keeps its
meaning, keeps being applied, and comes back unchanged when you switch to
Advanced. The choice is remembered between visits.

## Emoji and icons

There is no built-in picker. Emoji go straight into the text box — from the
system picker (Ctrl+Cmd+Space on macOS, Win+. on Windows) or by pasting — and
the **Icon** field takes any single emoji the same way. [emojipedia.org](https://emojipedia.org)
is linked under the field for browsing.

The bundled font resolves all 3781 fully-qualified sequences, so anything you
can copy is something the model can print; a hand-maintained grid could only
ever have offered a fraction of that, and two adjacent grids with different
destinations is what made the old panel confusing. All **3781 fully-qualified sequences**
in Unicode 16.0 render (verified against `emoji-test.txt`): ZWJ families, flags,
keycaps, skin tones and hair variants all resolve to the single glyph the font
intends, so `👨‍👩‍👧` is one shape rather than five people in a row.

Three things had to be true for that:

- **Ligatures applied by hand.** Noto Emoji encodes every sequence as an
  ordinary GSUB ligature, but opentype.js only registers features inside `arab`
  and `latn` word contexts, so emoji text never enters one and nothing gets
  substituted. `applyLigatures()` in `core.js` drives the type-4 lookup tables
  directly (longest match wins, up to 6 passes).
- **Non-zero fill rule.** Emoji outlines are built from *overlapping* strokes;
  even-odd winding punches those overlaps out as holes and `🎂` renders as an
  empty outline (measured 122 mm² instead of 346 mm²). TrueType specifies
  non-zero anyway — `evenOdd()` is a misnomer for what it does.
- **Nested islands kept.** A solid inside a hole is its own region; the smiley's
  eyes and mouth live inside the ring of the face outline. Dropping them
  silently erased every such detail, and that bug was latent for text too.

Noto Emoji is a **line-art** font, not colour: strokes are thin, so small emoji
can go below what a 0.4 mm nozzle prints. The app's thin-feature probe covers
this — `❤️` at 5 mm warns at 0.31 mm, at 12 mm it is comfortably 0.74 mm. Size
emoji at 12 mm or more when the details matter.

The font is stored deflated (`data:font/ttf;deflate;base64,`) and inflated on
first use, which keeps it at 0.78 MB of the bundle instead of 2.6 MB.

Icons use the same font, so the same caveat applies — measured stroke width at
an 11 mm icon: `🐻` 4.63 mm, `🦄` 3.21 mm, `👑` 2.55 mm, `🎂` 2.23 mm (solid);
`🐱` 1.19, `🍀` 0.92, `🎁` 0.86, `🚀` 1.84, `🎉` 0.69, `✳️` 0.66, `⚡` 0.63,
`❤️` 0.62, `🌸` 0.62, `🌙` 0.59, `🌈` 0.57, `⭐` 0.44 mm (line work). The icon
presets are ordered bold-first for this reason, and the app warns when the
chosen icon's thinnest stroke drops under 0.45 mm.

## Theme

Light and dark, switchable from the moon/sun button in the sidebar header or
with <kbd>T</kbd> (ignored while you are typing in a field). The choice is
remembered; with no choice yet the app follows your OS setting and keeps
following it if you change it.

All colours are CSS variables in one `:root` / `[data-theme="light"]` block, so
the two themes cannot drift apart. The 3D stage is painted by the rasteriser
rather than by CSS, so it reads its background (`--stage`) and ambient level
(`--shadow`) from the same tokens — the light theme is deliberately given a
slightly higher ambient so the underside of the plate does not go flat.

## Features

- **Text** — up to N lines, per-line size, tracking, line gap, left/center/right
  alignment, uppercase, and arched text (curve slider, ±150°). The box starts
  with a two-line example that includes an emoji (`Happy / Birthday 🎂`), since
  nothing else shows that either is allowed.
- **Fonts** — 21 bundled display faces (Titan One, Luckiest Guy, Alfa Slab One,
  Archivo Black, Bowlby One, Lilita One, DynaPuff, Fredoka, Bubblegum Sans,
  Chewy, Bangers, Bakbak One, Bungee, Ranchers, Righteous, Chango, Sigmar One,
  Fugaz One, Shrikhand, Rubik Mono One, and the emoji face). The picker draws
  each name in its own typeface, so choosing is looking, not guessing. That
  needs a real listbox, not a `<select>`: the OS draws a native popup and
  ignores `font-family` on `<option>`, so a native menu shows twenty names in
  the system font.
  Loading your own file is gone: it needed a second font path, a drag target
  and a "did it work?" label, and the bundled set covers the styles people were
  dropping in.
- **Icons** — one text field, placed left / right / above / below the text.
  The icon *shapes* are emoji, not procedural artwork (see below).
- **Colours are four filaments** — red `#D6202A`, white `#FFFFFF`, blue
  `#1B4EA0`, black `#1A1A1A`, picked from a swatch row for the plate, the text
  and the icon. A short list rather than a free colour input on purpose: a 3MF
  with a colour you cannot load is a failed print, and capping the palette at
  four keeps the "one extruder per distinct colour" rule easy to reason about.
  Roles sharing a swatch share an extruder (red plate + white text + white icon
  exports as 2 filaments, not 3). The capability is not removed — any hex is
  still valid in the model and the 3MF writer; a saved config is snapped to the
  nearest filament on load, so it can never point at a spool that is not there.
- **The camera pins its scale during a resize** — the renderer re-fits the model
  to the viewport every frame, which is right for orbiting but makes a resize
  cancel itself out: a 38% larger piece gets a 38% smaller fit and occupies
  exactly the same pixels, so "bigger" looks identical. `fitUnits` decouples the
  two, so px-per-mm stays constant across a run of size edits and the growth is
  visible. The multiplier is capped at the point where the piece reaches the
  frame (measured from the projected hull, recomputed per scene, because a
  design that grows also grows on its other axis); past that the overlay says
  "view is full — scroll out to keep growing" rather than letting a stalled
  number read as a broken control. A view preset, a reset or a text/font change
  releases the pin and re-frames.
- **Scaling is whole-object** — dragging a size handle (or typing a width)
  scales every millimetre input together: type, outline, plate thickness, relief
  height, icon, lug wall. That is what "make it bigger" means, and it is
  expressed as a scale of the inputs rather than a scale of the output polygons,
  so every derived quantity (the lug's outer radius, the fit reserve, the
  interpenetration between parts) stays consistent for free. The type-size
  slider is the type-only control, for when proportion is the point.
- **The keyring hole scales with the piece** — "make it bigger" means all of it.
  It was off at first, on the reasoning that the hole is the one dimension fixed
  by something outside the print (the split ring); true, but a split ring is a
  standard loop and the hole only approaches it at the extremes, so refusing to
  scale fought every normal resize to protect an unusual one. Un-tick "Scale the
  hole with the piece" when the ring you own only just fits — the overlay then
  labels the hole `hole 4.0 · fixed`, so the exception is visible on the canvas
  rather than discovered in the slicer. Either way, a hole too small for a ring
  and a wall too thin for a ring are both reported.
- **Engraved mode inlays by default** — an engraved keychain with an empty
  groove is a one-colour part with a shadow, and the point of engraving on a
  multi-material printer is the second colour sitting flush in the groove.
  `inlay: true` fills it with the text colour; turn it off for a single-filament
  print.
- **Size on the canvas** — the preview draws a dimension guide: the width along
  the footprint's long edge and the depth along the short one, each a dashed
  line outside the silhouette with its measurement in a chip. Both ends of the
  width line are grips (drag them to resize), and the same number can be typed
  in the size bar. The guide uses the renderer's own projection — a second,
  plausible-looking projection would agree at the default angle and drift at
  others, which reads as "the handle is not where I grabbed it".
- **All three dimensions, on the canvas and editable** — width, depth and
  thickness each get a dashed dimension line and a chip. Double-click any chip
  (on the canvas, or the `20.4 mm` / `3.8 mm` readouts in the top bar) and type
  an exact value; the other two follow, because they are measures of the same
  uniformly scaled piece. The footprint rectangle is drawn as well — the width
  line alone answers "how long is it", not "how much did the depth grow", which
  is the actual question when scaling a flat part.
- **Exact width** — the size bar takes a target width in millimetres and hits
  it in both directions (`48` shrinks or grows the piece to exactly 48.0 mm),
  with − / + buttons and `⌥←` / `⌥→` for whole-millimetre tuning. That is a
  solve, not a scale factor: the plate is the text grown by the outline margin
  and unioned with the lug, so width is affine in the type size rather than
  proportional to it, and a plain ratio step converges only geometrically. Two
  probe builds measure the slope and offset, one more lands on the target.
  Height and thickness are shown next to it, read-only — they are consequences
  of the design, not knobs. Moving the type-size slider releases the target,
  because two handles on one number means one of them silently does nothing.
- **Build modes**
  - *Raised* — colour plate with the text standing proud (2 filaments).
  - *Engraved* — text cut into the plate; optional flush inlay in a second colour.
  - *No plate* — just the text outline as a solid.
- **Icons are emoji** — a 16-tile palette of bold presets, or type *any* emoji
  into the box next to it. There is no separate icon artwork to maintain: the
  tile preview and the printed shape come from the same placed outline, so they
  cannot disagree, and anything in the font is usable as an icon.
- **Keyring tab** — paddle, slot or round lug, on the left / right / top, with
  hole diameter and wall thickness.
- **Magnet pockets** — 1–6 blind pockets on the underside (real holes in the
  bottom slab, so the model stays manifold).
- **Live 3D preview** — left-drag orbits, **right-drag pans**, scroll zooms
  (shift+scroll pans, for trackpads without a right button), turntable + `iso` /
  `top` / `front` presets, double-click to reset. The plate outline is smoothed
  so the text and icon read as one silhouette. Colour legend bottom-right,
  warnings top-left. The auto-fit frames on the widest extent the model presents
  at the current elevation *over every azimuth*, so turning holds the scale
  perfectly still instead of pumping in and out as the silhouette narrows.

## Export

| Button | File | Notes |
| --- | --- | --- |
| 3MF | `*.3mf` | one object per colour + `Metadata/model_settings.config` (Bambu/Orca) |
| STL | `*.stl` | all parts merged, binary STL, millimetres |
| OBJ | `*.obj` + `*.mtl` | colour groups, for Blender/PrusaSlicer |

Bambu Studio and Orca Slicer open the 3MF with the colours already assigned;
select all objects and let the slicer union the overlap (parts interpenetrate by
0.15 mm on purpose).

## Develop

```bash
python3 -m http.server 8777     # then open http://localhost:8777/index.html
node _test.mjs                  # build 19 variants, assert watertight meshes
node build.mjs                  # regenerate dist/keygen.html
```

`_test.mjs` is the real safety net: it asserts, per part, that the mesh is
watertight (every edge used exactly twice), consistently wound (signed volume
> 0), and that the 3MF carries one filament per distinct colour. A change to
`extrudePart`/`groupRings`/`weldContours` that breaks manifoldness shows up
there immediately.

`index.html` + `app.js` + `core.js` + `libs/` + `fonts/` is the unbundled app.
`build.mjs` inlines all of it into `dist/keygen.html`.

### Source map

| File | Contents |
| --- | --- |
| `core.js` | Clipper bridge, text + emoji shaping, `simplifyPolys`, `weldContours`, `makeIcon` (emoji → outline), `buildModel`, `extrudePart`, STL/OBJ/3MF writers, `prepareScene` + canvas preview renderer |
| `app.js` | UI wiring, throttled rebuild, quality scaling, orbit camera, downloads, font drag-and-drop |
| `_harness.mjs` | shared browser task space for visual checks — reuse it, do not create spaces per run (that leaked 3.5 GB of renderers once) |
| `build.mjs` | bundler (inlines libs, fonts as data URLs, rewrites `import`) |
| `libs/` | clipper-lib 6.4.2, opentype.js 1.3.4, earcut 3.0.1, fflate 0.8.2 |
| `fonts/` | the bundled TTFs |

### Pipeline

```
text + config
  → opentype.js glyph paths (contours, kerning, multi-line, arc bend)
  → Clipper even-odd fill  → text polygons
  → union with icon        → relief
  → Clipper offset         → plate (closing → smooth silhouette)
  → union keyring ear, subtract hole, drill magnet pockets
  → earcut caps + quad walls per ring → welded mesh per colour
  → binary STL / OBJ+MTL / 3MF(zip)
```

## Why it stays fast

Two independent costs dominate a naive implementation, and both are handled:

* **Geometry.** Flattened TrueType outlines arrive with ~10 segments per curve.
  Clipper offsets are superlinear in vertex count, so `simplifyPolys()` runs
  Douglas–Peucker (0.03 mm tolerances while dragging, 0.008 mm for an export)
  before any boolean work: the default design went 168 → 31 ms.
  Offsets also use `arcTolerance = 0.018 mm` instead of the effectively-zero
  default that tripled the vertex count on every round join.
* **Rendering.** The preview is a software rasteriser, so it is fill-rate bound —
  the pixel budget matters far more than the triangle count. Per-triangle
  normals and the model bounds are computed once in `prepareScene`, the
  `ImageData` and z-buffer are reused across frames, only dirty frames paint,
  and each scanline is clipped to the run of pixels the triangle actually
  covers, so the inner loop does a depth test and nothing else.
  During a drag the backing store is chosen from a **measured** pixel budget:
  `adaptMoveBudget()` feeds the real `renderPreview` duration back into a
  budget that aims at ~12 ms of a 16.7 ms frame (never the frame interval —
  vsync pins that at 16.7 ms even for a free frame). Full resolution returns
  90 ms after the pointer is released. Measured at 1512×950: p50 16.7 ms,
  50–59 fps while orbiting, versus 36–87 ms/frame before.

The rebuild scheduler is a *throttle* with one trailing build — not a debounce,
which would give no live feedback during a drag — and its interval is scaled by
the measured build time so the main thread always gets idle time back.

## Printing notes

- Nozzle 0.4 mm: keep the thinnest stroke ≥ 0.4 mm. The app warns below 0.45 mm;
  raise the text size or pick a chunkier font. Emoji are line-art and hit this
  limit sooner than text: `❤️` measures 0.49 mm at 8 mm but only 0.31 mm at 5 mm.
- Raised text: 0.6–1.0 mm of relief is plenty. Engraved: keep ≥ 0.4 mm of floor.
- Lay it flat on the plate; no supports are needed in any mode.
- Magnet pockets are drilled from the underside, so print, then glue magnets in.
