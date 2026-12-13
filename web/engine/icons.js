/* engine/icons.js — an icon is an emoji from the shipped font: the legacy name
 * table, the four configurable slots, shaping and placement beside the text. */
import { bounds, boolOp, scalePolys, translate, weldContours } from "./geometry.js";
import { hasEmoji, rideArc, shapeText } from "./typography.js";


/**
 * The icon IS an emoji — there is no second icon set to maintain.
 *
 * Icons used to be 16 hand-drawn SVG paths. Every one of them already existed
 * as a better-drawn emoji in the font we ship, so those paths were duplicated
 * artwork: two sets to keep visually consistent, and the hand-drawn ones could
 * not be swapped for anything outside their table. An icon is now any emoji.
 */
export const ICONS = {};

/* Every entry below is a legacy name -> glyph alias; the picker itself is
 * `ICON_GROUPS` in icons.js, baked from the font by _presets.mjs. These are kept
 * so a config saved by an old build ("star", "heart") still resolves to the
 * emoji it meant, and so `iconText()` can fall back to a bare emoji.
 * New tiles go in _presets.mjs, not here.
 *
 * The Python CLI has its own icon set (procedural shapely shapes, `textplate
 * icons`), and the two only overlapped by accident. A config written by
 * `python -m textplate make --icon paw` says `"icon": "paw"`, and the web app had
 * no alias for it, so `iconText()` returned the string "paw" and the font
 * happily shaped the three LETTERS p-a-w into an icon band. Nothing failed: it
 * built a keychain with the word "paw" squeezed beside the name. The six names
 * below close that hole with the closest glyph that clears the 0.45 mm probe at
 * the default size. They are not pixel-matches of the shapely shapes — a paw is
 * a paw — but a config is now portable without changing the artwork system.
 * `_test.mjs` asserts every Python name resolves to a glyph and prints. */
ICONS.glyphs = {
  /* U+2665 (BLACK HEART SUIT) rather than U+2764. Noto Emoji's monochrome face
   * has no COLR/CPAL/SVG table, so it expresses colour where it needs to with a
   * HATCH fill: U+2764 comes out of the font as a heart outline plus eight thin
   * vertical slivers, and so did the extruded keychain icon — the default model
   * looked striped. U+2665 is a single solid contour (1 ring, 24 points).
   * Checked across the whole emoji block with a hatch signature (>1 hole over
   * 45% of the exterior, plus >=3 slivers of aspect >=4:1): 86 of 3520 glyphs
   * hatch, and no preset besides `heart` is among them. */
  heart: "\u2665", star: "\u{1f31f}", sparkle: "\u2728", moon: "\u{1f319}",
  crown: "\u{1f451}", bolt: "\u26a1", rainbow: "\u{1f308}", clover: "\u{1f340}",
  bear: "\u{1f43b}", cat: "\u{1f431}", unicorn: "\u{1f984}", flower: "\u{1f33c}",
  cake: "\u{1f382}", gift: "\u{1f381}", party: "\u{1f389}", rocket: "\u{1f680}",
  /* Python-only names, so its saved configs load here. `lightning` is the one
   * the old web set already had as `bolt`; `crescent-star` is `moon` here, since
   * the bundled face has no moon-with-star at printable weight. */
  paw: "\u{1f43e}", circle: "\u26ab", note: "\u{1f3b5}", smile: "\u{1f600}",
  sun: "\u2600\ufe0f", lightning: "\u26a1", "crescent-star": "\u{1f319}",
};

/**
 * Shape one emoji (or a short sequence) into icon polygons.
 *
 * `size` is the longest axis in mm — the same contract the hand-drawn icons
 * had, so every icon placement path keeps working unchanged. Emoji advances are
 * wider than the em box, so the fit is measured on the real outline instead of
 * being derived from the advance.
 */
export function makeIcon(icon, size, emojiFont = null, textFont = null) {
  const font = emojiFont || ICONS._font;
  if (!font) throw new Error("icon needs the emoji font");
  const text = String(icon || "").trim();
  if (!text) throw new Error("empty icon");
  const shaped = shapeText(font, text, { sizeMm: Math.max(size, 0.1), emojiFont: textFont });
  if (!shaped.polys.length) throw new Error(`icon "${text}" has no outline`);
  const bb = bounds(shaped.polys);
  const k = size / Math.max(bb.w, bb.h, 1e-9);
  let polys = scalePolys(shaped.polys, k);
  const bb2 = bounds(polys);
  polys = translate(polys, -(bb2.x0 + bb2.x1) / 2, -(bb2.y0 + bb2.y1) / 2);
  // Relative weld: the icon is scaled to `size`, so a proportional epsilon
  // separates outlines that touch at a single point without moving anything a
  // nozzle could resolve. 0.1% of the icon, floored so tiny icons stay sane.
  return weldContours(polys, Math.max(0.004, size * 0.001));
}

/** Resolve an icon setting ("heart", "none", or a literal emoji) to a string. */
export function iconText(icon) {
  if (!icon || icon === "none") return "";
  return ICONS.glyphs[icon] || icon;
}

/**
 * True when an icon setting resolves to something the font will draw as letters.
 *
 * The field takes any text, so this must stay a warning rather than an error:
 * typing letters is allowed, it just is not an icon. It is how a config from
 * another tool ("paw", before it had an alias) ended up printing its own name.
 */
export function iconIsWord(icon) {
  if (!icon || icon === "none" || ICONS.glyphs[icon]) return false;
  const t = String(icon).trim();
  return /[A-Za-z]/.test(t) && !hasEmoji(t);
}

/**
 * Shape and place one icon on each occupied side.
 *
 * Returns `{left, right, top, bottom}` of polygon sets (or null where the side
 * is empty). Shared by the build and by the max-width estimate so the reserved
 * band and the geometry that actually gets drawn are the same numbers: they
 * used to be computed separately, and the estimate was 1 mm short.
 *
 * `textBounds` is the FLAT text, already scaled by `f`, and the icon is sized
 * with the same factor, so the two stay in proportion as the type shrinks to
 * fit. `arc` is the bend the text took: the icon is placed beside the flat text
 * and then taken onto the same circle, which is what keeps it attached to the
 * word it belongs to instead of hanging off the bounding box of the arch.
 */
export function placeIcons(c, textBounds, f, emojiFont, arc = null, textFont = null) {
  const slots = iconSlots(c);
  const out = { left: null, right: null, top: null, bottom: null };
  const t = textBounds;
  const tx = (t.x0 + t.x1) / 2, ty = (t.y0 + t.y1) / 2;
  for (const side of ICON_SIDES) {
    const glyph = iconText(slots[side]);
    if (!glyph) continue;
    const polys = makeIcon(glyph, c.iconSize * f, emojiFont, textFont);
    const i = bounds(polys);
    const ix = (i.x0 + i.x1) / 2, iy = (i.y0 + i.y1) / 2;
    let placed;
    if (side === "left") placed = translate(polys, t.x0 - c.iconGap - i.w - i.x0, ty - iy);
    else if (side === "right") placed = translate(polys, t.x1 + c.iconGap - i.x0, ty - iy);
    else if (side === "top") placed = translate(polys, tx - ix, t.y1 + c.iconGap - i.y0);
    else placed = translate(polys, tx - ix, t.y0 - c.iconGap - i.h - i.y0);
    out[side] = rideArc(placed, arc);
  }
  return out;
}

/** Union a list of polygon sets (skipping empties). */
export function unionPolys(list) {
  const live = (list || []).filter((p) => p && p.length);
  if (!live.length) return null;
  if (live.length === 1) return live[0];
  let acc = live[0];
  for (let i = 1; i < live.length; i++) acc = boolOp(acc, live[i], "union");
  return acc.length ? acc : null;
}

/** The four sides an icon can sit on, in the order the UI shows them. */
export const ICON_SIDES = ["left", "right", "top", "bottom"];

/** Side names an older config can carry, mapped onto the four above. */
export const LEGACY_SIDES = { "inner-left": "left", "inner-right": "right" };

/**
 * Move a pre-four-slot `icon` / `iconSide` pair onto the `icons` map.
 *
 * Configs written before the slots existed carry one icon and the side it sat
 * on. Folding on read is what lets those files keep working now that the
 * single-icon fields are gone, and doing it at the boundary means no build or
 * draw path has to know the old shape. An explicit non-empty `icons` map wins;
 * only a missing or empty one falls back to the legacy pair, because the CLI
 * used to write `"icons": {}` next to a `--icon`.
 *
 * Returns a new object; the input is not mutated.
 */
export function foldLegacyIcon(saved) {
  if (!saved || typeof saved !== "object") return saved;
  const out = { ...saved };
  const name = typeof out.icon === "string" ? out.icon.trim() : "";
  const want = typeof out.iconSide === "string" ? out.iconSide.trim() : "";
  delete out.icon;
  delete out.iconSide;
  if (!name || name === "none") return out;
  const slots = cleanIcons(out.icons);
  if (ICON_SIDES.some((s) => slots[s])) return out;
  const side = LEGACY_SIDES[want] || want || "left";
  out.icons = ICON_SIDES.includes(side) ? { ...slots, [side]: name } : slots;
  return out;
}

/**
 * Read the icon slots from a config.
 *
 * Returns a fresh object keyed by side, always with all four keys, values
 * trimmed and "none" folded to "". Every caller wants all four sides present,
 * so this is a function rather than a field read — and there is exactly one of
 * it, so a value cannot be normalised two different ways.
 */
export function iconSlots(c) {
  return cleanIcons(c && c.icons);
}

/** True when at least one side holds something the font can draw. */
export function hasIcons(c) {
  const slots = iconSlots(c);
  return ICON_SIDES.some((s) => !!iconText(slots[s]));
}

/**
 * Normalise an icon map: valid sides only, trimmed, "none" folded to "".
 *
 * The model takes whatever it is given, so this is where a hand-written config
 * or a stale saved map gets its edges filed off.
 */
export function cleanIcons(icons) {
  const out = {};
  for (const side of ICON_SIDES) {
    const raw = (icons && icons[side]) || "";
    const v = String(raw).trim();
    out[side] = v === "none" ? "" : v;
  }
  return out;
}
