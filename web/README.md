# textplate web

A one-file, offline text plate designer that runs in the browser. No install, no
server, no network: everything (OpenType shaping, 2D booleans, meshing, 3MF
packing, preview renderer, fonts) is vendored and inlined.

## Open it

```bash
open dist/textplate.html            # macOS
xdg-open dist/textplate.html        # Linux
start dist\textplate.html           # Windows
```

`dist/textplate.html` (2.6 MB) is the whole app. Double-clicking works; there
is nothing to start and nothing to install. It also runs from a USB stick.

The build also writes `dist/index.html`, because that is the name a static host
serves by default. It is the same app with one difference: it fetches its faces
from `fonts/` instead of carrying them inline, which keeps the page under the
1 MB that Messages will preview (see The share card). Uploading the `dist/`
folder to Cloudflare Pages, GitHub Pages, Netlify, S3, or any other static host
is enough — there is
nothing to run on a server, no build step on their side, no environment
variables, and no headers to set. See [Hosting](#hosting).

This is the recommended way to use textplate — it is the fastest of the two
front-ends (the Python CLI in `../textplate` does the same job with a more
forgiving kernel, and is useful for batch runs).

The two icon sets are different artwork, and that is fine: the Python CLI draws
its icons procedurally with shapely, the web app shapes them from the bundled
emoji font. What is not fine is a config that does not load, so every Python
icon name (`paw`, `circle`, `note`, `smile`, `lightning`, `crescent-star` and
the nine shared ones) has an alias to the closest printable glyph here. A name
with no alias does not silently become its own letters — it prints them, and
the warning bar says so.

## One panel, foldable sections

The panel is a single scroll of sections: Text, Spacing, Icons, Build, Colours,
Hang tab, Magnets. Each header folds its section, a folded Icons header still
names the side it is aimed at, and the fold state is remembered between visits.

The canvas has no status line. It used to report parts, triangles and
milliseconds above the piece; that is a build log standing on top of the thing
you are looking at, and none of it changes what you do next. A failed build
says so in the warning box, which is where the canvas already explains itself.

This replaced a Simple/Advanced switch that hid the rows with a good default,
plus three Text / Style / Ring tabs. Two ways to hide the same control meant the
switch decided what a reader was allowed to see before they had looked at it,
and the tabs decided it again inside the advanced half. Every control is now in
one place and only the reader hides anything.

## Emoji and icons

If neither the selected font nor the emoji font can draw a character, the
editor names it and blocks mesh downloads. Change the text or select a font
that covers it. The designer does not substitute a box or a system font.

Emoji go straight into the text box — from the system picker (Ctrl+Cmd+Space on
macOS, Win+. on Windows) or by pasting. The four **icon slots** take one emoji
each, and a 40-tile palette under them fills whichever slot is aimed at.

The slots are four independent answers, not one answer in four positions: a
side can be empty, or hold its own shape, so a heart on the left and a moon
above is one keychain. Click a slot to aim the grid at it (arrow keys move
between slots), click a tile to put that shape there, click the same tile again
or the slot's `×` to empty it. All four slots share one size, gap and colour —
they are placement, and per-slot sizes would be four numbers nobody tunes
together. A tile with a small dot in its corner is a shape in use on a side you
are not currently aiming at.

A **roll** button sits at the end of the slot row. One press replaces the 40
tiles with 40 different shapes, drawn on the spot from the emoji font the model
prints from, so there is no second curated list to keep in sync. It is the
answer to "something else" that a hand-picked grid cannot give.

A rolled tile is the same geometry as a baked one — shaped by `makeIcon`, turned
into a 0..100 path — and it is admitted by the same test the baked grid was
generated with: it must clear the 0.45 mm thin-feature probe at the default
icon size, or it would put a warning in the panel the moment it was clicked. Two
more filters keep the grid free of shapes that are not shapes: single
pictographic codepoints only (no skin-tone modifiers, no half flags, no keycap
bases), and the font must be able to draw it at all. Aimed at your own shape
instead? The emoji field under the grid takes any glyph, printed or not.

A roll costs ~0.2–0.6 s of shaping and probing, once, behind an explicit press.
It replaced a version that re-rolled only the four placed icons — the shaped
keychain stays put while the palette changes, which is the thing being chosen.

The palette is 40 baked outlines in 5 themed rows (faces, symbols, animals,
things, nature), not a grid of emoji characters. That distinction is the whole
design: the tiles draw the *outline the model prints*, so a tile cannot promise
a shape the keychain does not make. The platform colour-emoji font paints `🌈`
in colour while the bundled Noto Emoji draws a line-art arc — a character tile
would have shown a rainbow and printed an outline. Baking also means the grid
paints instantly, before the 0.9 MB emoji face is inflated, and clicking a
selected tile clears the slot it is filling.

The four slots get one tab stop between them, aimed at the slot you last used,
and the grid is one tab stop, not forty: arrows move between tiles, Home/End jump
to the ends of a row, and tabbing back in lands on the tile you last chose. Left
and right arrows move between slots. A tile lights up for the glyph a slot
*draws*, so `☀` and `☀️` (the same outline, one
variation selector apart) both light the sun tile.

Every tile clears the app's own 0.45 mm thin-feature probe at the default 11 mm
icon; `_presets.mjs` measures each one and refuses to write a grid containing a
tile that would warn the moment you clicked it. (That is why the star is `🌟`
and not `⭐`: the five-point star is 0.44 mm at 11 mm and warns.) Anything not
in the grid is still one paste away, and [getemoji.com](https://getemoji.com/)
is linked under the grid for browsing.

The bundled font resolves all 3781 fully-qualified sequences, so anything you
can copy is something the model can print; a 40-tile grid is a shortcut, not a
whitelist. All **3781 fully-qualified sequences**
in Unicode 16.0 render (verified against `emoji-test.txt`): ZWJ families, flags,
keycaps, skin tones and hair variants all resolve to the single glyph the font
intends, so `👨‍👩‍👧` is one shape rather than five people in a row.

Three things had to be true for that:

- **Ligatures applied by hand.** Noto Emoji encodes every sequence as an
  ordinary GSUB ligature, but opentype.js only registers features inside `arab`
  and `latn` word contexts, so emoji text never enters one and nothing gets
  substituted. `applyLigatures()` in `engine/typography.js` drives the type-4 lookup tables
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
an 11 mm icon: `🐻` 4.62 mm, `🦄` 3.21, `👑` 2.55, `🎂` 2.23, `🐱` 1.19,
`🐙` 0.95, `🍀` 0.92, `🌟` 0.90, `❄️` 0.87, `🎁` 0.86, `🎉` 0.69, `💎` 0.68,
`✨` 0.66, `⚡` 0.63, `☀️` 0.61, `🌙` 0.59, `🌈` 0.57 mm. The palette is
curated into that band on purpose, and the app warns whenever the chosen icon's
thinnest stroke drops under 0.45 mm — `⭐` at 0.44 mm is the obvious candidate
the grid leaves out.

`♥` rather than `❤️` for the heart: the emoji-presentation heart is drawn with
hatching — eight thin vertical slivers laid over the body — which reads as
stripes on a printed keychain and as a solid blob at 16 px. The
text-presentation heart is one plain contour. (The hatch is how Noto Emoji
expresses colour in a monochrome face; 86 of 3520 glyphs use it.)

## Panel and canvas

The boundary between the settings panel and the 3D stage is draggable. Drag it,
arrow-key it once it has focus (<kbd>←</kbd>/<kbd>→</kbd>, or <kbd>↑</kbd>/
<kbd>↓</kbd> once the layout is stacked, with <kbd>Shift</kbd> for a bigger
step), or press <kbd>Home</kbd>/<kbd>End</kbd> to snap to the extreme.
Double-click it to go back to the shipped proportions.

The two orientations keep two separate memories, because a share of the width
means nothing once the panels are stacked: the panel's pixel width for a wide
window, the stage's percentage of the height for a narrow one. Resizing the
window past the breakpoint does not overwrite either, so taking the app to a
phone and back leaves the desktop layout where you left it.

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
  alignment, and uppercase. The box starts with a two-line example that includes
  an emoji (`Happy / Birthday 🎂`), since nothing else shows that either is
  allowed.
- **No curve.** The app used to bend the whole band on an arc, icons included.
  It bent the letters well and left the plate lumpy wherever an icon sat, and a
  badge arch was not worth that, so the control is gone and a stored or imported
  `curveDeg` is flattened to 0 on load. The model still curves (the CLI has the
  flag and the geometry is tested); this build just never asks for it.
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
- **Icons** — four slots, one per side (left / right / above / below the text),
  each holding its own emoji or nothing at all.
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
- **Size on the canvas**. Drag either end of the width line to resize the plate.
  Double-click or double-tap a measurement to enter a value in millimetres.
  The other dimensions scale with it. On narrow canvases, the width, depth and
  height appear in a row above the model. Height includes the raised lettering.
- **Exact width** — dragging a grip or typing into the width chip hits a target
  in both directions (`48` shrinks or grows the piece to exactly 48.0 mm), and
  `⌥←` / `⌥→` step it a whole millimetre at a time. That is a solve, not a scale
  factor: the plate is the text grown by the outline margin and unioned with the
  lug, so width is affine in the type size rather than proportional to it, and a
  plain ratio step converges only geometrically. Two probe builds measure the
  slope and offset, one more lands on the target. Height and thickness are
  reported by their own chips — they are consequences of the design, not knobs.
  Moving the type-size slider releases the target, because two handles on one
  number means one of them silently does nothing.
- **Build modes**
  - *Raised* — colour plate with the text standing proud (2 filaments).
  - *Engraved* — text cut into the plate; optional flush inlay in a second colour.
- **Icons are emoji** — a 40-tile palette of bold presets, or type *any* emoji
  into the box in Advanced. There is no separate icon artwork to maintain: the
  tiles are baked from the same placed outline the model extrudes (and `_test.mjs`
  asserts the two still overlap, so a font change cannot silently stale them),
  and anything in the font is usable as an icon.
- **Keyring tab** — paddle, slot or round lug, on the left / right / top, with
  hole diameter and wall thickness.
- **Magnet pockets** — 1–6 blind pockets on the underside (real holes in the
  bottom slab, so the model stays manifold).
- **Live 3D preview** — left-drag orbits, **right-drag pans**, scroll zooms
  (shift+scroll pans, for trackpads without a right button), double-click empty
  stage to reset the view. On a touch screen one finger orbits and **two fingers
  pan and zoom together** — a pinch that also drifts moves the view rather than
  sliding the model out from under the fingers. The plate outline is smoothed so
  the text and icon read as one silhouette. Colour legend bottom-right,
  warnings top-left. The auto-fit frames on the widest extent the model presents
  at the current elevation *over every azimuth*, so turning holds the scale
  perfectly still instead of pumping in and out as the silhouette narrows.

## Export

**Generate 3MF** exports a Bambu Studio and Orca Slicer project. The button is
in the tool panel on narrow screens and in the top bar on wide screens.
Open the file as a project to load the saved colours and filament assignments.
The project is one object holding one volume per colour part, centered on the
A1 mini plate. Parts overlap by 0.15 mm on purpose, and the slicer unions
volumes of a single object before it slices, so the overlap disappears.

Volumes rather than separate objects is Bambu's own layout, and it is
load-bearing: separate top-level objects that overlap stop the slicer with
`gcode path conflicts found between text and base`. The other half of the
contract is that each volume's `Metadata/model_settings.config` part id equals
the id of the object that carries its mesh — Bambu Studio pairs them that way.
Get it wrong and the plate slices to 80% and then fails whole with
`found slicing or export error for partplate 1`, with no other message.

One `.model` part, no extension required — so a reader that follows only the
core spec opens it too (lib3mf, Microsoft 3D Viewer, Cura).

The file is 3MF Core with Bambu's project metadata beside it — one `.model` part,
no extension required — so a reader that follows only the core spec opens it too
(lib3mf, Microsoft 3D Viewer, Cura). Bambu Studio's own files keep the meshes in
separate parts and need the Production Extension; that layout is why Cura cannot
open a Bambu file, and it is why this one does not use it.

The other two formats are in **Advanced**, for the people who know they want
them.

| Button | File | Notes |
| --- | --- | --- |
| 3MF | `*.3mf` | one object with one volume per colour part, one model part, with a saved filament palette (Bambu/Orca, and any core-spec reader) |
| STL | `*.stl` | all parts merged, binary STL, millimetres |
| OBJ | `*.obj` + `*.mtl` | colour groups, for Blender/PrusaSlicer |
| Save config | `*.json` | the browser design, including exact dimensions |
| Load config | any `*.json` | written here or by the CLI; replaces the current design |
| Share | QR + link | the whole design in a URL fragment; nothing is uploaded |

**Save config** writes native camelCase JSON. **Load config** accepts it and
older snake_case files. The CLI reads both formats but skips browser-only
size targets and scaling options. Reopen the original in the editor to keep them.

`ring_slot` is not a plain rename between the two. The CLI stores it as a
multiple of `ring_hole`; this app stores millimetres. `fromPython` / `toPython`
in `engine/config.js` convert it, and both files are read by spelling rather than by a
version field, because a missed conversion would turn a 7 mm slot into 28 mm
with no error.

Loading reloads the page. Every control reads `cfg` once at init, and a reload
re-runs that binding path instead of needing a repaint-all kept in step with
forty controls. A file that fails to parse leaves the current design alone and
says so in the warning box on the canvas.

### Share

**Share** turns the current design into a link and draws the link as a QR code.
The design rides in the URL fragment (`#d=…`), so it is never sent to a server,
it works from any static host, and opening the link anywhere reproduces the
keychain exactly. A realistic name is a 76-character link, which is a 33-module
code — about a quarter of a phone screen — and it still scans after being
resized to 360 px and re-encoded as a 55 % JPEG, which is what a chat app does
to a screenshot.

### What the link holds

`share.js` packs the design into bytes and then scrambles them, so the fragment
is base64url rather than `text=Marisa~baseColor=1B4EA0`. Only fields that differ
from the defaults are written, each as its index and its value: numbers in
thousandths, a filament colour in three bytes, text as length-prefixed UTF-8. A
name is a 42-character link, a fully specified design about 150, against 44 and
282 for the readable form this replaced.

This is obfuscation, not encryption. The scramble seed ships in the page, so
anyone who reads the source can decode a link. What it buys is that a link does
not read as a design when it is pasted into a chat, and that editing it by hand
is no longer the obvious thing to try. It also made links shorter, which is what
keeps a busy design inside one scannable QR code.

Two rules keep old links opening. The field order in `FIELDS` is append-only,
because a link stores an index, so inserting a name would silently re-mean every
index after it. And a payload carrying an index this build does not know stops
there and keeps what it already read — fields are written in index order, so
whatever follows was added later. Links in the readable `1~…` format are still
read: they were sent before this build and cannot be reissued.

This exists because of one specific failure. When the app is opened from a
Facebook, Messenger or Instagram link it runs inside that app's own browser,
which silently drops the blob download behind **Generate 3MF**: the button looks
like it worked and no file appears. Nothing in the page can detect that. So in
those webviews the export also opens the share sheet, where the design can leave
as a screenshot, and the answer to "it did not download" is one tap away. The
link is offered everywhere else too, and **Copy link** can hand it to any chat
app directly.

The fragment is written from the live config, so it can never describe a design
the user has moved on from. Reading one goes through the same merge and font
validation as any other saved design, and the hash is removed from the address
bar once read, so a later reload does not re-import it over the user's edits. A
link this build does not understand (a `2` format, or someone else's `#d=`)
falls back to the saved design rather than loading nonsense.

Only what differs from the defaults travels, field names rather than indices, so
a link keeps its meaning when a field is added. One code holds about 2.3 kB at
the `M` error-correction level; a text longer than that hides the picture and
says to copy the link instead.

## Hosting

One host: **https://textplate.yushi91.com/**, served by GitHub Pages.

`.github/workflows/pages.yml` installs the locked build dependency, builds the
single file, runs the mesh and icon checks, and publishes `web/dist/` on every
push to `main`.

The custom domain is DNS state plus one API call, and neither is in this repo:

| piece | value |
| --- | --- |
| DNS record | `CNAME textplate` → `realyushi.github.io`, **proxy off** |
| repo Pages setting | custom domain `textplate.yushi91.com`, HTTPS enforced |

`realyushi.github.io/textplate/` 301s to the custom domain, which is why there
is one canonical URL rather than two.

**The proxy must stay off.** GitHub Pages serves the custom domain from its own
CDN and issues the certificate itself; orange-clouding the CNAME puts
Cloudflare's TLS in front of GitHub's, so the hostname presents a `*.github.io`
certificate and every HTTPS request fails verification. Grey-clouding it is not
a preference.

No `CNAME` file is needed in the artefact: this repo publishes with a custom
Actions workflow, and GitHub ignores a `CNAME` file in that mode — the domain
lives only in the Pages settings.

If the certificate ever disappears from that setting (deleting and recreating
the Pages site does it), re-registering the domain is what asks GitHub to
provision a new one. It took about a minute to go `approved` and another thirty
seconds for the edge to start serving the right certificate.

The published site is one page plus the files it fetches: the 21 faces under
`fonts/`, the share card, the icon. The app has no server-side code, no API
calls, no cookies, and no build step on the host; the only browser storage it
uses is `localStorage` for the current design, so every visitor's design stays
on their own machine. Any static host works, and so does `file://`.

```bash
pnpm install --frozen-lockfile    # install workspace dependencies
pnpm build                        # writes dist/index.html (faces in ./fonts/),
                                  # dist/textplate.html (every face inlined),
                                  # plus og.png, logo.png and favicon.ico
```

There is no deploy command in this repo. A push builds and publishes; that is
the whole pipeline. Nothing here needs a Cloudflare API token, an account ID, a
`wrangler.toml`, or a committed `dist/`.

Cloudflare Pages, GitHub Pages, Netlify, Vercel, S3 + CloudFront, and `python3
-m http.server` are all the same exercise: serve `dist/` and open `/`. No
`_redirects`, no `_headers`, no routing rules. The files beside it exist
because something other than the inlined page fetches them: `fonts/` by the
app, `og.png` by the link-preview crawler, `favicon.ico` by a browser that will
not take the inline icon, `logo.png` by iOS for a home-screen icon.

Two things worth knowing if you host it:

- **Two builds, one source.** `dist/textplate.html` is 2.6 MB with every face
  inlined: that is the file to double-click with no network. `dist/index.html`
  fetches the faces from `fonts/` instead, because Messages will
  not preview a page over 1 MB (see the share-card section). A second visit
  serves the faces from cache, so it is smaller again.
- **The Python CLI is not hosted.** `textplate make` is a local tool; only the
  browser front-end is a static site. `dist/` contains no Python.

A custom domain, HTTPS, and caching are the host's business and need no setting
from this repo. If you later add a service worker for offline caching, that is
the one thing that would need `Service-Worker-Allowed` or a root scope — nothing
here uses one today.

### The share card

`index.html` carries the `og:` and `twitter:` tags; `web/og.png` is what they
point at, and `build.mjs` refuses to build if it is not exactly 1200x630, which
is the ratio Facebook crops to. The tags hold an absolute URL
(`https://textplate.yushi91.com/og.png`) because a preview crawler has no page
to resolve a relative path against, and it runs no JavaScript.

The published page also has to stay under 1 MB, which is why its faces are
files rather than inline data. Apple's Messages will not preview a page whose
main resource is over 1 MB — [TN3156](https://developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages),
which also asks for images at least 900 px wide. With the 21 faces inlined the
page was 2.6 MB, so Facebook showed the card and every iMessage arrived with a
title and no picture. `build.mjs` fails if `index.html` creeps back over
1,000,000 bytes, because the failure is silent and only shows up on a phone.

That means every share shows the same card. A `#d=` link is read by the app,
not by the crawler, so a per-design preview would need a server that renders
the plate for the crawler. The one thing this app does not have is a server.

Facebook caches a card for as long as it feels like. After changing the image
or the title, paste the URL into <https://developers.facebook.com/tools/debug/>
and press **Scrape again**, or the old blank card keeps turning up. Slack and
Discord keep their own caches and have no such button; a query string on the
link (`/?v=2`) is the blunt way to bust those.

The image is a screenshot of this app, not a separate artwork: 1200x630 at 2x,
with `.side` and `.bar` hidden, the piece panned up and right so the lower left
is clear, a white-to-transparent gradient over the bottom 34 %, and the
wordmark, one line of copy and one line of facts set in it. Regenerate it the
same way when the preview or the palette changes — a card showing the old
palette is worse than none.

## Develop

```bash
# Run from the repository root with Node.js 22.12+ and pnpm 10.
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
pnpm --filter @textplate/editor dev     # full editor
pnpm --filter simple-designer dev       # example, in a second terminal
node web/_presets.mjs                   # regenerate icons.js after palette edits
```

### Fine details and Auto-resize

After you pause editing, a worker checks raised text, icons and inlays using
Print Preview's 0.4 mm nozzle approximation. A warning appears above the
canvas if the estimate covers less than 95% of a part, misses more than half
of a solid or fills more than half of a hole. The last two checks ignore
features of 0.01 mm² or less. Empty recesses have no separate extrusion to
check. This runs locally without Inkpath, even with Print Preview closed.

**Auto-resize** shows the proposed control values and the current and proposed
plate width × depth. It changes only the affected size controls when you click.
**Undo resize** restores them until you edit the design again. For multiline
text, the used sizes grow together, rounded to the slider steps.

The search tries the next slider step, then 1 mm increments, refining the
first passing interval. It rebuilds the proposal and checks all text and icon
parts for detail loss and thin strokes. Results can vary between adjacent
sizes, so the search can miss a smaller usable size. It respects Max width,
leaves pinned dimensions and manual scales alone, and stops at the slider
limits, four times the starting size or a 160 mm footprint per axis. If no
size passes, try a bolder font or simpler icon. Check the toolpaths in your
slicer before printing. A quiet estimate can still miss defects.

### Print Preview

Choose **Print Preview** in the 3D view. **Estimated print** shows the assembled
plate from above. Switch to **Original** to compare the same area at the same
scale. The estimate applies a round 0.4 mm nozzle to each layer separately.
It can remove thin strokes, round corners, and close narrow gaps or holes.
Shading distinguishes an engraved floor from the surface. This approximation
works without a model. Check the actual toolpaths in your slicer.

Use **Inspect** to zoom to a solid or hole. The dashed line marks its original
outline, even if it disappears in the estimate. Choose **Whole plate** or
**Reset** to zoom out. On phones, the preview replaces the editing panel.
Scroll for more controls. Choose **Back to 3D** or press **Escape** to restore
the panel and its previous split.

Expand **Inkpath** for optional `0.4A` advice on text and icon extrusions,
including inlays. Inkpath does not assess the base or empty recesses. It can
flag missing solids and blocked holes but can miss defects. The percentages
in **Inspect** show coverage for solids and blockage for holes.

The editor includes the JS adapter. Supply a trusted Inkpath `.wasm` or
`.wasm.gz` file when prompted. It stays in memory in this tab. Closing the
preview stops both workers and clears their caches. Inkpath requires WebAssembly
SIMD, plus gzip decompression for compressed files.

If you have the [authorized local import](../packages/inkpath/README.md),
you can opt in to automatic loading during development. From the repo root run

```bash
INKPATH_LOCAL=1 pnpm --filter @textplate/editor dev
```

Open the printed `http://127.0.0.1` URL. The editor requests the private gzip
only when Print Preview has text or icon extrusions to assess. The route requires a
same-origin loopback request. Keep this server local and stop it with Ctrl+C.
Never commit, publish or copy the private files into the web build.

### Check mobile editing and export

Run these commands from the repository root with Ego Lite and `unzip` installed.

```bash
pnpm build
python3 -m http.server 8176 --bind 127.0.0.1 --directory web/dist
```

In a second terminal, run `ego-browser nodejs < web/_controls.mjs` to check the
font list, slider, shuffled icon grid, exported colour and saved folds.
Then run `ego-browser nodejs < web/_browser.mjs`.
The test checks the whole plate with an 8 mm star warning, switches views,
steps a pinned size, and reopens a 60 mm design. It checks the edited title
and mesh width in the first 3MF download. Stop the server with Ctrl+C.

### Regenerate the icon palette

`icons.js` is generated, never edited by hand: `_presets.mjs` bakes the picker's
outlines out of the font (and `node _presets.mjs --check` fails if they are
stale). Adding a tile means adding one `["🍄", "mushroom"]` line to `GROUPS`
there — the generator measures the stroke width and refuses anything that would
trip the 0.45 mm warning at the default icon size.

`_test.mjs` is the real safety net. It asserts the baked grid against the font,
because the grid can drift silently: change the font or the weld and every tile
keeps showing the outline it was generated from while the keychain prints
something else. It rasterises both outlines and compares them by
intersection-over-union (every tile scores 0.92-0.99 against its own outline, the
closest *wrong* pair 0.07), asserts each tile clears the 0.45 mm probe, and
builds it into a watertight model. Then, per part of every variant, that the
mesh is watertight (every edge used exactly twice), consistently wound (signed
volume > 0), and that the 3MF carries one filament per distinct colour. A change
to `extrudePart`/`groupRings`/`weldContours` that breaks manifoldness shows up
there immediately, and a stale `icons.js` fails there too, since the test asks
the generator.

### Reuse the designer

See [the sample app](../examples/simple-designer/App.svelte) for a second panel.
Import `Designer.svelte` from the local `@textplate/designer` workspace package.
Supply a `panel` snippet and a prepared `scene`. The host sets the layout and theme.
The sample's worker loads the fonts, builds the model and gives the product a
chance to change the shape before meshing. Switch to Door plate to try a
rounded rectangle. Each edit has a revision number. Export uses the meshes
from the matching preview.

The worker measures all mesh vertices after the product changes the shape.
For example, the door plate adds 12 mm to the base width. The finished design
must fit the 180 × 180 mm bed and stay within 0 to 180 mm in Z. The worker
reports an error instead of approving an oversized preview. The full editor
keeps the size handles available so you can shrink the design. The 3MF, STL,
and OBJ writers enforce the same limit. No writer scales the model to fit.

After `pnpm build`, serve the example from the repository root with
`python3 -m http.server 8186 --bind 127.0.0.1 --directory examples/simple-designer/dist`.
In another terminal run `ego-browser nodejs < examples/simple-designer/check-browser.mjs`
to compare the downloaded meshes with the preview dimensions.

### Reuse a panel control

Import individual components from `@textplate/designer/controls/ColourPicker.svelte`
or the corresponding file for `FontPicker`, `IconPicker`, `Dimension` or `Section`.
The host supplies the options, current value, change handlers and styles.
See [AdvancedPanel.svelte](editor/AdvancedPanel.svelte) for all five controls.
The sample uses the same colour buttons to select a pair of colours at once.

### Save and restore a sample design

**Save on device** replaces the single saved design in this browser on this
origin. **Restore** validates it before replacing the current controls. The
sample stores the name in plain text. Use invented names for testing.

```json
{"version":1,"product":"plate","options":{"text":"Māia","palette":"ocean","icon":""}}
```

The host owns its option names and maps them to model inputs in `product.ts`.
The shared `createSession` helper accepts edits, ignores stale worker replies
and enables export after the latest preview succeeds. A saved record stores
editable settings. Archive the approved 3MF separately for exact reproduction.
The full editor saves native design JSON, not the sample's versioned record.
Share links carry the same browser settings as a saved design.

### Install in another Svelte 5 and Vite app

Run `pnpm pack:designer --check` at the repository root after installing the workspace.
This generates TypeScript declarations and builds the sample again in a temporary
project using the archive. The check prefers cached dependencies and fetches missing ones. Copy the resulting
`build/textplate-designer-0.1.0.tgz` into the consuming project and run
`pnpm add ./textplate-designer-0.1.0.tgz` there. Use the sample's worker and Vite
configuration as a reference. Keep the bundled licence and font notices with
any redistributed assets. The package contains source for Vite to compile.

The full editor keeps its local build path so the standalone file works offline.
If you copy `core.js` into another project, include the entire `engine/` directory
beside it. The entry point re-exports those modules.

### Source map

| File | Contents |
| --- | --- |
| `core.js` | Public engine exports |
| `engine/` | Geometry, typography, icons, model, meshes, rendering and file formats |
| `designer/` | Shared Svelte layout, viewport, camera, gestures, model types and worker |
| `editor/` | Advanced panel, layout, font and icon loading, preview scheduling, dimension overlays, sharing and file operations |
| `app.js` | Mounts the editor and connects input events to the preview |
| `config.js` | JSON config parsing, saved design restoration (file, saved session or link), legacy migration |
| `share.js` | the design as a URL fragment, and a fragment back into a design |
| `styles.css` | editor layout, themes, and responsive styles |
| `fonts.js` | font inventory and URLs |
| `_harness.mjs` | shared browser task space for visual checks — reuse it, do not create spaces per run (that leaked 3.5 GB of renderers once) |
| `_presets.mjs` | bakes `icons.js` (the icon picker's outlines) out of the font, with the same probes the app uses |
| `icons.js` | **generated** — `ICON_GROUPS`, one SVG path per palette tile |
| `build.mjs` | bundles the editor with Vite and packages the standalone HTML |
| `libs/` | clipper-lib 6.4.2, opentype.js 1.3.4, earcut 3.0.1, fflate 0.8.2, qrcode-generator 2.0.4 |
| `../textplate/fonts/` | the bundled TTFs — the package ships them, the build inlines them from there |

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
