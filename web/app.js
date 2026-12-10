/* app.js — UI wiring for the browser keychain maker.
 *
 * Performance model (this is what keeps it from lagging):
 *   • one build per settled edit   — heavy Clipper work runs at most every
 *                                    ~120 ms while a slider is being dragged,
 *                                    and the "fast" path skips export-only
 *                                    hygiene passes during that drag
 *   • one final build on release   — full quality, so exported files stay clean
 *   • the scene is prepared once   — prepareScene() flattens meshes + colours
 *                                    per build, not per frame
 *   • rendering is idle-driven     — requestAnimationFrame only paints when
 *                                    something actually changed, and during
 *                                    drags it drops to 1× resolution
 */
import {
  DEFAULTS, buildModel, extrudePart, mergeMeshes, prepareScene, renderPreview,
  toBinarySTL, toOBJ, toMTL, to3MF, hexRgb, ICONS, iconText, iconIsWord, hasEmoji,
  iconSlots, cleanIcons, hasIcons, ICON_SIDES,
  PLACEHOLDER_TEXT, autoFit, toPython,
  makeIcon, offset, simplifyPolys, flattenGroups, bounds,
} from "./core.js";
import { parseCfg, persistCfg, restoreCfg } from "./config.js";
import { readShareHash, shareUrl } from "./share.js";
import qrcode from "./libs/qrcode.mjs";
import { EMOJI_FONT, fontUrls } from "./fonts.js";
import { ICON_GROUPS } from "./icons.js";

const $ = (id) => document.getElementById(id);

/** Human labels for the font picker; the key is what `cfg.font` stores. */
const FONT_LABELS = {
  TitanOne: "Titan One",
  LuckiestGuy: "Luckiest Guy",
  AlfaSlabOne: "Alfa Slab One",
  ArchivoBlack: "Archivo Black",
  BowlbyOne: "Bowlby One",
  LilitaOne: "Lilita One",
  DynaPuff: "DynaPuff",
  Fredoka: "Fredoka",
  BubblegumSans: "Bubblegum Sans",
  Chewy: "Chewy",
  Bangers: "Bangers",
  BakbakOne: "Bakbak One",
  Bungee: "Bungee",
  Ranchers: "Ranchers",
  Righteous: "Righteous",
  Chango: "Chango",
  SigmarOne: "Sigmar One",
  FugazOne: "Fugaz One",
  Shrikhand: "Shrikhand",
  RubikMonoOne: "Rubik Mono One",
  NotoEmoji: "Emoji only",
};

const fontCache = new Map();

/**
 * The emoji font is ~0.9 MB of outlines; the bundler stores it deflated and
 * marks the URL `;deflate;base64,` so we inflate before parsing. `fflate` is
 * already a dependency (it writes the 3MF zip), so this costs no extra bytes.
 */
function decodeFontUrl(url) {
  const m = /^data:[^,]*?(;deflate)?;base64,(.*)$/s.exec(url);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return m[1] ? globalThis.fflate.inflateSync(bytes) : bytes;
}

async function loadFont(name, url = fontUrls[name]) {
  if (fontCache.has(name)) return fontCache.get(name);
  const packed = decodeFontUrl(url);
  let buf;
  if (packed) {
    buf = packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength);
  } else {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`cannot load font ${name}`);
    buf = await res.arrayBuffer();
  }
  const font = globalThis.opentype.parse(buf);
  if (name === EMOJI_FONT) font.__emoji = true;
  fontCache.set(name, font);
  return font;
}

/* ------------------------------------------------------------------ state */

const cfg = restoreCfg();

/**
 * Which sections the reader has folded shut.
 *
 * The panel used to have two levels, a Simple view that hid every row with a
 * sensible default and an Advanced view with three tabs. Both are gone: every
 * control is in one scroll and the section headers do the hiding, on request.
 *
 * Stored per section id rather than as one blob, so a section added later opens
 * by default instead of inheriting somebody else's collapsed panel.
 */
const FOLD_KEY = "textplate.folds";
function readFolds() {
  try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || {}; } catch { return {}; }
}
const folds = readFolds();

function applyFolds() {
  for (const sec of document.querySelectorAll("details.sec[data-sec]")) {
    const id = sec.dataset.sec;
    if (typeof folds[id] === "boolean") sec.open = folds[id];
    // `toggle` also fires for a programmatic change, so the guard is the event
    // source, not a flag: a restore must never count as a choice.
    sec.addEventListener("toggle", (e) => {
      if (!e.isTrusted) return;
      folds[id] = sec.open;
      try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch { /* private mode */ }
    });
  }
}
let font = null;
let emojiFont = null;
let model = null;
let parts3d = [];
let scene = null;
let azimuth = 20, elevation = 26, zoom = 1;
// Pinned "px per world millimetre" reference.
//
// The renderer re-fits the model to the viewport every frame. That is right for
// orbiting — the piece should stay the same apparent size while it turns — but
// it also CANCELS a resize: make the piece 30% wider and the auto-fit shrinks by
// 30%, so the two changes annihilate and the model looks identical. Pinning the
// scale makes a resize look like a resize.
//
// `fitRef` is the auto-fit at the moment the pin was taken; the renderer gets
// `fitUnits = fitRef / autoFitNow`, which multiplies out to a constant
// px-per-mm. It is released (goes to 1) whenever the framing should re-fit:
// a view preset, a reset, or a change of TEXT/FONT that is not a resize.
let fitRef = 1;
let fitPinned = false;
let lastShapeKey = "";
let sizeGesture = false;

/**
 * The auto-fit the renderer would use right now, in CSS pixels.
 *
 * CSS pixels, not the canvas backing store, because `fitUnitsFor` divides this
 * by `autoFit` computed for the OVERLAY's size — and the overlay is sized in CSS
 * pixels while the model canvas is at device resolution. Mixing the two spaces
 * inflated the ratio by the backing-store factor (1.5x here), so the guide was
 * drawn 1.5x too large and the overflow notice fired on every resize.
 */
function autoFitNow() {
  if (!scene) return 1;
  const r = cv.getBoundingClientRect();
  return autoFit(scene, Math.max(1, r.width), Math.max(1, r.height), elevation) * zoom;
}

/**
 * Take the pin (or refresh it) so that subsequent size changes show as size
 * changes rather than being absorbed by the auto-fit.
 */
/**
 * Take the camera's scale reference, so size changes are visible as size changes.
 *
 * Pinned ONCE per run of size edits, not on every edit. Re-pinning each time
 * compares a size to the one immediately before it, which holds the pixel size
 * constant across a whole drag — measured, 58 -> 80 -> 58 put the silhouette
 * back at 89% of the canvas, i.e. it never shrank at all.
 */
// No backoff. A backoff (0.8 was tried) gives more room to grow, but the piece
// then VISIBLY SHRINKS the instant a size gesture starts — a 81% -> 73% jump
// reads as "it got smaller", which is the complaint this work exists to fix,
// just at the wrong moment. Pinning at the current framing means the first edit
// changes nothing and every later edit shows its growth.
const PIN_BACKOFF = 1.0;


function pinFit(force = false) {
  if (fitPinned && !force) return;
  // Pin slightly BELOW the current framing, so there is room to grow into.
  //
  // The renderer already frames at 90% of the canvas, which leaves one tenth of
  // headroom — a 12% size increase and the piece hits the edge. Backing off to
  // 0.8 at the start of a size gesture is the same trick as shrinking the frame
  // before a crop: without it, the first thing you see when enlarging is the
  // border of the viewport, and the model appears to stop growing while the
  // number keeps climbing.
  fitRef = autoFitNow() * PIN_BACKOFF;
  fitPinned = true;
}

/**
 * How much the scale may be multiplied before the piece leaves the canvas.
 *
 * Measured from the real projected hull rather than assumed: at `fitUnits = 1`
 * the piece fills `frac` of the canvas half-extent on its tighter axis, so the
 * multiplier that fills 98.5% of it is `0.985 / frac`.
 *
 * Recomputed for the CURRENT scene every time, not once per gesture. A cap
 * measured at the size a gesture started from goes stale as the piece grows:
 * scaling up makes it proportionally deeper as well as longer, so the
 * axis that runs out first changes mid-drag — measured, a once-only cap let an
 * 85 mm piece run 15% past the right edge.
 */
function measureFitCap() {
  if (!scene) return 1.2;
  const r = cv.getBoundingClientRect();
  const w = Math.max(1, r.width), h = Math.max(1, r.height);
  const g = screenGuide(scene, [], { width: w, height: h, azimuth, elevation, zoom, panX, panY, fitUnits: 1 });
  if (!g.ok || !g.hull.length) return 1.2;
  let ax = 0, ay = 0;
  for (const q of g.hull) {
    const dx = Math.abs(q.x - w / 2), dy = Math.abs(q.y - h / 2);
    if (dx > ax) ax = dx;
    if (dy > ay) ay = dy;
  }
  const frac = Math.max(ax / (w / 2), ay / (h / 2));
  return frac > 0.02 ? Math.max(1, 0.985 / frac) : 1.2;
}

/**
 * The multiplier that turns the renderer's auto-fit into a pinned scale.
 *
 * `fit = autoFit * zoom * fitUnits`, so `fitRef / autoFit` is exactly "how much
 * bigger than its framed size should this appear" and `fit * fitUnits` is a
 * constant number of pixels per millimetre.
 *
 * Deliberately NOT capped. Capping was the first attempt, and it silently
 * broke the thing it was meant to protect: a canvas that is already 81% full
 * cannot show a 38% larger piece as larger unless it is allowed to leave the
 * frame, so the cap turned "grew" back into "same pixels". Clipping is honest
 * and the overlay says so ("bigger than the frame").
 */
function fitUnitsFor(w, h) {
  if (!fitPinned || !scene) return 1;
  const auto = autoFit(scene, w, h, elevation);
  if (!(auto > 0)) return 1;
  // `fitRef` is CSS px per mm; the renderer works in canvas (backing-store)
  // pixels. Mixing the two scaled the whole thing by the backing ratio —
  // measured, 1.5x on a 2x-downscaled canvas, which drew the piece at 43% of
  // the frame while the overlay believed it was at 81%.
  const r = cv.getBoundingClientRect();
  const pxRatio = Math.max(1, r.width) > 0 ? w / Math.max(1, r.width) : 1;
  return Math.min((fitRef * pxRatio) / auto, measureFitCap());
}

function releaseFit() {
  fitPinned = false;
  fitRef = 1;
}
// Pan is a fraction of the viewport, not a world offset: the renderer re-fits the
// scene to the canvas every frame, so only a normalised value survives a resize.
let panX = 0, panY = 0;
let dirty = true;
let interacting = false;   // true while a slider is being dragged

const cv = $("cv");
const ctx = cv.getContext("2d", { willReadFrequently: true });

/* ---------------------------------------------------------------- theme */

/**
 * The 3D stage is painted by our own rasteriser, so it cannot inherit CSS
 * colours — it has to be TOLD the background. Both themes put their stage
 * colour and ambient level in CSS variables (`--stage`, `--shadow`), which
 * keeps the palette in exactly one place and lets the theme be swapped without
 * touching this file again.
 */
const THEME_KEY = "textplate.theme";
let theme = "dark";
let stageBg = "#0f1116";
let stageShadow = 0.45;

function readStageTokens() {
  const cs = getComputedStyle(document.documentElement);
  stageBg = (cs.getPropertyValue("--stage") || "#0f1116").trim();
  const sh = parseFloat(cs.getPropertyValue("--shadow"));
  stageShadow = Number.isFinite(sh) ? sh : 0.45;
}

/**
 * `explicit` distinguishes "the user picked this" from "we are following the
 * OS". Only an explicit pick is persisted — persisting the OS-derived value
 * would make the app look like the user had chosen, and it would then ignore
 * the OS switching (that is exactly the bug this flag exists to prevent).
 */
function applyTheme(next, explicit = true) {
  theme = next === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  readStageTokens();
  // the canvas background is baked into the pixels, so a real repaint is needed
  if (scene) dirty = true;
  const btn = $("btnTheme");
  if (btn) {
    btn.innerHTML = theme === "dark" ? ICON_SUN : ICON_MOON;
    btn.title = theme === "dark" ? "Switch to light theme (T)" : "Switch to dark theme (T)";
  }
  if (!explicit) return;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* file:// may block */ }
}

const ICON_SUN = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6M5.4 5.4l1.8 1.8M16.8 16.8l1.8 1.8M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 14.4A8.8 8.8 0 0 1 9.6 3.4a8.8 8.8 0 1 0 11 11Z"/></svg>`;

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
  if (saved === "light" || saved === "dark") {
    applyTheme(saved, false);
  } else {
    // follow the OS on first run — that is what "I want a light theme" means
    applyTheme(matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark", false);
  }
  // Only follow the OS while the user has not made an explicit choice.
  try {
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", (e) => {
      let picked = null;
      try { picked = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
      if (picked !== "light" && picked !== "dark") applyTheme(e.matches ? "light" : "dark", false);
    });
  } catch { /* older Safari */ }
  $("btnTheme").onclick = () => applyTheme(theme === "dark" ? "light" : "dark", true);
  addEventListener("keydown", (e) => {
    if (e.key !== "t" && e.key !== "T") return;
    const t = e.target;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;  // don't hijack typing
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    applyTheme(theme === "dark" ? "light" : "dark", true);
  });
}

/* --------------------------------------------------------------- controls */

/** Called by every control: cheap redraw now, throttled rebuild, full rebuild on release. */
function touch(instant = true) {
  if (instant) dirty = true;
  scheduleBuild(interacting);
}

/**
 * Paint the filled portion of a range input.
 *
 * CSS cannot read an input's `value`, so the fraction is handed over as a
 * custom property and the track gradient in the sheet does the drawing. Every
 * path that writes a slider's value has to call this, which is why writing a
 * value goes through `setRange` below rather than assigning `.value`.
 */
const paintRange = (el) => {
  if (!el || el.type !== "range") return;
  const lo = Number(el.min || 0), hi = Number(el.max || 100);
  const v = Number(el.value);
  const f = hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0;
  el.style.setProperty("--p", (f * 100).toFixed(2) + "%");
};

/** Write a slider's value AND repaint its fill, so the two cannot drift. */
const setRange = (el, value) => {
  if (!el) return;
  el.value = value;
  paintRange(el);
};

const bindRange = (id, key, fmt = (v) => v.toFixed(2), scale = 1) => {
  const el = $(id), out = $(id + "v");
  if (out) out.textContent = fmt(cfg[key] * scale);
  setRange(el, cfg[key]);
  el.addEventListener("input", () => {
    cfg[key] = parseFloat(el.value);
    if (out) out.textContent = fmt(cfg[key] * scale);
    paintRange(el);
    interacting = true;
    scheduleBuild(true);
    noteMovement();
  });
  el.addEventListener("change", () => {
    interacting = false;
    scheduleBuild(false, 0);   // full-quality rebuild with hygiene passes
  });
};

const bindCheck = (id, key) => {
  const el = $(id), wrap = $(id + "wrap");
  el.checked = !!cfg[key];
  wrap?.classList.toggle("on", !!cfg[key]);
  el.addEventListener("change", () => {
    cfg[key] = el.checked;
    wrap?.classList.toggle("on", el.checked);
    scheduleBuild(false, 0);
  });
};

const bindSelect = (id, key) => {
  const el = $(id);
  el.value = cfg[key];
  el.addEventListener("change", () => {
    cfg[key] = el.value;
    scheduleBuild(false, 0);
  });
};

/**
 * The filaments actually on the rack: red, white, blue, black.
 *
 * Keeping this a short list instead of a free colour input is the point — a
 * 3MF with a colour you cannot load is a failed print. Each role (plate, text,
 * icon) picks from the same four swatches, which is also what makes the
 * "one extruder per distinct colour" rule in the 3MF writer easy to reason
 * about: at most four slots, and two roles sharing a swatch share a slot.
 */
const FILAMENTS = [
  { name: "red", hex: "#D6202A", dark: true },
  { name: "white", hex: "#FFFFFF", dark: false },
  { name: "blue", hex: "#1B4EA0", dark: true },
  { name: "black", hex: "#1A1A1A", dark: true },
];
const FILAMENT_HEX = FILAMENTS.map((f) => f.hex);

/** Snap an arbitrary colour onto the nearest filament, so an old config or a
 *  Python-made JSON cannot leave a role pointing at a spool that is not there. */
function nearestFilament(hex) {
  const rgb = (h) => {
    const n = parseInt(h.replace("#", "").slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r, g, b] = rgb(hex || "#FFFFFF");
  let best = FILAMENTS[0], bestD = Infinity;
  for (const f of FILAMENTS) {
    const [fr, fg, fb] = rgb(f.hex);
    const d = (r - fr) ** 2 + (g - fg) ** 2 + (b - fb) ** 2;
    if (d < bestD) { bestD = d; best = f; }
  }
  return best.hex;
}

function buildSwatches() {
  for (const row of document.querySelectorAll(".swrow")) {
    const key = row.dataset.role;
    const box = row.querySelector(".sw");
    box.innerHTML = "";
    for (const f of FILAMENTS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swbtn";
      b.dataset.hex = f.hex;
      b.dataset.dark = f.dark ? "1" : "0";
      b.title = f.name;
      b.style.background = f.hex;
      b.addEventListener("click", () => setColor(key, f.hex));
      box.appendChild(b);
    }
  }
  paintSwatches();
}

function paintSwatches() {
  for (const row of document.querySelectorAll(".swrow")) {
    const key = row.dataset.role;
    for (const b of row.querySelectorAll(".swbtn")) {
      b.classList.toggle("on", b.dataset.hex === cfg[key]);
    }
  }
}

function setColor(key, hex) {
  if (cfg[key] === hex) return;
  cfg[key] = hex;
  applyColors();
  paintSwatches();
  dirty = true;
  scheduleBuild(false, 0);   // the 3MF slot table changes with the colours
}

/** Re-colour the existing geometry: no re-meshing is needed for a colour edit. */
function applyColors() {
  if (model) {
    model.parts.forEach((p) => {
      if (p.name === "base" || p.name === "plate_top") p.color = cfg.baseColor;
      if (p.name === "text" || p.name === "text_inlay" || p.name === "inlay") p.color = cfg.textColor;
      if (p.name === "icon" || p.name === "icon_inlay") p.color = cfg.iconColor;
    });
  }
  parts3d = parts3d.map((p) => ({
    ...p,
    color: p.name === "icon" || p.name === "icon_inlay" ? cfg.iconColor
      : (p.name === "text" || p.name === "text_inlay" || p.name === "inlay") ? cfg.textColor : cfg.baseColor,
  }));
  scene = prepareScene(parts3d);
  window.__kgScene = scene;   // test hook: lets a harness re-render at any angle
  window.__kgParts = parts3d;  // test hook: raw parts, to add probe geometry
}

const bindSeg = (id, key) => {
  const wrap = $(id);
  const set = (v, rebuild = true) => {
    cfg[key] = v;
    [...wrap.children].forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    if (rebuild) scheduleBuild(false, 0);
  };
  [...wrap.children].forEach((b) => (b.onclick = () => set(b.dataset.v)));
  set(cfg[key], false);
};

const bindText = (id, key) => {
  const el = $(id);
  el.value = cfg[key];
  el.addEventListener("input", () => {
    cfg[key] = el.value;
    interacting = true;
    scheduleBuild(true);
    noteMovement();
  });
  el.addEventListener("change", () => {
    interacting = false;
    scheduleBuild(false, 0);
  });
  // Enter inside the textarea is a line break (wanted); ⌘/Ctrl+Enter forces a build now.
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      interacting = false;
      scheduleBuild(false, 0);
    }
  });
};

/* ----------------------------------------------------------- emoji picker */

/**
 * The tile grid. Clicking a tile is exactly the same operation as typing into
 * the field: it sets the icon, so there is only one code path to reason about
 * (and one place the model can disagree with what a tile shows).
 *
 * Tiles are inline SVG from baked outlines rather than emoji characters. The
 * platform's colour emoji font would draw 🌈 in full colour while the keychain
 * prints the monochrome Noto Emoji outline — the tile has to be the outline, and
 * then it may as well be the outline the model uses, which is what makes them
 * cheap: no emoji font is loaded until the build needs it.
 */
/**
 * The tiles on offer, and the art for every shape that has ever been on offer.
 *
 * `palette` is what the grid draws; a roll replaces it wholesale. `tileArt` is
 * kept separately so a slot holding a shape from an earlier roll still paints
 * its outline instead of dropping back to a bare emoji character.
 */
let palette = ICON_GROUPS;
const tileArt = new Map();

function buildIconPicker() {
  const wrap = $("iconpick");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (const group of palette) {
    const row = document.createElement("div");
    row.className = "iconrow";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", group.name);
    for (const item of group.items) {
      const b = document.createElement("button");
      b.type = "button";
      b.tabIndex = -1;            // roving: setPickerStop promotes one
      b.dataset.icon = item.icon;
      b.title = item.label;
      b.setAttribute("aria-label", item.label);
      b.setAttribute("aria-pressed", "false");
      tileArt.set(item.icon, item.d);
      // path data is generated from the font, not user input
      b.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${item.d}"/></svg>`;
      b.onclick = () => {
        // A second click on the painted tile clears it, so the common undo does
        // not require moving the pointer to the small × on the other side.
        // Compare the resolved glyph, for the same reason syncIconPick does:
        // the default config stores the alias "heart", not the ♥ the tile holds.
        const on = !!slotOf(iconAim) && sameGlyph(iconText(slotOf(iconAim)), item.icon);
        setIconText(on ? "" : item.icon);
      };
      row.append(b);
    }
    wrap.append(row);
  }
  setPickerStop(null);
  // Arrow keys move inside the grid, so 40 tiles cost ONE tab stop. Without
  // this the picker is more than half the tab stops in the app (40 of 79) and
  // every keyboard user pays for them on the way to the Build buttons. Same
  // roving-tabindex pattern the tabs use, for the same reason.
  wrap.addEventListener("keydown", (e) => {
    const rows = [...wrap.querySelectorAll(".iconrow")]
      .map((r) => [...r.querySelectorAll("button[data-icon]")]);
    const at = rows.findIndex((r) => r.includes(document.activeElement));
    if (at < 0) return;
    const col = rows[at].indexOf(document.activeElement);
    let next = null;
    const step = (dr) => {
      const r = rows[at + dr];
      // Columns can differ between groups once the palette grows, so clamp to
      // the target row rather than assuming every row is 8 wide.
      return r ? r[Math.min(col, r.length - 1)] : null;
    };
    if (e.key === "ArrowRight") next = rows[at][col + 1] || null;
    else if (e.key === "ArrowLeft") next = rows[at][col - 1] || null;
    else if (e.key === "ArrowDown") next = step(1);
    else if (e.key === "ArrowUp") next = step(-1);
    else if (e.key === "Home") next = rows[at][0];
    else if (e.key === "End") next = rows[at][rows[at].length - 1];
    if (!next) return;
    e.preventDefault();
    setPickerStop(next);
    next.focus();
  });
}

/**
 * Make one tile the grid's tab stop; every other is skipped.
 *
 * `null` promotes the first tile, which is right at build time. Later calls
 * pass the painted tile, so tabbing back into the grid lands on what you chose
 * rather than at the top again.
 */
function setPickerStop(btn) {
  const wrap = $("iconpick");
  if (!wrap) return;
  const all = [...wrap.querySelectorAll("button[data-icon]")];
  if (!all.length) return;
  const target = btn && all.includes(btn) ? btn : all[0];
  for (const b of all) b.tabIndex = b === target ? 0 : -1;
}

/**
 * Two emoji spellings the font draws as the same glyph.
 *
 * `☀` and `☀️` differ only by U+FE0F (emoji presentation) and build byte-identical
 * outlines — verified: both are 870 points in 10 rings at 11 mm. Matching on the
 * raw string left the sun tile dark while the sun printed, so the tile is matched
 * on what it DRAWS, which is the whole promise of the grid.
 */
const sameGlyph = (a, b) =>
  a.replace(/[\uFE0E\uFE0F]/g, "") === b.replace(/[\uFE0E\uFE0F]/g, "");

/**
 * Which side the grid is currently writing to.
 *
 * The grid is one set of 40 tiles with four possible destinations, so the
 * destination has to live somewhere. Module-level rather than in `cfg` because
 * it is not part of the design — two configs with the same icons are the same
 * keychain whichever side the picker happened to be aimed at.
 */
let iconAim = "left";

/** The glyph on one side, or "" where the side is empty. */
const slotOf = (side) => iconSlots(cfg)[side] || "";

/** Write one side and rebuild. */
function setSlot(side, value) {
  cfg.icons = cleanIcons({ ...iconSlots(cfg), [side]: value });
  syncIconPick();
  scheduleBuild(false, 0);
}

/**
 * Roll 40 different shapes into the palette.
 *
 * The grid ships with 40 hand-picked, named tiles, and this is the answer to
 * "show me something else": instead of a curated second list to maintain, it
 * draws from the emoji font the model already prints from. Each candidate is
 * shaped, probed and turned into a tile path here, so a rolled tile is the same
 * geometry as a baked one — the only difference is that the initial 40 can be
 * painted before the 0.9 MB face is inflated and these cannot.
 *
 * Filtered three ways: single pictographic codepoints (a roll must not land on a
 * skin-tone modifier or half a ZWJ family), shapes the font can actually draw,
 * and shapes that clear the same 0.45 mm thin-feature probe the baked grid was
 * generated with. The last one is what keeps every tile printable at the
 * default icon size, which is the grid's whole promise.
 */
async function rollPalette() {
  if (!emojiFont) {
    emojiFont = await loadFont(EMOJI_FONT);
    ICONS._font = emojiFont;
  }
  const pool = emojiPool();
  if (!pool.length) return;
  const picked = [];
  const seen = new Set();
  // A bounded number of attempts: the pool is ~1400 and most candidates pass,
  // so this only runs to the end if something is badly wrong. A roll that
  // silently returns 12 tiles would look like a bug, so the loop stops at 40.
  for (let tries = 0; tries < pool.length * 2 && picked.length < 40; tries++) {
    const ch = pool[(Math.random() * pool.length) | 0];
    if (seen.has(ch)) continue;
    seen.add(ch);
    let tile;
    try {
      // Simplified first, then probed: the tile only ever appears at 16 px, and
      // the probe is the expensive half of this loop (Clipper, not shaping). At
      // 0.044 mm the tolerance can only make a marginal shape look thinner than
      // it is, so this rejects a few tiles it could have kept — the direction
      // that keeps the promise that nothing in the grid warns when clicked.
      tile = simplifyPolys(makeIcon(ch, 11, emojiFont), 0.044);
    } catch { continue; }
    if (!offset(tile, -0.225).length) continue;   // would warn the moment it is clicked
    picked.push({ icon: ch, label: ch, d: tilePath(tile) });
  }
  if (picked.length < 8) return;                 // keep the old grid rather than a stub
  palette = [{ name: "Shapes", items: picked }];
  buildIconPicker();
  syncIconPick();
}

/** The pool a roll draws from, enumerated from the emoji font once. */
let poolCache = null;
function emojiPool() {
  if (poolCache) return poolCache;
  const out = [];
  if (emojiFont) {
    for (let i = 0; i < emojiFont.glyphs.length; i++) {
      const g = emojiFont.glyphs.get(i);
      if (g.unicode === undefined || g.unicode < 0x2000) continue;
      const ch = String.fromCodePoint(g.unicode);
      // One pictographic character, nothing else: a combining sequence would
      // draw its parts individually in a tile.
      if (!SINGLE_PICTOGRAPH.test(ch)) continue;
      // Regional indicators (🇦..🇿) are halves of a flag, skin-tone modifiers
      // tint whatever follows them, and the keycap bases (0-9, #, *) are only
      // shapes with a combining mark on top: on their own all three draw as a
      // stray letter or an empty swatch in a tile.
      if (g.unicode >= 0x1f1e6 && g.unicode <= 0x1f1ff) continue;
      if (g.unicode >= 0x1f3fb && g.unicode <= 0x1f3ff) continue;   // skin tones
      if (/^[0-9#*]$/.test(ch)) continue;
      out.push(ch);
    }
  }
  poolCache = out;
  return out;
}
const SINGLE_PICTOGRAPH = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]$/u;

/** Normalised path data for one tile, in the same 0..100 box the baked grid uses. */
function tilePath(polys) {
  const bb = bounds(polys);
  const s = 100 / Math.max(bb.w, bb.h, 1e-9);
  const r1 = (v) => Math.round(v * 10) / 10;
  return flattenGroups(polys)
    .map((ring) => "M" + ring.map(([x, y]) => `${r1((x - bb.x0) * s)} ${r1((bb.y1 - y) * s)}`).join("L") + "Z")
    .join("");
}

/** Draw one side's slot box: glyph or placeholder, name, and the clear button. */
function syncIconSlots() {
  const wrap = $("iconslots");
  if (!wrap) return;
  const slots = iconSlots(cfg);
  // Rebuilding the boxes throws away the node the keyboard was on, so a
  // keyboard user aiming a side would lose their place on every arrow press.
  // Note which box had focus and put it back on the matching one afterwards.
  const hadFocus = wrap.contains(document.activeElement)
    ? document.activeElement.closest(".iconslot")?.dataset.side
    : null;
  wrap.innerHTML = "";
  for (const side of ICON_SIDES) {
    const glyph = iconText(slots[side]);
    const box = document.createElement("div");
    box.className = "iconslot";
    box.dataset.side = side;
    // One tab stop for the row, same roving pattern as the tile grid: the
    // aimed box is where Tab lands and where it lands again on the way back.
    // Four always-tabbable boxes cost four presses to cross on the way to the
    // build buttons, which is how the 40 tiles were a problem before.
    box.tabIndex = side === iconAim ? 0 : -1;
    box.setAttribute("role", "button");
    box.setAttribute("aria-label", `${side} icon${glyph ? `: ${glyph}` : " (empty)"}`
      + (glyph ? ", press Delete to remove" : ""));
    box.classList.toggle("on", !!glyph);
    box.classList.toggle("aim", side === iconAim);
    box.setAttribute("aria-pressed", side === iconAim ? "true" : "false");
    // The tile art for this side, when the picker knows it. A pasted emoji has
    // no baked path, so it is drawn as the character — which is honest about
    // what it is, and the emoji is what the model shapes either way.
    const svg = iconPath(slots[side]);
    const g = document.createElement("div");
    g.className = "glyph";
    if (svg) g.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${svg}"/></svg>`;
    else g.textContent = glyph || "+";
    const nm = document.createElement("div");
    nm.className = "name";
    nm.textContent = side;
    const x = document.createElement("button");
    x.type = "button";
    x.className = "x";
    x.textContent = "×";
    x.title = `Remove the ${side} icon`;
    x.hidden = !glyph;
    x.tabIndex = -1;
    x.onclick = (e) => { e.stopPropagation(); setSlot(side, ""); };
    box.append(g, nm, x);
    const aim = () => { iconAim = side; syncIconSlots(); syncIconPick(); };
    box.onclick = aim;
    // A mouse click must not leave focus on the box it just aimed away from,
    // or the next Tab starts from the old side. Click already focuses in most
    // browsers; this makes that true everywhere.
    box.onmousedown = () => { box.focus(); };
    box.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); aim(); }
      // Delete clears the aimed side. Without it the × in the corner was the
      // only way to remove an icon and it is deliberately out of the tab order
      // (four extra stops to cross), which left a keyboard-only user able to
      // set an icon but never take it off again.
      else if (e.key === "Delete" || e.key === "Backspace") {
        if (!glyph) return;
        e.preventDefault();
        setSlot(side, "");
      }
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const step = e.key === "ArrowRight" ? 1 : -1;
        const from = ICON_SIDES.indexOf(iconAim);
        iconAim = ICON_SIDES[(from + step + ICON_SIDES.length) % ICON_SIDES.length];
        syncIconSlots();
        syncIconPick();
        wrap.querySelector(`[data-side="${iconAim}"]`)?.focus();
      }
    };
    wrap.append(box);
  }
  if (hadFocus) wrap.querySelector(`.iconslot[data-side="${hadFocus}"]`)?.focus();
}

/**
 * The baked path for a glyph, when there is one.
 *
 * The picker's tiles are the authoritative artwork, so the slot boxes reuse them
 * rather than drawing the emoji in the platform font: two shapes for one icon
 * is how a picker starts lying about what will print.
 */
function iconPath(icon) {
  const glyph = iconText(icon);
  if (!glyph) return "";
  for (const [art, d] of tileArt) {
    if (sameGlyph(art, glyph)) return d;
  }
  return "";
}

/**
 * Set the icon from an emoji (a tile, a paste, or the system picker) and keep
 * the field, the clear button and the pressed tile in step with it.
 *
 * The field is the single source of truth: it is what gets typed into, so every
 * other surface paints from it rather than storing the icon twice.
 */
function setIconText(emoji) {
  const field = $("icontext");
  const v = (emoji || "").trim();
  if (field) field.value = v;
  setSlot(iconAim, v);      // writes the aimed side and repaints every surface
}

/** Paint which tile is current, which are used elsewhere, and name the aim. */
function syncIconPick() {
  const wrap = $("iconpick");
  const slots = iconSlots(cfg);
  const aimed = iconText(slots[iconAim]);
  if (wrap) {
    let label = "";
    for (const b of wrap.querySelectorAll("button[data-icon]")) {
      // Compare the RESOLVED glyph, not the stored value: a default or a saved
      // config can name a legacy alias ("heart"), and matching the raw string
      // left the field showing ♥ with no tile painted.
      const on = !!aimed && sameGlyph(b.dataset.icon, aimed);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      // Used on a side that is not the aim. Four slots can hold four shapes, so
      // "the shape in use" has to be shown separately from "the shape here".
      const elsewhere = ICON_SIDES.some((s) => s !== iconAim && sameGlyph(b.dataset.icon, iconText(slots[s])));
      b.classList.toggle("used", elsewhere && !on);
      if (on) { label = b.title; setPickerStop(b); }
    }
    // The name is what makes the grid usable at a glance: the printed shape is
    // a ~3 mm mark on a keychain, and "is that a fox or a cat?" is answered by
    // the word, not by squinting at the outline.
    const name = $("iconname");
    if (name) name.textContent = label || (aimed ? aimed : `— ${iconAim} empty`);
  }
  // The custom-emoji field follows the aim, so pasting replaces what is on the
  // side being aimed at rather than a hidden "current" icon. The label names
  // that side, because a field with no visible destination is a field nobody
  // trusts to put the emoji where they meant.
  const field = $("icontext");
  if (field && document.activeElement !== field) field.value = slots[iconAim] ? iconText(slots[iconAim]) : "";
  const label = $("icontextlabel");
  if (label) {
    const side = iconAim.charAt(0).toUpperCase() + iconAim.slice(1);
    label.textContent = `Custom emoji (${side})`;
  }
  syncIconSlots();
}

/** Set the icon from a pasted emoji.
 *
 * Any emoji the bundled font resolves is accepted — the grid is a shortcut, not
 * a whitelist. The value is deliberately not normalised: an unsupported
 * sequence builds nothing and the model says so, which is more honest than
 * silently dropping part of what was typed.
 */
function setIcon(v) {
  setSlot(iconAim, (v || "").trim());
}

/* -------------------------------------------------------------- size bar */

/**
 * Keep the "scale the hole too" row honest.
 *
 * This was `syncSizeBar`, which also drove the bar's width field and its
 * read-only height/thickness readouts. Those controls are gone (the width is
 * the canvas guide now), but the row still has to grey out when nothing can be
 * scaled, and that was the one part of the old function with no other owner.
 */
function syncSizeControls() {
  $("scaleholerow")?.classList.toggle("off", !(cfg.targetWidth > 0 || cfg.targetH > 0 || cfg.targetZ > 0 || Math.abs(cfg.scale - 1) > 1e-6));
}

/**
 * Set an exact width in mm.
 *
 * 0 means "natural size" — the target is cleared, so the type size slider goes
 * back to being the thing that decides the footprint.
 */
function clearTargetOnManualSize() {
  if (cfg.targetWidth) { cfg.targetWidth = 0; }
}

/**
 * Pin one dimension to an exact value.
 *
 * All three dimensions are measures of the same uniformly scaled piece, so
 * setting ANY of them fixes the object scale and therefore the other two — the
 * aspect ratio is preserved by construction rather than by recomputing it. Which
 * one is being enforced is kept in `cfg.targetAxis`, because after a build the
 * panel has to know which number it may overwrite and which ones it must report
 * as results.
 */
function setTarget(axis, mm) {
  const v = Math.max(0, Math.min(300, Number(mm) || 0));
  const r = v > 0 ? Math.round(v * 10) / 10 : 0;
  cfg.targetAxis = axis;
  cfg.targetWidth = axis === "w" ? r : 0;
  cfg.targetH = axis === "h" ? r : 0;
  cfg.targetZ = axis === "z" ? r : 0;
  interacting = false;
  pinFit();          // a size change is exactly what must stay visible
  sizeGesture = true;
  scheduleBuild(false, 0);
}

/* ----------------------------------------------------------- view helpers */

/**
 * The legend is generated from the parts that actually exist, so it never
 * advertises a colour that is not in the model. Colour-only edits call this
 * directly; it is cheap.
 */
function updateLegend() {
  const wrap = $("legend");
  if (!wrap) return;
  // An empty text field builds a PLACEHOLDER model, so the parts still exist
  // and the legend used to keep advertising filaments for something the bar
  // simultaneously called "no text yet". Hide the whole chip when there is
  // nothing to describe: the plate behind it is empty.
  if (!parts3d.length || emptyModel) { wrap.style.display = "none"; wrap.innerHTML = ""; return; }
  wrap.style.display = "";
  // Group by colour rather than by part: in engraved mode the plate is split
  // into base + rim, and both are the same filament. One legend entry per
  // filament — the same rule the 3MF use for its extruder slots.
  const roles = {
    base: "plate", plate_top: "plate", text: "text", text_inlay: "text",
    inlay: "text", icon: "icon", icon_inlay: "icon",
  };
  const seen = new Map();
  for (const p of parts3d) {
    const role = roles[p.name];
    if (!role) continue;
    const key = role + p.color;
    if (!seen.has(key)) seen.set(key, { role, color: p.color });
  }
  wrap.innerHTML = [...seen.values()]
    .map((e) => `<span><i style="background:${e.color}"></i>${e.role}</span>`)
    .join("");
}

/** Rows that the current mode makes meaningless are dimmed, not silently ignored. */
function syncDependentRows() {
  const mOn = !!cfg.magnet;
  ["magnetDiameter", "magnetDepth", "magnetSpacing", "magnetCount"].forEach((id) => {
    $(id)?.closest(".row")?.classList.toggle("off", !mOn);
  });
}

const reveal = () => $("hint")?.classList.add("gone");

function updateModeHint() {
  const hints = {
    raised: "Raised text on a coloured plate — 2 filaments, no supports.",
    engraved: "Text carved into the plate and filled flush with the text colour — 2 filaments.",
  };
  $("modehint").textContent = hints[cfg.mode] || "";

  // Only dim a row when the value genuinely has no effect in this mode — an
  // enabled-but-ignored control is worse than no control at all.
  //   raised   → relief height is the text height above the plate
  //   engraved → the same field is the carve depth
  const engraved = cfg.mode === "engraved";
  const dim = (el, off) => {
    if (!el) return;
    el.classList.toggle("off", !!off);
    el.style.opacity = "";
    el.style.pointerEvents = "";
  };
  dim($("inlaywrap"), !engraved);
  const label = $("raiseRow").querySelector("span");
  if (label && label.firstChild) {
    label.firstChild.textContent = engraved ? "Engrave depth " : "Relief height ";
  }
}

/**
 * Populate the font picker from the bundled font map.
 *
 * The picker used to be a hand-written <option> list in the markup, separate
 * from the font map the loader actually uses. Adding a font meant
 * editing both, and forgetting left the font bundled but unreachable.
 */
/**
 * Font names available as text faces, in picker order.
 */
const textFontNames = () => Object.keys(fontUrls).filter((n) => n !== EMOJI_FONT);

function buildFontList() {
  const list = $("fontlist");
  list.innerHTML = "";
  for (const name of textFontNames()) {
    const b = document.createElement("button");
    b.type = "button";
    b.role = "option";
    b.dataset.v = name;
    b.setAttribute("aria-selected", name === cfg.font ? "true" : "false");
    b.textContent = FONT_LABELS[name] || name;
    // The whole point: each row is a sample, not a word to guess from.
    b.style.fontFamily = `kg-${name}, ui-sans-serif`;
    b.onclick = () => { setFont(name); closeFontList(); };
    list.append(b);
  }
  paintFontLabel();
  // After the first paint: these faces are only needed to draw the list, and
  // inflating 2.4 MB of outlines must not delay the preview.
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    await installFontFaces();
    paintFontLabel();
  }));
}

function setFont(name) {
  if (!Object.prototype.hasOwnProperty.call(fontUrls, name)) return;
  cfg.font = name;
  for (const b of $("fontlist").children) {
    b.setAttribute("aria-selected", b.dataset.v === name ? "true" : "false");
  }
  paintFontLabel();
  scheduleBuild(false, 0);
}

function paintFontLabel() {
  const label = $("fontbtnlabel");
  const btn = $("fontbtn");
  if (!label || !btn) return;
  const name = cfg.font;
  label.textContent = FONT_LABELS[name] || name || "Font";
  // The closed control is a sample too — that is the only place the face is
  // visible without opening anything.
  btn.style.fontFamily = Object.prototype.hasOwnProperty.call(fontUrls, name) && name !== EMOJI_FONT
    ? `kg-${name}, ui-sans-serif` : "";
}

/* ---- listbox behaviour: same keyboard contract as a native <select> ------ */

let fontFocus = -1;
let typeahead = "";
let typeaheadTimer = 0;

function openFontList() {
  const list = $("fontlist");
  if (!list.hidden) return;
  fontFocus = Math.max(0, textFontNames().indexOf(cfg.font));
  list.hidden = false;
  $("fontbtn").setAttribute("aria-expanded", "true");
  syncFontFocus();
  document.addEventListener("pointerdown", onFontOutside, true);
}

function closeFontList() {
  const list = $("fontlist");
  if (list.hidden) return;
  list.hidden = true;
  $("fontbtn").setAttribute("aria-expanded", "false");
  fontFocus = -1;
  document.removeEventListener("pointerdown", onFontOutside, true);
  $("fontbtn").focus();
}

function onFontOutside(e) {
  if (!e.target.closest(".fontpick")) closeFontList();
}

function syncFontFocus() {
  const items = [...$("fontlist").children];
  items.forEach((b, i) => b.classList.toggle("focus", i === fontFocus));
  const cur = items[fontFocus];
  if (!cur) return;
  // Scroll the focused row into view only when it is off-screen, so the list
  // does not jump on every arrow press.
  const lr = $("fontlist").getBoundingClientRect();
  const cr = cur.getBoundingClientRect();
  if (cr.top < lr.top) $("fontlist").scrollTop -= lr.top - cr.top;
  else if (cr.bottom > lr.bottom) $("fontlist").scrollTop += cr.bottom - lr.bottom;
}


/**
 * Expose every bundled face to CSS under a private family name.
 *
 * The inlined data URLs are RAW-DEFLATED (a `;deflate` marker) so CSS url()
 * cannot consume them — only `decodeFontUrl` can. So the bytes are inflated
 * here and handed to CSS through the FontFace API, which also means the bundle
 * still carries exactly one copy of each font rather than a compressed one for
 * the loader and an uncompressed one for CSS.
 *
 * Deferred and non-blocking: this is only needed to paint the font picker's
 * option text, so it must not delay the first build or the preview.
 */
let fontFacesInstalled = false;
async function installFontFaces() {
  if (fontFacesInstalled) return;
  fontFacesInstalled = true;
  for (const [name, url] of Object.entries(fontUrls)) {
    if (name === EMOJI_FONT) continue;
    try {
      const bytes = decodeFontUrl(url);
      // The standalone page carries each face as a deflated data URL; the
      // hosted one points at a file, and FontFace takes that URL as its source.
      const source = bytes
        ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        : `url("${url}")`;
      const face = new FontFace(`kg-${name}`, source);
      await face.load();
      document.fonts.add(face);
    } catch { /* a face that will not load just falls back in the picker */ }
  }
}

const initUI = () => {
  initTheme();
  bindText("text", "text");
  // Offer the example only once it is gone: a permanent "reset" reads as a
  // destructive button when nothing has been changed.
  const syncTextReset = () => {
    const el = $("textreset");
    if (el) el.hidden = $("text").value === DEFAULTS.text;
  };
  $("text").addEventListener("input", syncTextReset);
  syncTextReset();
  $("textreset").addEventListener("click", () => {
    const ta = $("text");
    ta.value = DEFAULTS.text;
    cfg.text = ta.value;
    ta.focus();
    interacting = false;
    syncTextReset();
    scheduleBuild(false, 0);
  });
  buildFontList();
  $("fontbtn").addEventListener("click", () => {
    if ($("fontlist").hidden) openFontList(); else closeFontList();
  });
  $("fontbtn").addEventListener("keydown", (e) => {
    const n = textFontNames().length;
    const list = $("fontlist");
    if (e.key === "Escape") { if (!list.hidden) { e.preventDefault(); closeFontList(); } return; }
    const open = () => { if (list.hidden) openFontList(); };
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); open();
      const d = e.key === "ArrowDown" ? 1 : -1;
      fontFocus = (fontFocus + d + n) % n;
      syncFontFocus();
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault(); open();
      fontFocus = e.key === "Home" ? 0 : n - 1;
      syncFontFocus();
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && !list.hidden) {
      e.preventDefault();
      const name = textFontNames()[fontFocus];
      if (name) { setFont(name); closeFontList(); }
      return;
    }
    // Type-ahead: jump to the first face whose label starts with the typed run.
    if (e.key.length === 1 && /[a-z0-9 ]/i.test(e.key)) {
      open();
      typeahead += e.key.toLowerCase();
      clearTimeout(typeaheadTimer);
      typeaheadTimer = setTimeout(() => { typeahead = ""; }, 700);
      const names = textFontNames();
      const hit = names.find((nm) => (FONT_LABELS[nm] || nm).toLowerCase().startsWith(typeahead));
      if (hit) { fontFocus = names.indexOf(hit); syncFontFocus(); }
    }
  });
  // "Scale the hole too" only means something when the piece can be scaled.
  const scaling = () => cfg.targetWidth > 0 || cfg.targetH > 0 || cfg.targetZ > 0 || Math.abs(cfg.scale - 1) > 1e-6;
  const syncScaleHole = () => {
    const row = $("scaleholerow");
    if (row) row.classList.toggle("off", !scaling());
  };
  $("scaleHole").checked = !!cfg.scaleHole;
  $("scaleHole").addEventListener("change", (e) => {
    cfg.scaleHole = e.target.checked;
    interacting = false;
    scheduleBuild(false, 0);
    syncScaleHole();
  });
  syncScaleHole();

  // ⌥← / ⌥→ anywhere outside a text field: whole-millimetre tuning of the
  // print width. This outlived the − / + buttons it used to mirror, because it
  // is the one way to hit an exact round size without aiming at a 6 px grip.
  addEventListener("keydown", (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    e.preventDefault();
    setTarget("w", Math.round(model.info.plateW) + (e.key === "ArrowLeft" ? -1 : 1));
  });

  bindRange("sizeLine1", "sizeLine1", (v) => v.toFixed(2) + " mm");
  // The type-size slider and the width target are two handles on the same
  // number. Moving the slider is the more specific gesture, so it WINS: the
  // width target is cleared, and the canvas guide then reports the measured
  // result. Leaving both set means the slider silently does nothing, which is
  // worse than one of them letting go.
  $("sizeLine1").addEventListener("input", clearTargetOnManualSize);
  $("sizeLine2").addEventListener("input", clearTargetOnManualSize);
  bindRange("sizeLine2", "sizeLine2", (v) => v.toFixed(2) + " mm");
  bindRange("lineGap", "lineGap", (v) => v.toFixed(1) + " mm");
  bindRange("letterSpacing", "letterSpacing", (v) => v.toFixed(2) + " mm");
  bindSeg("align", "align");
  bindCheck("uppercase", "uppercase");

  // The tiles, the four slots and the emoji field are three views of
  // one thing: `cfg.icons`. A tile sets the aimed side, a slot's × clears one
  // side, and the field writes whichever side is aimed at.
  const iconText_ = $("icontext");
  // Start aimed at the first side that holds something, so the grid opens on
  // the shape the keychain actually prints. A legacy save with its icon on top
  // would otherwise open aimed at an empty left side, with no tile lit.
  iconAim = ICON_SIDES.find((s) => iconSlots(cfg)[s]) || "left";
  buildIconPicker();
  const shuffleButton = $("btnShuffle");
  if (shuffleButton) {
    shuffleButton.onclick = () => {
      // Synchronous work behind an explicit press: the grid repaints when it is
      // done, and the busy flag is what tells a screen reader it happened.
      if (shuffleButton.dataset.busy) return;
      shuffleButton.dataset.busy = "1";
      rollPalette().finally(() => { delete shuffleButton.dataset.busy; });
    };
  }
  if (iconText_) {
    // The field edits whichever side is aimed at, so it is repainted by
    // syncIconPick rather than seeded once here.
    iconText_.addEventListener("input", () => {
      setIcon(iconText_.value);
    });
    // `change` is what runs the full build with the thin-stroke probes.
    iconText_.addEventListener("change", () => { interacting = false; scheduleBuild(false, 0); });
  }
  syncIconPick();
  bindRange("iconSize", "iconSize", (v) => v.toFixed(1) + " mm");

  bindSeg("mode", "mode");
  bindRange("outline", "outline", (v) => v.toFixed(1) + " mm");
  bindRange("baseHeight", "baseHeight", (v) => v.toFixed(1) + " mm");
  bindRange("raiseHeight", "raiseHeight", (v) => v.toFixed(1) + " mm");
  bindCheck("inlay", "inlay");
  bindRange("maxWidth", "maxWidth", (v) => (v ? v.toFixed(0) + " mm" : "off"));
  // snap any non-filament colour (old config, imported JSON) onto the rack
  for (const key of ["baseColor", "textColor", "iconColor"]) {
    cfg[key] = nearestFilament(cfg[key]);
  }
  buildSwatches();

  bindCheck("ring", "ring");
  bindSelect("ringStyle", "ringStyle");
  bindSelect("ringSide", "ringSide");
  bindRange("ringHole", "ringHole", (v) => v.toFixed(2) + " mm");
  bindRange("ringWall", "ringWall", (v) => v.toFixed(2) + " mm");
  bindCheck("magnet", "magnet");
  $("magnet").addEventListener("change", syncDependentRows);
  bindRange("magnetDiameter", "magnetDiameter", (v) => v.toFixed(1) + " mm");
  bindRange("magnetDepth", "magnetDepth", (v) => v.toFixed(1) + " mm");
  bindRange("magnetSpacing", "magnetSpacing", (v) => v.toFixed(0) + " mm");
  const mc = $("magnetCount");
  mc.value = cfg.magnetCount;
  mc.addEventListener("input", () => { cfg.magnetCount = parseInt(mc.value || "1", 10); scheduleBuild(true); });
  mc.addEventListener("change", () => scheduleBuild(false, 0));

  // Sections fold and the choice sticks. Nothing else decides what is visible.
  applyFolds();

  $("btn3mf").onclick = () => download("3mf");
  $("btnStl").onclick = () => download("stl");
  $("btnObj").onclick = () => download("obj");
  $("btnCfgSave").onclick = saveCfg;
  $("btnCfgLoad").onclick = () => $("cfgFile").click();
  $("cfgFile").addEventListener("change", (e) => loadCfg(e.target.files && e.target.files[0]));
  $("btnShare").onclick = openShare;
  $("shareCopy").onclick = copyShareLink;
  $("shareDone").onclick = () => $("shareDlg").close();
  $("shareSend").onclick = () => {
    navigator.share({ title: "TextPlate", url: $("shareLink").value }).catch(() => {});
  };
  $("sharePng").onclick = () => {
    const cv = $("shareQr");
    if (!cv.width) return;
    cv.toBlob((blob) => { if (blob) saveBlob(blob, "textplate-share.png"); }, "image/png");
  };
  $("shareLink").addEventListener("focus", (e) => e.target.select());
  // Clicking the dimmed area closes the sheet. Comparing against the dialog
  // itself would also fire on its own padding, so the box decides.
  $("shareDlg").addEventListener("click", (e) => {
    const dlg = e.currentTarget;
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
  });

  updateModeHint();
  $("mode").addEventListener("click", updateModeHint);
  syncDependentRows();
  updateLegend();
};

/* --------------------------------------------------------------- pipeline */

let buildTimer = null;
let lastBuildAt = 0;
let lastBuildMs = 200;       // measured, used to size the drag interval
const DRAG_INTERVAL_MIN = 130;

/**
 * THROTTLE, not debounce.
 *
 * Debounce would wait for the user to stop and give no live feedback at all
 * (measured: one rebuild per one-second drag). Throttle instead: build right
 * away if the previous build is old enough, otherwise queue exactly one
 * trailing build. Identity-plus-trailing keeps the control responsive while
 * still bounding the work to ~8 builds/second.
 */
function scheduleBuild(during = false, delay = null) {
  const now = performance.now();
  if (delay === 0) {            // explicit "do it now" (commit events)
    clearTimeout(buildTimer);
    buildTimer = setTimeout(doBuild, 0);
    return;
  }
  // While dragging, leave the main thread idle for at least as long as the
  // build occupied it. A fixed interval that is faster than the build itself
  // saturates the thread and the control starts to feel stuck rather than
  // responsive — the interval has to be proportional to the measured cost.
  const dragGap = Math.max(DRAG_INTERVAL_MIN, Math.round(lastBuildMs * 1.4));
  const gap = delay !== null ? delay : during === false ? 40 : dragGap;
  const since = now - lastBuildAt;
  if (since >= gap) {
    clearTimeout(buildTimer);
    buildTimer = setTimeout(doBuild, 0);
    return;
  }
  clearTimeout(buildTimer);
  buildTimer = setTimeout(doBuild, gap - since);
}

let building = false, buildAgain = false;
/** True while the model on screen is the "no text yet" placeholder. */
let emptyModel = false;

/**
 * Say on the canvas that a build failed.
 *
 * The status line that used to report parts, triangles and milliseconds is
 * gone: it was a build log sitting on top of the thing you are looking at, and
 * the numbers change nothing about what you do next. The one line from it that
 * mattered — "this did not build" — goes to the warning box, which is already
 * where the canvas explains itself. Text is set with textContent because a
 * message can quote what the user typed (a bad icon, a font name).
 */
function reportError(err) {
  const wb = $("warnbox");
  if (!wb) { console.error(err); return; }
  const line = document.createElement("div");
  line.textContent = "⚠️ " + (err && err.message ? err.message : String(err));
  wb.classList.remove("calm");
  wb.replaceChildren(line);
  wb.style.display = "block";
}

async function doBuild() {
  if (building) { buildAgain = true; return; }
  building = true;
  lastBuildAt = performance.now();
  cv.classList.add("busy");
  const t0 = performance.now();
  const fast = interacting;
  // A change of TEXT or FONT changes the silhouette, and a pinned scale would
  // then crop the new text or leave it tiny in the middle. Only resizing keeps
  // the pin (dragging a grip re-pins it anyway).
  const shapeKey = JSON.stringify([cfg.text, cfg.font, iconSlots(cfg), cfg.mode,
    cfg.ring, cfg.ringStyle, cfg.ringSide, cfg.magnet]);
  if (!interacting && shapeKey !== lastShapeKey) {
    lastShapeKey = shapeKey;
    if (!sizeGesture) releaseFit();
  }
  try {
    const wanted = cfg.font;
    font = fontCache.get(wanted) || await loadFont(wanted);
    // Lazily pull in the emoji face the first time the text needs it, so the
    // ~0.9 MB inflate + parse does not tax a plain-lettering session.
    // The icon is an emoji now, so the emoji font is needed for it as well.
    if (!emojiFont && (hasEmoji(cfg.text) || hasIcons(cfg))) {
      emojiFont = await loadFont(EMOJI_FONT);
      ICONS._font = emojiFont;
    }
    // An empty text field is a normal state while the user is retyping, not an
    // error. Freezing the previous model was worse than useless: "Generate 3MF"
    // would then export geometry that is not what the panel describes.
    const hasText = !!(cfg.text ?? "").trim();
    model = hasText
      ? buildModel(cfg, font, { fast, emojiFont })
      : buildModel({ ...cfg, text: PLACEHOLDER_TEXT }, font, { fast, emojiFont });
    emptyModel = !hasText;
    // reuse mesh objects when the geometry did not change shape-wise: cheap
    // compared to re-extruding, but skip it entirely on colour-only updates.
    parts3d = model.parts.map((p) => ({
      name: p.name,
      color: p.color,
      mesh: extrudePart(p),
    }));
    scene = prepareScene(parts3d);
    // test hooks: let a harness re-render the live scene at arbitrary angles
    window.__kgScene = scene;
    window.__kgParts = parts3d;
    window.__kgFonts = { font, emojiFont };
    sizeGesture = false;
    const ms = Math.round(performance.now() - t0);
    lastBuildMs = ms;
    const warn = model.warnings;   // an ARRAY; `.length` is used by the legend dot
    const nWarn = warn.length;
    syncSizeControls();
  // The type size shown must be the size BUILT. In object mode the piece is
  // scaled through its millimetre inputs, so `cfg.sizeLine1` is the input, not
  // the result — displaying it at 40 mm width claimed "8.00 mm" for 5.5 mm type.
  {
    const out = $("sizeLine1v");
    if (out) {
      const eff = model.info.effSize1 ?? cfg.sizeLine1;
      const scaled = Math.abs((model.info.objScale ?? 1) - 1) > 1e-6;
      out.textContent = eff.toFixed(2) + " mm";
      // Keep the thumb honest too. Leaving it at the unscaled input is how a
      // control ends up pointing at a value the model does not have.
      const slider = $("sizeLine1");
      if (scaled && document.activeElement !== slider) setRange(slider, String(eff));
      out.title = scaled
        ? `type is ${cfg.sizeLine1.toFixed(2)} mm x ${model.info.objScale} object scale`
        : "";
    }
  }
    // A placeholder build still produces a real keychain, so the canvas shows
    // one. Fading it is what makes it read as a ghost of a design to aim at
    // rather than as the user's piece.
    document.querySelector(".viewwrap")?.classList.toggle("empty", emptyModel);
    // Export needs something to export. Disabling the buttons says so up front;
    // a button that looks live and silently does nothing reads as broken.
    for (const id of ["btn3mf", "btnStl", "btnObj"]) {
      const b = $(id);
      if (b) b.disabled = emptyModel;
    }
    // Two different things were sharing one yellow box: real problems ("this
    // will not print") and plain facts ("a pocket was cut here"). The facts get
    // their own quiet style, because a warning colour on a normal magnet
    // keychain trains the user to ignore the box entirely.
    const wb = $("warnbox");
    const notes = model.notes || [];
    if (nWarn || notes.length) {
      wb.style.display = "block";
      // Neutral when everything in the box is just information; amber only when
      // something will actually print wrong.
      wb.classList.toggle("calm", !nWarn);
      wb.innerHTML = warn.map((w) => `<div>⚠️ ${w}</div>`).join("")
        + notes.map((n) => `<div class="note">${n}</div>`).join("");
    } else {
      wb.style.display = "none";
    }
    updateLegend();
    persistCfg(cfg);
    dirty = true;
  } catch (err) {
    console.error(err);
    reportError(err);
  } finally {
    building = false;
    cv.classList.remove("busy");
    if (buildAgain) { buildAgain = false; scheduleBuild(false, 0); }
  }
}

/* ------------------------------------------------------------------- view */

let dragging = false, lastX = 0, lastY = 0, sharpeningTimer = null;
let panning = false;      // right-button drag (or two-finger scroll) moves the view

// Panning is stored normalised (fraction of the viewport), so it has to be
// divided by the canvas size in CSS pixels. That makes the drag 1:1 — the model
// keeps up with the pointer regardless of window size — instead of a fixed
// factor that would drift as the window resizes.

cv.addEventListener("contextmenu", (e) => e.preventDefault());

cv.addEventListener("pointerdown", (e) => {
  // A grip wins over the camera: it is a small target the user aimed at
  // deliberately, and orbiting when you meant to resize is the worse mistake.
  if (e.button === 0 && gripAt(e.clientX, e.clientY)) {
    beginSizeDrag(e);
    reveal();
    return;
  }
  // Touch: a second finger turns the gesture into pan + pinch. Tracked here so
  // the first finger's orbit can be cancelled before it moves anything.
  if (e.pointerType === "touch") {
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPts.size === 2) {
      beginPinch();
      reveal();
      return;
    }
  }
  // Right button (2) or middle (1) pans. Left (0) orbits — the behaviour people
  // already have in their fingers.
  panning = e.button === 2 || e.button === 1;
  dragging = !panning;
  lastX = e.clientX; lastY = e.clientY;
  cv.classList.add(panning ? "pan" : "drag");
  cv.setPointerCapture(e.pointerId);
  workEma = 8;              // a fresh drag starts from a neutral estimate
  reveal();
});
cv.addEventListener("pointerup", (e) => {
  if (e.pointerType === "touch") {
    touchPts.delete(e.pointerId);
    // Lifting one finger ends the pinch. The finger still down does NOT start
    // orbiting: the model would jump by however far that finger travelled
    // during the pinch, which reads as a glitch rather than a gesture.
    if (pinch && touchPts.size < 2) { pinch = null; dragging = false; cv.classList.remove("drag"); }
  }
  if (sizeDragging) { endSizeDrag(e); dragging = false; panning = false; return; }
  dragging = false; panning = false;
  cv.classList.remove("drag", "pan");
  try { cv.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  sharpeningTimer = setTimeout(() => { if (quality !== 1) { quality = 1; dirty = true; } }, 90);
});
cv.addEventListener("pointercancel", (e) => {
  if (e && e.pointerType === "touch") { touchPts.delete(e.pointerId); pinch = null; }
  if (sizeDragging) { endSizeDrag({ pointerId: -1 }); }
  dragging = false; panning = false; cv.classList.remove("drag", "pan", "pinch");
});
cv.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" && touchPts.has(e.pointerId)) {
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touchPts.size >= 2) { movePinch(); return; }
  }
  if (sizeDragging) { moveSizeDrag(e); return; }
  if (!dragging && !panning) {
    // hover feedback on the grips, so they are discoverable before a click
    cv.classList.toggle("pinch", !!gripAt(e.clientX, e.clientY));
  }
  if (panning) {
    // The model follows the pointer. Signs were measured, not assumed: screen X
    // is not flipped, but screen Y is (`ay = (my - py) * fit + oy`), so the
    // renderer maps `my` back up via `my -= panY * H / fit`. Net effect: +panX
    // moves the piece RIGHT, +panY moves it UP, hence `-dy` for "drag down,
    // model goes down".
    panX += (e.clientX - lastX) / Math.max(1, cv.clientWidth);
    panY -= (e.clientY - lastY) / Math.max(1, cv.clientHeight);
    lastX = e.clientX; lastY = e.clientY;
    noteMovement();
    return;
  }
  if (!dragging) return;
  // Both axes are subtractive: the model follows the pointer.
  //
  // `right = [cos az, sin az, 0]`, so INCREASING azimuth swings world +X toward
  // the camera axis and a point on the right of the model slides left on
  // screen — the opposite of the drag. Screen X is not flipped in the
  // projection (the `my - py` flip below handles Y only), which is why only the
  // horizontal axis felt reversed. Hence `-dx`. Vertical already reads
  // correctly because `oy` is flipped: dragging down tips the top face toward
  // the viewer, which is the usual orbit convention.
  azimuth -= (e.clientX - lastX) * 0.4;
  elevation = Math.max(-30, Math.min(90, elevation + (e.clientY - lastY) * 0.3));
  lastX = e.clientX; lastY = e.clientY;
  noteMovement();
});
cv.addEventListener("wheel", (e) => {
  e.preventDefault();
  reveal();
  // Shift+wheel pans for trackpad users, who have no right button; the deltaY
  // also carries the horizontal axis on a trackpad's two-finger scroll.
  if (e.shiftKey) {
    // Scrolling is not dragging: the convention for a scroll surface is that
    // wheel-down moves the CONTENT up, so these signs are the opposite of the
    // pointer-drag ones above (which make the model follow the pointer).
    const dX = e.deltaX || e.deltaZ || 0;
    panX -= dX / Math.max(1, cv.clientWidth);
    panY += e.deltaY / Math.max(1, cv.clientHeight);
  } else {
    zoom = Math.max(0.3, Math.min(6, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
  }
  noteMovement();
}, { passive: false });

// pinch zoom and two-finger pan on touch. Trackpads get the same thing as a
// wheel gesture, but a finger has no wheel: without this the only way to zoom
// on a phone is nothing at all, and panning needs a right button.
const touchPts = new Map();
let pinch = null;   // { dist, cx, cy } from the previous frame of the gesture

function pinchState() {
  const [a, b] = [...touchPts.values()];
  return {
    dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    cx: (a.x + b.x) / 2,
    cy: (a.y + b.y) / 2,
  };
}

function beginPinch() {
  // Cancel whatever the first finger had already started; the two-finger
  // gesture owns the camera from here.
  dragging = false; panning = false;
  cv.classList.remove("drag", "pan");
  pinch = pinchState();
  workEma = 8;
}

function movePinch() {
  const now = pinchState();
  if (!pinch) { pinch = now; return; }
  // Zoom by the ratio of finger separation, pan by the midpoint travel. Both at
  // once, because a pinch almost always drifts: doing only the zoom makes the
  // model slide out from under the fingers doing it.
  zoom = Math.max(0.3, Math.min(6, zoom * (now.dist / pinch.dist)));
  panX += (now.cx - pinch.cx) / Math.max(1, cv.clientWidth);
  panY -= (now.cy - pinch.cy) / Math.max(1, cv.clientHeight);
  pinch = now;
  noteMovement();
}

/**
 * Open the inline editor for one dimension, positioned over its chip.
 *
 * Double-clicking a dimension is the direct way to say "make it exactly this",
 * and it is the same gesture as double-clicking to reset the view — so the reset
 * moved to the empty part of the stage. Priority goes to the number, because a
 * chip is a label you are aiming at and empty space is not.
 */
function openDimEditor(axis, at) {
  const box = $("dimedit"), input = $("diminput");
  if (!box || !input) return;
  const r = cv.getBoundingClientRect();
  const px = at ? at.x : lastGuide ? lastGuide.w / 2 : r.width / 2;
  const py = at ? at.y : lastGuide ? lastGuide.h / 2 : r.height / 2;
  const cur = axis === "h" ? model.info.plateH
    : axis === "z" ? model.info.maxZ
    : model.info.plateW;
  editingAxis = axis;
  input.value = cur.toFixed(1);
  box.hidden = false;
  // measure after unhiding: the element has no width while hidden
  const bw = box.offsetWidth || 100;
  box.style.left = Math.min(Math.max(px - bw / 2, 4), r.width - bw - 4) + "px";
  box.style.top = Math.min(Math.max(py - 32, 4), r.height - 30) + "px";
  input.focus();
  input.select();
}
let editingAxis = null;

function closeDimEditor(commit) {
  const box = $("dimedit"), input = $("diminput");
  if (!box || box.hidden) return;
  box.hidden = true;
  const axis = editingAxis;
  editingAxis = null;
  if (!commit || !axis) return;
  const v = Number(input.value);
  if (!(v > 0)) return;
  setTarget(axis, v);
}

// The <form> that used to wrap the dimension input is gone: a lone text-ish
// input inside a form is what password managers read as a username field, so
// the strip they draw landed on top of the number on iPhone. There is nothing
// to submit, so Enter is handled directly instead of via a submit event.
$("diminput").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); closeDimEditor(false); }
  else if (e.key === "Enter") { e.preventDefault(); closeDimEditor(true); }
});
$("diminput").addEventListener("blur", () => closeDimEditor(true));

cv.addEventListener("dblclick", (e) => {
  // A double-click ON a dimension number edits it; on empty stage it resets the
  // view, as before.
  const r = cv.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bestD = 16;
  for (const d of dimHit) {
    const dd = Math.hypot(d.x - x, d.y - y);
    if (dd < bestD) { bestD = dd; best = d; }
  }
  if (best) { openDimEditor(best.axis, best); return; }
  azimuth = 20; elevation = 26; zoom = 1; panX = 0; panY = 0;
  releaseFit();
  dirty = true;
});

/**
 * Resolution policy — the second half of the lag fix.
 *
 * Cost is proportional to pixels, and every frame here is a software
 * rasteriser. While the user is moving something (orbit, pan, slider) we draw
 * at a reduced backing-store scale; the CSS stretches it, so the model still
 * tracks the pointer exactly, just slightly soft. ~250 ms after the last
 * movement we repaint once at full resolution. Nothing else changes.
 */
/**
 * Pixel budgets, not scales.
 *
 * Measured cost of this software rasteriser on a mid-size model, by backing
 * store: 1794x1347 = 57 ms, 1196x898 = 29, 898x674 = 14, 741x557 = 11. Only at
 * ~0.6 M pixels does a frame fit in 16 ms, so the drag path aims for that and
 * the resting path for full resolution. A fixed 0.62 multiplier was wrong in
 * both directions: too coarse on a small window, far too coarse to be fast on
 * a large one.
 */
const REST_PIXELS = 2.6e6;
const MAX_DPR = 1.5;
const MIN_MOVE_PIXELS = 240e3;
const MAX_MOVE_PIXELS = 1.6e6;

/**
 * The drag budget is ADAPTIVE, because the right number is machine-dependent.
 *
 * Rasterising cost tracks the backing store, but the frame also pays to
 * composite the canvas at its displayed size — on a software-composited
 * renderer that second term dominated everything (a 909x682 raster measured
 * 14 ms of drawing and a 32 ms frame, the missing 18 ms being the upscale to
 * 2392x1796 device pixels). On a GPU-composited browser the same blit is
 * nearly free and the raster is the whole story. Rather than bake in a
 * constant that is wrong on one of them, measure the real frame time and walk
 * the budget toward 60 fps.
 */
let movePixels = 520e3;   // start cheap; adaptMoveBudget grows it if there is room
let workEma = 8;
let quality = 1;
let settleTimer = null;

/**
 * Adapt on the WORK each frame costs, not on the frame interval. Against vsync
 * the interval is pinned at 16.7 ms even when the frame is nearly free, so an
 * "if the frame was quick, allow more pixels" test can never fire and the
 * budget ratchets to its floor and stays there (observed: it fell to 588x442
 * and stopped, which looks soft for no reason).
 */
function adaptMoveBudget(workMs) {
  if (quality >= 1) return;                 // only while moving
  workEma += (workMs - workEma) * 0.3;
  // Aim the raster at ~12 ms of a 16.7 ms frame: the rest goes to compositing
  // and the event handlers. The plate covers most of the viewport, so this
  // renderer is fill-bound rather than triangle-bound — 240 kpx costs 7 ms and
  // 430 kpx costs 13 ms however few triangles the mesh has — and the pixel
  // budget is the only dial that matters.
  if (workEma > 13.5) movePixels = Math.max(MIN_MOVE_PIXELS, movePixels * 0.9);
  else if (workEma < 11) movePixels = Math.min(MAX_MOVE_PIXELS, movePixels * 1.06);
}

function noteMovement() {
  // ALWAYS mark the frame dirty: the caller just changed the camera or the
  // model, so this is the only place that knows a repaint is owed. Gating it on
  // `quality` changing meant a 50-move drag painted twice — the model jumped
  // once and then sat still until the settle timer three hundred ms later.
  quality = 0.5;   // any value < 1 selects the MOVE_PIXELS budget
  dirty = true;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settle, 250);
}

function settle() {
  // Never sharpen while the interaction is still live. A 250 ms pause between
  // pointer moves used to fire a full-resolution repaint with the button still
  // down — a 50 ms stall in the middle of a drag is precisely what reads as
  // "lagging". Wait for the gesture to actually end.
  if (dragging) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, 250);
    return;
  }
  if (quality !== 1) { quality = 1; dirty = true; }
}

function resizeCanvas() {
  const r = cv.getBoundingClientRect();
  if (!r.width || !r.height) return;
  // `quality` only SELECTS a budget — it must not also scale the cap, or the
  // two multiply and the drag path lands at a quarter of the intended pixels.
  const cap = Math.min(devicePixelRatio || 1, MAX_DPR);
  const budget = quality < 1 ? movePixels : REST_PIXELS;
  const byBudget = Math.sqrt(budget / (r.width * r.height));
  const scale = Math.min(cap, Math.max(0.25, byBudget));
  const w = Math.max(240, Math.round(r.width * scale));
  const h = Math.max(180, Math.round(r.height * scale));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w; cv.height = h;
    dirty = true;
  }
}

let frameBusy = false;
/* ------------------------------------------------------------ splitter
 *
 * The panel and the canvas share one screen, and which one deserves more of it
 * depends on what you are doing: turning a number until the piece looks right,
 * or reading it. So the boundary is draggable.
 *
 * Two numbers are stored, not one, because the layout has two orientations and
 * a share of the width is meaningless once the panels are stacked. `sidePx` is
 * the left panel's width and only applies side by side; `stagePct` is the
 * canvas's share of the height and only applies stacked. Both are written on
 * every drag, so crossing the breakpoint never needs a conversion.
 *
 * The drag is pointer-based rather than mouse-based for the same reason the
 * canvas gestures are: one code path serves a cursor and a thumb. Capture is
 * taken so a fast drag that outruns the strip keeps resizing instead of
 * stopping at the edge of it.
 */
const SPLIT_KEY = "textplate.split";
const SIDE_MIN = 240, SIDE_MAX = 560;
const STAGE_MIN = 20, STAGE_MAX = 80;

/** The stage's share of the height, as a percentage, clamped. */
function clampStagePct(pct) {
  return Math.max(STAGE_MIN, Math.min(STAGE_MAX, pct));
}

/** The bound the side panel must respect on the CURRENT viewport. Narrowing the
 *  window lowers the ceiling, because a 560 px panel on a 700 px screen leaves
 *  no canvas at all. */
function sideCeiling() {
  return Math.max(SIDE_MIN, Math.min(SIDE_MAX, window.innerWidth - 320));
}

/** Clamp the side panel's width. */
function clampSidePx(px) {
  return Math.max(SIDE_MIN, Math.min(sideCeiling(), px));
}

function readSplit() {
  try {
    const v = JSON.parse(localStorage.getItem(SPLIT_KEY) || "null");
    if (v && typeof v === "object") {
      // Only the absolute floor and ceiling are applied here, never the window's
      // ceiling: visiting on a phone would otherwise re-clamp a 436 px desktop
      // panel down to 240 and SAVE it, quietly losing the desktop preference.
      // The per-viewport bound is applied where it is used, in applySplit.
      const sidePx = Number.isFinite(v.sidePx)
        ? Math.max(SIDE_MIN, Math.min(SIDE_MAX, v.sidePx)) : 316;
      const stagePct = Number.isFinite(v.stagePct) ? clampStagePct(v.stagePct) : 58;
      return { sidePx, stagePct };
    }
  } catch { /* private mode */ }
  return { sidePx: 316, stagePct: 58 };
}

let split = readSplit();

/** Which way the layout splits right now. Read off the gutter's own shape,
 *  which the media query alone decides: a vertical boundary is a tall thin
 *  strip, a horizontal one is a wide short strip. Deriving it from the element
 *  the CSS has already sized means a JS copy of the breakpoint cannot drift
 *  from the stylesheet, and it is correct on the very first frame. */
function isStacked() {
  const g = $("gutter");
  if (!g) return false;
  const r = g.getBoundingClientRect();
  return r.width > r.height;
}

/** Write both shares to the root element. One function so nothing can set one
 *  without the other, and the only place the custom property names appear. */
function applySplit(next, save = true) {
  split = { sidePx: next.sidePx, stagePct: next.stagePct };
  const root = document.documentElement;
  // Clamped at the point of use, so a value stored on a wide screen renders at
  // its full width again when the window returns to that size.
  root.style.setProperty("--side-w", `${Math.round(clampSidePx(split.sidePx))}px`);
  root.style.setProperty("--stage-h", `${split.stagePct.toFixed(2)}%`);
  const g = $("gutter");
  if (g) {
    const shownPx = clampSidePx(split.sidePx);
    // The bounds are the ones the keys actually obey, converted to this
    // viewport, not a fixed 0-100: a control whose aria-valuemax says 100 while
    // the arrow key stops at 80 is lying to the assistive technology reading it.
    const lo = Math.round((SIDE_MIN / Math.max(1, window.innerWidth)) * 100);
    const hi = Math.round((sideCeiling() / Math.max(1, window.innerWidth)) * 100);
    const now = Math.round((shownPx / Math.max(1, window.innerWidth)) * 100);
    g.setAttribute("aria-valuemin", String(lo));
    g.setAttribute("aria-valuemax", String(hi));
    g.setAttribute("aria-valuenow", String(now));
    g.setAttribute("aria-orientation", isStacked() ? "horizontal" : "vertical");
    g.setAttribute("aria-valuetext", `${Math.round(shownPx)} px panel, ${Math.round(split.stagePct)}% canvas`);
  }
  if (save) {
    try { localStorage.setItem(SPLIT_KEY, JSON.stringify(split)); } catch { /* private mode */ }
  }
}

(function bindSplitter() {
  const g = $("gutter");
  if (!g) return;

  let drag = null;

  g.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    // No preventDefault: the browser's own focus-on-mousedown is what makes
    // `:focus-visible` behave, so a grab with a finger leaves no focus ring and
    // a tab to the control still gets one. Nothing else needs suppressing — the
    // track already has `touch-action: none` and `user-select: none`.
    g.setPointerCapture(e.pointerId);
    g.classList.add("on");
    // Deltas from where the drag started, not absolute positions. The gutter is
    // its own grid track, so it MOVES while being dragged — reading the pointer
    // against its live rect would feed the drag its own output and the boundary
    // would run away from the cursor.
    drag = {
      id: e.pointerId,
      stacked: isStacked(),
      x: e.clientX, y: e.clientY,
      sidePx: split.sidePx, stagePct: split.stagePct,
    };
  });

  g.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const app = g.parentElement.getBoundingClientRect();
    if (drag.stacked) {
      const dPct = ((e.clientY - drag.y) / Math.max(1, app.height)) * 100;
      applySplit({ sidePx: drag.sidePx, stagePct: clampStagePct(drag.stagePct + dPct) });
    } else {
      applySplit({ sidePx: clampSidePx(drag.sidePx + (e.clientX - drag.x)), stagePct: drag.stagePct });
    }
  });

  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    drag = null;
    g.classList.remove("on");
    dirty = true;
  }
  g.addEventListener("pointerup", endDrag);
  g.addEventListener("pointercancel", endDrag);

  // Keyboard: the same control has to work without a pointer, and a splitter
  // that only responds to a drag is unreachable for anyone using a keyboard.
  g.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 12;
    const isArrowX = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const isArrowY = e.key === "ArrowUp" || e.key === "ArrowDown";
    if (!isArrowX && !isArrowY) {
      if (e.key === "Home" || e.key === "End") {
        // Home/End move THIS axis to its extreme, the same way a scrollbar does.
        e.preventDefault();
        const far = e.key === "End";
        applySplit(isStacked()
          ? { sidePx: split.sidePx, stagePct: far ? STAGE_MAX : STAGE_MIN }
          : { sidePx: far ? sideCeiling() : SIDE_MIN, stagePct: split.stagePct });
        dirty = true;
      }
      return;
    }
    // Only the axis this layout actually splits moves; the other arrows are
    // left alone so they can still leave the control.
    if (isStacked() ? isArrowX : isArrowY) return;
    e.preventDefault();
    if (isStacked()) {
      const d = e.key === "ArrowDown" ? step / 8 : -step / 8;
      applySplit({ sidePx: split.sidePx, stagePct: clampStagePct(split.stagePct + d) });
    } else {
      const d = e.key === "ArrowRight" ? step : -step;
      applySplit({ sidePx: clampSidePx(split.sidePx + d), stagePct: split.stagePct });
    }
    dirty = true;
  });

  // Double-click resets to the shipped proportions, the same gesture the canvas
  // uses for its camera.
  g.addEventListener("dblclick", () => {
    try { localStorage.removeItem(SPLIT_KEY); } catch { /* private mode */ }
    applySplit({ sidePx: 316, stagePct: 58 });
    dirty = true;
  });

  const generateButton = $("btn3mf");
  const shareButton = $("btnShare");
  const stageBar = generateButton.parentElement;
  const brandActs = $("brandActs");
  const fileRow = $("fileRow");
  const secondary = ["btnStl", "btnObj", "btnCfgSave", "btnCfgLoad"].map((id) => $(id));
  const beerLink = $("bmcLink");

  // Move the same nodes so their handlers and state survive a resize: the
  // export and Share go to the brand row, the pill goes to the licence line at
  // the end of the panel, and the other formats go into the Files section,
  // because the bar is display:none once the layout stacks and a control nobody
  // can reach is not a control.
  function place(node, parent, before) {
    if (!node || !parent) return;
    if (node.parentElement === parent && node.nextElementSibling === before) return;
    const hadFocus = document.activeElement === node;
    parent.insertBefore(node, before);
    if (hadFocus) node.focus({ preventScroll: true });
  }

  function positionExportRow() {
    if (isStacked()) {
      // Share first, so the primary action keeps the corner of the row.
      place(beerLink, $("licRow"), null);
      place(shareButton, brandActs, null);
      place(generateButton, brandActs, null);
      for (const node of secondary) place(node, fileRow, null);
    } else {
      for (const node of secondary) place(node, stageBar, beerLink);
      place(beerLink, stageBar, shareButton);
      place(shareButton, stageBar, generateButton);
      place(generateButton, stageBar, null);
    }
  }

  applySplit(split, false);
  positionExportRow();

  // A window resize can make a stored width impossible (a wide panel on a
  // narrow screen). applySplit already clamps what it renders, so this only
  // needs to re-render — and it must not re-save, because the stored value is
  // the one worth keeping for when the window is wide again.
  let raf = 0;
  window.addEventListener("resize", () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      applySplit(split, false);
      positionExportRow();
      dirty = true;
    });
  });
})();

function frame() {
  requestAnimationFrame(frame);
  resizeCanvas();
  if (!dirty || !scene) return;
  dirty = false;
  const t0 = performance.now();
  renderPreview(ctx, scene, {
    width: cv.width, height: cv.height,
    azimuth, elevation, zoom, panX, panY,
    // Pinned scale: divide the reference by the auto-fit the renderer will
    // apply, so `fit * fitUnits` is the reference px-per-mm.
    fitUnits: fitUnitsFor(cv.width, cv.height),
    bg: stageBg, shadow: stageShadow,
  });
  const work = performance.now() - t0;
  adaptMoveBudget(work);
  drawOverlay();
}

/* -------------------------------------------------------- size overlay
 *
 * The model is printed at a physical size, so the canvas says what that size is
 * in millimetres and lets it be dragged. Three decisions worth recording:
 *
 *  • The guide is drawn from the SAME camera projection the renderer uses
 *    (`screenGuide` in core.js), not re-derived here. A second, plausible
 *    projection agrees at the default angle and disagrees elsewhere, and the
 *    symptom is a handle that does not sit where it was grabbed.
 *
 *  • The overlay is its own canvas. The model canvas is deliberately redrawn at
 *    a reduced resolution while dragging (that is the lag fix), and the
 *    dimension text would go soft with it — plus this way a pointer move
 *    updates the number without re-rasterising geometry.
 *
 *  • Dragging maps pointer travel onto the projected WIDTH EDGE, so the handles
 *    follow the pointer at any orientation: drag along the line the number is
 *    printed beside, and the plate grows along that line.
 */
const ov = $("ov");
const octx = ov.getContext("2d");
let ovW = 0, ovH = 0;
// Where each dimension chip ended up, so a double-click can open the editor for
// the number the pointer is actually on.
const dimHit = [];

function resizeOverlay() {
  // Backing store at device resolution, but ALL geometry below is in CSS
  // pixels with a `dpr` transform. Mixing the two spaces is how the guide first
  // came out twice its intended distance from the origin and ran off the
  // canvas: `screenGuide` was asked for device dimensions and the results were
  // then drawn through the dpr transform.
  // Measure the VIEW canvas, not the overlay. Sizing the overlay from its own
  // bounding box is a feedback loop: once an explicit pixel width is set it
  // overrides `inset: 0`, so a narrower window never shrinks it — measured, the
  // overlay stayed 1196 px wide on a 420 px stage and drew the guide below the
  // visible area.
  const r = cv.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (w !== ovW || h !== ovH) {
    ovW = w; ovH = h; ov.width = w; ov.height = h;
  }
  ov.style.width = r.width + "px";
  ov.style.height = r.height + "px";
  return { w, h, dpr, cssW: Math.max(1, r.width), cssH: Math.max(1, r.height) };
}

/** The footprint corners of the model, at the top face, in world space. */
/**
 * The eight corners of the model's bounding box.
 *
 * Both top and bottom faces are sampled, because the silhouette that has to be
 * cleared is the projection of ALL of them: the plate is extruded upward and
 * the camera looks down, so the near bottom edge projects LOWER on screen than
 * the top edge it sits under. A guide placed outside the top face alone ran
 * straight through the plate — measured at the default view, the bottom edge
 * was 30 px below where the top-face corners put it.
 */
function guidePoints() {
  if (!scene || !scene.bounds) return null;
  const b = scene.bounds;
  const out = [];
  for (const z of [b.lo2, b.hi2]) {
    out.push([b.lo0, b.lo1, z], [b.hi0, b.lo1, z], [b.lo0, b.hi1, z], [b.hi0, b.hi1, z]);
  }
  return out;
}

/**
 * Project the guide points and remember the result, because the pointer
 * handlers need the same numbers the overlay drew.
 */
function guideScreen(cssW, cssH) {
  const gp = guidePoints();
  if (!gp) return null;
  const res = screenGuide(scene, gp, {
    width: cssW, height: cssH,
    azimuth, elevation, zoom, panX, panY,
    fitUnits: fitUnitsFor(cssW, cssH),
  });
  if (!res.ok) return null;
  // pts = [lo: bl br tl tr, hi: bl br tl tr]
  const lo = res.pts.slice(0, 4), hi = res.pts.slice(4);
  const all = res.pts;
  // `hull` is every projected vertex: the dimension lines have to clear the
  // actual silhouette (text bumps, the lug), which the eight bbox corners do
  // not describe — that is why a corner-based offset still crossed the plate.
  //
  // The anchors are the BOTTOM face, not the top. The camera looks down, so the
  // near bottom edge projects BELOW the top edge directly above it — measured,
  // (hi2 - lo2) * up.z * fit, about 44 px at the default view and 13 px/mm. A
  // line offset from the top face by 18 px therefore still ran across the
  // plate. Anchoring on the bottom face puts it outside the silhouette, and the
  // hull-based push then only has to add the clearance.
  // The width line rides the BOTTOM near edge (the silhouette's lowest edge,
  // so a line offset below it clears the piece). The depth line rides the TOP
  // left edge. Both ends of a line must come from the SAME face: an earlier
  // version measured depth from `bl` (bottom) to `tl` (top), which drew a
  // diagonal across the model rather than a dimension.
  // The footprint itself, as a closed quad on the bottom face: bl, br, tr, tl.
  // Dragging scales this outline, which is how BOTH dimensions announce
  // themselves — a stretched width line alone says nothing about depth.
  return {
    bl: lo[0], br: lo[1], tl: hi[2], tr: hi[3],
    dl: hi[0], dtl: hi[2],
    // TOP face, not bottom: the bottom quad's far edge projects ABOVE the
    // piece (the camera looks down), so a footprint rectangle drawn there puts
    // a dashed line across the top of the model. The top quad hugs the plate.
    quad: [hi[0], hi[1], hi[3], hi[2]],
    all: res.hull,
    // The WORLD corners too. The thickness bar needs one of them to project a
    // second point (the same corner at z = 0), and passing the already-projected
    // screen position back in as a world coordinate is how it ended up drawing a
    // line from (3246, -7529).
    world: gp,
    fit: res.fit, w: cssW, h: cssH, fitUnits: res.fitUnits,
  };
}

/**
 * Place a dimension line outside the projected silhouette.
 *
 * `dir` is the screen-space direction of the edge being measured; the line is
 * pushed out along its normal until it clears every projected corner, then the
 * two end points are slid onto that line. Returns the segment plus its outward
 * normal, which the drag also uses.
 */
function dimLine(p1, p2, all, off, bounds, clearHull = true) {
  let dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len; dy /= len;
  let nx = -dy, ny = dx;
  // Which normal points away from the silhouette? Test the midpoint against the
  // extremes of ALL corners along n and flip if the bulk is on the positive side.
  let nmin = Infinity, nmax = -Infinity;
  for (const q of all) {
    const t = q.x * nx + q.y * ny;
    if (t < nmin) nmin = t;
    if (t > nmax) nmax = t;
  }
  const midT = ((p1.x + p2.x) / 2) * nx + ((p1.y + p2.y) / 2) * ny;
  if (midT - nmin < nmax - midT) { nx = -nx; ny = -ny; }
  // Push past the far extreme, so the line never crosses the piece. The
  // extremes are per-END, not global: measuring the edge's two corners against
  // the silhouette's global far side puts the line a long way out at one end
  // and against the part at the other whenever the axes are not screen-aligned.
  // ONE offset for the whole line: the dimension line must stay PARALLEL to the
  // edge it measures. Sizing each end against its own nearest corners let the
  // two ends sit at different distances, and the segment then sagged back
  // across the piece in the middle.
  // `clearHull`: push past the OUTERMOST projected vertex, so the line cannot
  // cross the text bumps. Right for the long width edge; wrong for a short side
  // edge, where the hull's far corner is most of the canvas away and the line
  // ends up as a diagonal through empty space.
  // Both ends must move by the SAME distance along the normal, or the segment
  // stops being parallel to the edge it measures. Projecting each end onto a
  // shared `far` and then adding `off` does NOT do that when the two ends sit at
  // different projections — the difference is exactly what tilts the line, which
  // is how the depth line became a diagonal to the corner of the canvas.
  let d1 = off, d2 = off;
  if (clearHull) {
    let far = -Infinity;
    for (const q of all) { const t = q.x * nx + q.y * ny; if (t > far) far = t; }
    far += off;
    d1 = far - (p1.x * nx + p1.y * ny);
    d2 = far - (p2.x * nx + p2.y * ny);
  }
  let a = { x: p1.x + nx * d1, y: p1.y + ny * d1 };
  let c = { x: p2.x + nx * d2, y: p2.y + ny * d2 };
  // On a short viewport there is no room outside the piece: the renderer fits
  // the model to 90% of the canvas, and the guide needs that last 10% plus 18
  // px that are not there. Slide the line back inside the canvas, keeping it
  // parallel — a dimension drawn off-screen is worse than one drawn close.
  if (bounds) {
    const over = Math.max(0,
      Math.max(bounds.x0 - a.x, bounds.x0 - c.x),
      Math.max(a.x - bounds.x1, c.x - bounds.x1),
      Math.max(bounds.y0 - a.y, bounds.y0 - c.y),
      Math.max(a.y - bounds.y1, c.y - bounds.y1));
    if (over > 0) {
      a = { x: a.x + nx * -over, y: a.y + ny * -over };
      c = { x: c.x + nx * -over, y: c.y + ny * -over };
    }
  }
  return { a, c, n: { x: nx, y: ny }, d: { x: dx, y: dy }, len };
}

let lastGuide = null;

function drawOverlay() {
  const { dpr, cssW, cssH } = resizeOverlay();
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, ov.width, ov.height);
  lastGuide = guideScreen(cssW, cssH);
  dimHit.length = 0;   // rebuilt every frame; it is only read on a click
  if (!lastGuide || emptyModel) return;
  const { bl, br, tl } = lastGuide;
  // Two ends of the width edge. Drawn as an L of dimension lines outside the
  // silhouette so the reading never covers the piece.
  // Ink has to read on both themes. On the light stage the mid-grey that works
  // on the dark one is a 2.5:1 whisper, so pick a darker grey there.
  const ink = theme === "light" ? "rgba(96,102,112,.98)" : "rgba(150,156,166,.95)";
  const halo = theme === "light" ? "rgba(255,255,255,.75)" : "rgba(15,17,22,.55)";
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.lineWidth = 1.25;
  octx.strokeStyle = ink;
  octx.fillStyle = ink;
  octx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
  octx.textBaseline = "middle";

  const off = 18;   // clearance beyond the projected silhouette
  // ---- width
  const vb = { x0: 6, y0: 6, x1: lastGuide.w - 6, y1: lastGuide.h - 6 };
  const W = dimLine(bl, br, lastGuide.all, off, vb);
  const W0 = W;   // the overflow notice anchors to this chip
  // While dragging, the width line ITSELF is the thing being dragged: stretch it
  // about its midpoint to the size the pointer is asking for, and label it with
  // that size. The geometry under it is one build behind on purpose — a rebuild
  // per pointer move costs three solve builds a frame (see moveSizeDrag).
  let wa = W.a, wc = W.c, wLabel = model.info.plateW;
  if (sizeDragging && sizeDragging.value) {
    const k = sizeDragging.value / sizeDragging.startW;
    const mx2 = (W.a.x + W.c.x) / 2, my2 = (W.a.y + W.c.y) / 2;
    wa = { x: mx2 + (W.a.x - mx2) * k, y: my2 + (W.a.y - my2) * k };
    wc = { x: mx2 + (W.c.x - mx2) * k, y: my2 + (W.c.y - my2) * k };
    wLabel = sizeDragging.value;
  }
  // ---- the footprint outline.
  // Drawn as a closed rectangle on the bottom face, and stretched along with the
  // width line during a drag. The width line shows one axis; without the
  // rectangle you cannot tell whether the depth grew too, which is the whole
  // question when scaling a 2D-ish part uniformly.
  const k = sizeDragging && sizeDragging.value ? sizeDragging.value / sizeDragging.startW : 1;
  const qm = quadMid(lastGuide.quad);
  const quad = lastGuide.quad.map((p) => ({
    x: qm.x + (p.x - qm.x) * k,
    y: qm.y + (p.y - qm.y) * k,
  }));
  octx.save();
  octx.setLineDash([5, 4]);
  octx.strokeStyle = halo; octx.lineWidth = 2.5;
  outlineQuad(octx, quad);
  octx.strokeStyle = ink; octx.lineWidth = 1;
  outlineQuad(octx, quad);
  octx.restore();

  lineDashed(octx, wa, wc, halo, 2.5);
  lineDashed(octx, wa, wc, ink, 1);
  tick(octx, bl, wa, ink); tick(octx, br, wc, ink);
  chip(octx, (wa.x + wc.x) / 2, (wa.y + wc.y) / 2, wLabel.toFixed(1) + " mm", dpr);
  dimHit.push({ axis: "w", x: (wa.x + wc.x) / 2, y: (wa.y + wc.y) / 2 });

  // ---- depth (the other footprint axis)
  //
  // Placed by hand instead of through `dimLine`, for the same reason as the
  // thickness bar: `dimLine` aims a full-length line at the far corner of the
  // canvas when it has to clear the whole silhouette, which for this short edge
  // produced a diagonal from (3246, -7529) — off-canvas in both axes.
  const D = (() => {
    const p1 = lastGuide.dl, p2 = lastGuide.dtl;
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const L = Math.hypot(dx, dy) || 1;
    let nx = -dy / L, ny = dx / L;
    const cm = quadMid(lastGuide.quad);
    if ((cm.x - p1.x) * nx + (cm.y - p1.y) * ny > 0) { nx = -nx; ny = -ny; }
    // Clear the quad's own extent along the normal, then step out.
    let farD = -Infinity;
    for (const q of lastGuide.quad) {
      const t = q.x * nx + q.y * ny;
      if (t > farD) farD = t;
    }
    const d = farD - Math.max(p1.x * nx + p1.y * ny, p2.x * nx + p2.y * ny) + off;
    return { a: { x: p1.x + nx * d, y: p1.y + ny * d },
             c: { x: p2.x + nx * d, y: p2.y + ny * d } };
  })();
  lineDashed(octx, D.a, D.c, halo, 2.5);
  lineDashed(octx, D.a, D.c, ink, 1);
  tick(octx, lastGuide.dl, D.a, ink); tick(octx, lastGuide.dtl, D.c, ink);
  // Depth follows the same factor as the width: a uniform scale changes both,
  // and showing the old number next to a stretched rectangle would be a lie.
  const hLabel = sizeDragging && sizeDragging.value
    ? model.info.plateH * k
    : model.info.plateH;
  chip(octx, (D.a.x + D.c.x) / 2, (D.a.y + D.c.y) / 2, hLabel.toFixed(1) + " mm", dpr);
  dimHit.push({ axis: "h", x: (D.a.x + D.c.x) / 2, y: (D.a.y + D.c.y) / 2 });

  // ---- the keyring hole: the one dimension the scale does NOT move
  // It is labelled because it is the number that has to match a real object (the
  // split ring), and it is the one thing a proportional drag leaves alone — an
  // unlabelled constant inside a scaling design is the kind of silent exception
  // that produces a keychain no ring fits through.
  if (model.info.hole) {
    const h = model.info.hole;
    const cpr = screenGuide(scene, [[h.cx, h.cy, scene.bounds.hi2]], {
      width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
      fitUnits: lastGuide.fitUnits,
    });
    if (cpr.ok) {
      const c0 = cpr.pts[0];
      const edge = screenGuide(scene, [[h.cx + h.dia / 2, h.cy, scene.bounds.hi2]], {
        width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
        fitUnits: lastGuide.fitUnits,
      }).pts[0];
      const rad = Math.hypot(edge.x - c0.x, edge.y - c0.y);
      octx.save();
      octx.setLineDash([3, 3]);
      octx.strokeStyle = ink; octx.lineWidth = 1;
      octx.beginPath(); octx.arc(c0.x, c0.y, rad, 0, Math.PI * 2); octx.stroke();
      octx.restore();
      // label placed just above the hole, so it never collides with the width line

      // Say that the hole stays put, but put it in the chip: a caption below the
      // circle lands on the red plate and is unreadable there.
      // The hole is the one number constrained by something OUTSIDE the print, so
      // say which way it is going: pinned at a fixed diameter, or scaling with
      // everything else.
      const held = !cfg.scaleHole;
      const scaled = Math.abs(model.info.objScale - 1) > 0.05;
      if (held) chip(octx, c0.x, c0.y - rad - 13, `hole ${h.dia.toFixed(1)} · fixed`, dpr, true);
      else if (scaled) chip(octx, c0.x, c0.y - rad - 13, `hole ${h.dia.toFixed(1)} · scaled`, dpr);
    }
  }

  // ---- "the view has run out of room": the scale is capped so nothing is
  // clipped, which means past a point the number keeps growing while the piece
  // stops. Silent, that reads as a broken control; named, it is just the edge
  // of the viewport. Anchored to the width chip, which `dimLine` has already
  // clamped inside the canvas — a fixed bottom-centre position drew the notice
  // off-screen at exactly the sizes where it was needed.
  if (fitPinned && !emptyModel && !sizeDragging) {
    let ax = 0, ay = 0;
    for (const q of lastGuide.all) {
      const dx = Math.abs(q.x - lastGuide.w / 2), dy = Math.abs(q.y - lastGuide.h / 2);
      if (dx > ax) ax = dx;
      if (dy > ay) ay = dy;
    }
    if (Math.max(ax / (lastGuide.w / 2), ay / (lastGuide.h / 2)) > 0.95) {
      note(octx, (W0.a.x + W0.c.x) / 2, (W0.a.y + W0.c.y) / 2 - 26,
        "view is full — scroll out to keep growing", ink, dpr);
    }
  }

  // ---- thickness, as a short bar beside the near-left vertical edge.
  //
  // Drawn by hand rather than through `dimLine`: `dimLine` pushes a line clear
  // of the WHOLE silhouette, which for a 3.8 mm edge means landing hundreds of
  // pixels away (measured at x = 3773 for a canvas 1196 px wide). A thickness
  // bar only has to clear its own edge.
  {
    const th = sizeDragging && sizeDragging.value ? model.info.maxZ * k : model.info.maxZ;
    const corner = lastGuide.world[0];   // world-space top corner (lo0, lo1, hi2)
    const base = screenGuide(scene, [[corner[0], corner[1], scene.bounds.lo2]], {
      width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
      fitUnits: lastGuide.fitUnits,
    });
    if (base.ok) {
      const lo = base.pts[0];
      const hi = lastGuide.quad[0];
      const dx = hi.x - lo.x, dy = hi.y - lo.y;
      const L = Math.hypot(dx, dy) || 1;
      if (L > 5) {
        // outward = away from the projected centre of the footprint
        const cm = quadMid(lastGuide.quad);
        let nx = -dy / L, ny = dx / L;
        if ((cm.x - lo.x) * nx + (cm.y - lo.y) * ny > 0) { nx = -nx; ny = -ny; }
        const d = 16;
        const a = { x: lo.x + nx * d, y: lo.y + ny * d };
        const c = { x: hi.x + nx * d, y: hi.y + ny * d };
        lineDashed(octx, a, c, halo, 2.5);
        lineDashed(octx, a, c, ink, 1);
        tick(octx, lo, a, ink); tick(octx, hi, c, ink);
        // Label sits beside the OUTER end, not on the midpoint: a 3.8 mm bar is
        // too short for a chip across it.
        // Clamped: the near-left edge sits close to the canvas boundary, so an
        // unclamped label was cut in half ("2 mm" for 3.2 mm).
        const lx = Math.min(Math.max(c.x + nx * 34, 26), lastGuide.w - 26);
        const ly = Math.min(Math.max(c.y + ny * 34, 12), lastGuide.h - 12);
        chip(octx, lx, ly, th.toFixed(1) + " mm", dpr);
        dimHit.push({ axis: "z", x: lx, y: ly });
      }
    }
  }

  // ---- resize grips at both ends of the width line
  for (const p of [wa, wc]) grip(octx, p, ink, sizeDragging ? 1 : 0.85);

  // Test hook: the chips a double-click can open, in client coordinates. The
  // chips and the click handler can only be verified together if a harness can
  // ask where they ended up.
  window.__kgChips = () => {
    const r = cv.getBoundingClientRect();
    return dimHit.map((d) => ({ axis: d.axis, x: Math.round(r.left + d.x), y: Math.round(r.top + d.y) }));
  };

  // Test hook: the grips and the overlay that draws them can only be verified
  // together if a harness can ask where they ended up.
  window.__kgGrip = () => {
    const r = cv.getBoundingClientRect();
    return [wa, wc].map((p) => ({ x: Math.round(r.left + p.x), y: Math.round(r.top + p.y) }));
  };
}

function quadMid(q) {
  return { x: q.reduce((a, p) => a + p.x, 0) / q.length,
           y: q.reduce((a, p) => a + p.y, 0) / q.length };
}

function outlineQuad(ctx, q) {
  ctx.beginPath();
  ctx.moveTo(q[0].x, q[0].y);
  for (let i = 1; i < q.length; i++) ctx.lineTo(q[i].x, q[i].y);
  ctx.closePath();
  ctx.stroke();
}

function note(ctx, x, y, text, ink, dpr) {
  ctx.save();
  ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
  const w = ctx.measureText(text).width + 14;
  const bx = Math.min(Math.max(x, w / 2 + 4), ctx.canvas.width / dpr - w / 2 - 4);
  const by = Math.min(Math.max(y, 14), ctx.canvas.height / dpr - 14);
  ctx.fillStyle = "rgba(15,17,22,.86)";
  roundRect(ctx, bx - w / 2, by - 11, w, 22, 6); ctx.fill();
  ctx.strokeStyle = "rgba(138,143,152,.45)"; ctx.lineWidth = 1;
  roundRect(ctx, bx - w / 2, by - 11, w, 22, 6); ctx.stroke();
  ctx.fillStyle = "#e8eaee";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(text, bx, by + 1);
  ctx.restore();
}

function lineDashed(ctx, p, q, style, w) {
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = style; ctx.lineWidth = w;
  ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  ctx.restore();
}

function tick(ctx, from, to, ink) {
  // short connector from the silhouette to the dimension line
  ctx.save();
  ctx.strokeStyle = ink; ctx.lineWidth = 1;
  const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy) || 1;
  ctx.beginPath();
  ctx.moveTo(from.x + (dx / L) * 3, from.y + (dy / L) * 3);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();
}

function chip(ctx, x, y, text, dpr, accent = false) {
  const w = ctx.measureText(text).width + 10;
  const h = 16;
  ctx.save();
  ctx.fillStyle = accent ? "rgba(38,52,84,.92)" : "rgba(15,17,22,.82)";
  roundRect(ctx, x - w / 2, y - h / 2, w, h, 4);
  ctx.fill();
  ctx.strokeStyle = accent ? "rgba(120,158,235,.75)" : "rgba(138,143,152,.5)"; ctx.lineWidth = 1;
  roundRect(ctx, x - w / 2, y - h / 2, w, h, 4);
  ctx.stroke();
  ctx.fillStyle = "#e8eaee";
  ctx.textAlign = "center";
  ctx.fillText(text, x, y + 0.5);
  ctx.restore();
}

function grip(ctx, p, ink, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath(); ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(15,17,22,.9)"; ctx.fill();
  ctx.strokeStyle = ink; ctx.lineWidth = 1.5; ctx.stroke();
  // three dots, so the grip reads as "grab and drag" rather than a dot
  ctx.fillStyle = ink;
  for (const d of [-2.4, 0, 2.4]) {
    ctx.beginPath(); ctx.arc(p.x + d, p.y, 0.75, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ---- drag the width ------------------------------------------------------ */

let sizeDragging = null;   // { vx, vy, len, startW, startX, startY }
const GRIP_HIT_CSS = 14;

/** Which grip is under this pointer, if any? */
function gripAt(clientX, clientY) {
  if (!lastGuide || emptyModel) return null;
  const r = cv.getBoundingClientRect();
  const x = clientX - r.left, y = clientY - r.top;
  const line = widthLine();
  for (const p of [line.a, line.c]) {
    if (Math.hypot(p.x - x, p.y - y) <= GRIP_HIT_CSS) return { x: p.x, y: p.y };
  }
  return null;
}

/** The two ends of the drawn width dimension line, in overlay pixels. */
function widthLine() {
  const { bl, br, all } = lastGuide;
  const W = dimLine(bl, br, all, 18, { x0: 6, y0: 6, x1: lastGuide.w - 6, y1: lastGuide.h - 6 });
  return { a: W.a, c: W.c, d: W.d, len: W.len };
}

function beginSizeDrag(e) {
  const { bl, br } = lastGuide;
  sizeDragging = {
    vx: br.x - bl.x, vy: br.y - bl.y,
    len: Math.max(1, Math.hypot(br.x - bl.x, br.y - bl.y)),
    startW: model.info.plateW,
    value: model.info.plateW,
    startX: e.clientX, startY: e.clientY,
  };
  cv.setPointerCapture(e.pointerId);
  cv.classList.add("pinch");
  // Take the scale reference BEFORE the model changes size, so the rebuild on
  // release lands on a canvas where the new size is actually bigger.
  pinFit();
  reveal();
}

/**
 * Dragging the size handle moves the DIMENSION LINE, not the model.
 *
 * Changing the size live means a full rebuild per pointer move — three of them
 * per frame in object mode, because the width is solved by measurement — and
 * every one of those rebuilds throws away the geometry the user is looking at.
 * The line is what the user is actually aiming: it follows the pointer for free,
 * the number updates, and the model is rebuilt ONCE on release.
 *
 * The drag preview is drawn by offsetting the width line's ends along their own
 * axis, so it stays parallel and stays where the grip is.
 */
function moveSizeDrag(e) {
  const d = sizeDragging;
  if (!d) return;
  const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
  // Travel ALONG the projected width axis, so the line grows in the direction it
  // points no matter how the model is turned.
  const along = (dx * d.vx + dy * d.vy) / d.len;
  const perPx = d.startW / d.len;
  d.value = Math.max(6, Math.min(300, Math.round((d.startW + along * perPx) * 10) / 10));
  drawOverlay();   // the overlay reads d.value; no rebuild, no re-raster
}

function endSizeDrag(e) {
  const d = sizeDragging;
  if (!d) return;
  sizeDragging = null;
  cv.classList.remove("pinch");
  try { cv.releasePointerCapture(e.pointerId); } catch { /* already gone */ }
  interacting = false;
  // One build, on release. If the drag never moved, nothing is rebuilt and no
  // target is pinned — a click on the handle must not silently change the
  // design's scale mode.
  if (d.value && Math.abs(d.value - d.startW) > 0.05) {
    cfg.targetWidth = d.value;
    cfg.scaleMode = "object";
    sizeGesture = true;
    scheduleBuild(false, 0);
  } else {
    drawOverlay();
  }
}

let dragPending = false;

/* --------------------------------------------------------------- download */

const EXPORT_BTN = { "3mf": "btn3mf", stl: "btnStl", obj: "btnObj" };

function download(kind) {
  if (!parts3d.length || emptyModel) return;
  const stem = slug((cfg.name || cfg.text.split("\n")[0] || "plate")) || "plate";
  const btn = $(EXPORT_BTN[kind]);
  const label = btn.textContent;
  btn.disabled = true;
  btn.classList.add("busy");
  // Say what is happening, not just that something is. The 3MF is a zip of the
  // whole model and takes long enough to notice on a big design.
  btn.textContent = kind === "3mf" ? "Generating…" : "…";
  // let the button repaint before the (synchronous) encoder runs
  setTimeout(() => {
    try {
      if (kind === "3mf") saveBlob(new Blob([to3MF(parts3d, cfg.text)], { type: "model/3mf" }), `${stem}.3mf`);
      if (kind === "stl") saveBlob(new Blob([toBinarySTL(mergeMeshes(parts3d.map((p) => p.mesh)))], { type: "model/stl" }), `${stem}.stl`);
      if (kind === "obj") {
        saveBlob(new Blob([toOBJ(parts3d)], { type: "text/plain" }), `${stem}.obj`);
        saveBlob(new Blob([toMTL(parts3d)], { type: "text/plain" }), `${stem}.mtl`);
      }
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
      btn.textContent = label;
    }
    // A blocked download throws nothing and reports nothing, so the offer has
    // to be unconditional in the browsers that block it: if the file did
    // arrive, the sheet is one tap from gone; if it did not, this is the way.
    if (WEBVIEW.test(navigator.userAgent)) openShare();
  }, 16);
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}

/* ------------------------------------------------------------------- share */

/**
 * In-app browsers, which block the download above and say nothing about it.
 *
 * Facebook, Messenger and Instagram ship their own WebView and put their name
 * in the user agent; the link is what those webviews still hand on, so a QR of
 * one is the only form of "my design" that leaves the phone as a screenshot.
 * Detection is a hint here, never a decision: the download is still attempted.
 */
const WEBVIEW = /FBAN|FBAV|FB_IAB|FBIOS|Instagram/i;

/**
 * Draw a byte-mode QR of `text`, one whole device pixel per module.
 *
 * No CSS scaling and no fractional module: a module edge that lands between
 * pixels is what makes a screenshot fail to scan, and this code is meant to be
 * photographed off a screen. Black on white in both themes for the same reason.
 */
function drawQr(cv, text) {
  // L, not M: the code is shown on a screen or screenshot, not printed and
  // scuffed, and L saves one version. The library keeps only the low byte of each
  // UTF-16 unit, so the link goes in as a UTF-8 byte string, or an emoji breaks.
  const code = qrcode(0, "L");
  code.addData(unescape(encodeURIComponent(text)), "Byte");
  code.make();
  const count = code.getModuleCount();
  const quiet = 4;                      // the spec's four, in modules
  const span = count + quiet * 2;
  const room = Math.min(window.innerWidth * 0.8, window.innerHeight * 0.52, 320);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const px = Math.max(2, Math.floor((room * dpr) / span));
  cv.width = cv.height = span * px;
  cv.style.width = cv.style.height = `${(span * px) / dpr}px`;
  const g = cv.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = "#000000";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (code.isDark(r, c)) g.fillRect((c + quiet) * px, (r + quiet) * px, px, px);
    }
  }
}

/**
 * The design as a link, and the same link as a code to photograph.
 *
 * The fragment is built from the live config every time the sheet opens, so the
 * code cannot describe a design the user has moved on from.
 */
function openShare() {
  const url = shareUrl(cfg);
  const cv = $("shareQr");
  const note = $("shareFail");
  $("shareLink").value = url;
  $("shareSend").hidden = !navigator.share;
  note.hidden = true;
  cv.hidden = false;
  try {
    drawQr(cv, url);
  } catch {
    // One code holds about 2.9 kB at this error-correction level and the text
    // box has no limit, so the library refuses rather than truncating. The link
    // still works; only the picture cannot, and the sheet says so.
    cv.hidden = true;
    note.hidden = false;
    note.textContent = "This design has more text than one QR code can hold. "
      + "Copy the link instead, or save a config file.";
  }
  $("shareDlg").showModal();
}

async function copyShareLink() {
  const link = $("shareLink");
  let copied = false;
  try {
    await navigator.clipboard.writeText(link.value);
    copied = true;
  } catch { /* refused, or no secure context */ }
  if (!copied) {
    // The clipboard API is refused in plenty of webviews; selecting the text is
    // the fallback all of them still honour, and it is also what the user can
    // then copy by hand.
    link.focus();
    link.select();
    try { copied = document.execCommand("copy"); } catch { copied = false; }
  }
  const btn = $("shareCopy");
  btn.textContent = copied ? "Copied" : "Select and copy";
  setTimeout(() => { btn.textContent = "Copy link"; }, 1400);
}

/* ------------------------------------------------------------ config file */

/** Write the current design as the snake_case JSON the CLI reads. */
function saveCfg() {
  const stem = slug((cfg.name || cfg.text.split("\n")[0] || "plate")) || "plate";
  const json = JSON.stringify(toPython(cfg), null, 2);
  saveBlob(new Blob([json], { type: "application/json" }), `${stem}.json`);
}

/**
 * Open a config and adopt it wholesale.
 *
 * Every control binds its value from `cfg` exactly once, at init, and there is
 * no repaint-all to call afterwards. Rather than add one and keep it in step
 * with forty controls forever, the imported config is written to the same
 * localStorage slot a session already restores from and the page reloads. That
 * reuses the boot path that is exercised on every single load, so a control
 * that forgets to repaint cannot exist. The cost is a page reload, which on a
 * local file is one paint.
 *
 * A malformed file never reaches the write, so it leaves the current design
 * untouched instead of replacing it with defaults.
 */
function loadCfg(file) {
  if (!file) return;
  const sel = $("cfgFile");
  file.text().then((text) => {
    const notes = [];
    const next = parseCfg(text, notes);
    // The boot path validates the font when it restores the imported design.
    persistCfg(next);
    if (notes.length) console.info("config import:", notes);
    location.reload();
  }).catch((err) => {
    reportError(err);
  }).finally(() => { sel.value = ""; });
}

const slug = (s) =>
  s.normalize("NFKD").replace(/[^\w\- ]/g, "").trim().replace(/\s+/g, "-").slice(0, 40).toLowerCase();

/* ------------------------------------------------------------------- boot */

(async () => {
  initUI();
  // A share link opened in a tab that already runs the app only changes the
  // fragment, so the page does not reload and the boot path never reads it.
  // Reloading hands it to restoreCfg, the same path a fresh load takes.
  window.addEventListener("hashchange", () => {
    if (readShareHash()) location.reload();
  });
  try {
    font = await loadFont(cfg.font);
    await doBuild();
  } catch (err) {
    console.error(err);
    reportError(err);
  }
  requestAnimationFrame(frame);
})();
