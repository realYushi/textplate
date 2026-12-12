/* engine/config.js — the config schema and the bridge to the Python CLI's
 * snake_case files. */
import { cleanIcons, foldLegacyIcon } from "./icons.js";

/* ------------------------------------------------- config interchange
 *
 * The CLI (Python, snake_case) and this app (camelCase) implement the same
 * generator twice, and a config written by one was read by the other as "no
 * fields known", silently producing a different keychain. These two functions
 * are this side of the bridge; `textplate/config.py` is the other, and
 * `tests/test_config_map.py` fails when the two tables disagree.
 *
 * One field is not a case change. `ringSlot` is millimetres here and a
 * MULTIPLE of `ringHole` in the CLI, so the number is converted rather than
 * copied: copying turns a 6 mm slot into 28 mm one way and into a sliver the
 * other.
 */
const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
/** Keys only the CLI has. Dropped, with a reason. */
export const PY_ONLY = ["name", "outDir", "preview"];
/** Keys only this app has. Dropped, with a reason. */
export const WEB_ONLY = [
  "scaleHole", "scaleMode", "targetAxis", "targetH", "targetWidth", "targetZ",
];

/** A CLI config object as this app's cfg, plus a note per dropped key. */
/**
 * The retired `floating` mode, folded onto `raised` with a note.
 *
 * Same reason as `_migrate_mode` in `textplate/config.py`: a design saved in
 * that mode is a shape this program no longer makes, and there is no control
 * left to change it back. Mirrored here because a web-format config never goes
 * through the Python reader.
 */
export function migrateMode(cfg, notes = []) {
  if (!cfg || typeof cfg !== "object" || cfg.mode !== "floating") return cfg;
  notes.push("mode 'floating' was removed — using 'raised'");
  return { ...cfg, mode: "raised" };
}

/**
 * Fold the retired `sizeAuto` flag: "one size for every line".
 *
 * Both sliders are always read now, so a design saved with the flag on would
 * silently grow its second line to the stored `sizeLine2`. Copying the first
 * line's size across keeps the shape the author was looking at.
 *
 * Takes the RAW object, before unknown keys are filtered out — otherwise the
 * flag would already be gone and there would be nothing to migrate.
 */
export function migrateSizeAuto(raw, out, notes = []) {
  if (!raw || typeof raw !== "object") return out;
  // The key arrives in either spelling — a CLI file says `size_auto` — so look
  // it up rather than assuming camelCase.
  const key = "sizeAuto" in raw ? "sizeAuto" : ("size_auto" in raw ? "size_auto" : null);
  if (!key) return out;
  if (raw[key]) {
    out.sizeLine2 = out.sizeLine1;
    notes.push("size_auto was removed — both lines use sizeLine1");
  }
  return out;
}

export function fromPython(data, notes = []) {
  if (!data || typeof data !== "object") throw new Error("config must be a JSON object");
  const out = { ...DEFAULTS };
  const src = {};
  for (const [k, v] of Object.entries(data)) {
    const name = camel(k);
    if (name === "sizeAuto") continue; // retired; folded from `data` below
    if (!(name in DEFAULTS)) {
      if (!PY_ONLY.includes(name)) notes.push(`ignored unknown key ${k}`);
      continue;
    }
    src[name] = v;
  }
  const hole = Number(src.ringHole ?? out.ringHole) || 0;
  for (const [name, v] of Object.entries(src)) {
    if (name === "ringSlot") continue;  // unit differs, handled below
    if (name === "icons") { out.icons = cleanIcons(v); continue; }
    const want = typeof out[name];
    if (want === "number") { out[name] = Number(v) || 0; continue; }
    if (want === "boolean") { out[name] = !!v; continue; }
    out[name] = v;
  }
  if ("ringSlot" in src) {
    // mm here, left unrounded: it is a length, and rounding it to six decimals
    // shows up as a slot two nanometres off after a round trip.
    if (hole > 0) out.ringSlot = Number(src.ringSlot) * hole;
    else notes.push("ring_slot ignored: ring_hole is 0");
  }
  // Old CLI files carry one `icon` + `icon_side`; fold them like a saved config.
  const folded = foldLegacyIcon(src);
  if (folded && folded.icons) out.icons = cleanIcons(folded.icons);
  migrateSizeAuto(data, out, notes);
  return migrateMode(out, notes);
}

export function looksLikePython(data) {
  if (!data || typeof data !== "object") return false;
  for (const key of Object.keys(data)) {
    if (key.includes("_")) return true;
    if (key !== key.toLowerCase()) return false;
  }
  return false;
}

/** This app's cfg as the object the CLI reads, with no extra fields. */
export function toPython(cfg) {
  const out = {};
  for (const [k, v] of Object.entries({ ...DEFAULTS, ...cfg })) {
    if (WEB_ONLY.includes(k)) continue;
    out[snake(k)] = k === "icons" ? cleanIcons(v) : v;
  }
  // mm -> multiple of the hole.
  const hole = Number(cfg.ringHole ?? DEFAULTS.ringHole) || 0;
  // mm -> multiple of the hole, unrounded: the ratio is not a distance.
  out.ring_slot = hole > 0 ? Number(cfg.ringSlot ?? DEFAULTS.ringSlot) / hole : 1;
  return out;
}

/* ---------------------------------------------------------- schema + defaults */

/** Shown in the preview (never exported) while the text field is empty. */
export const PLACEHOLDER_TEXT = "textplate";

export const DEFAULTS = {
  // Two lines AND an emoji, because that is the whole point of the text box:
  // the previous single-word default made neither discoverable.
  text: "Happy\nBirthday 🎂",
  font: "DynaPuff",
  sizeLine1: 8,
  sizeLine2: 6,
  letterSpacing: 0,
  lineGap: 1.0,
  uppercase: false,
  align: "center",
  curveDeg: 0,
  outline: 2.0,
  baseHeight: 3.0,
  baseColor: "#D6202A",
  mode: "raised",
  raiseHeight: 0.8,
  textColor: "#FFFFFF",
  // Fill the engraving with the text colour. On by default: an engraved keychain
  // with an empty groove is a single-colour part with a shadow, and the whole
  // point of engraving on a multi-material printer is the second colour sitting
  // flush in the groove.
  inlay: true,
  maxWidth: 0,
  // Target footprint width in mm, 0 = natural size. Unlike `maxWidth` (a hard
  // upper bound that can only shrink) this is BIDIRECTIONAL: it is what a
  // print-oriented "make it 48 mm wide" control needs, and it is enforced by
  // measurement in buildModel().
  targetWidth: 0,
  scale: 1.0,
  // What the size control scales. "object" grows every dimension of the piece —
  // type, outline, plate thickness, relief height, icon, lug wall — so the
  // result is the same shape made bigger. "text" grows only the type, which
  // changes the proportions (thicker outline, thicker plate for the same
  // letter size) and is a different design decision. Dragging a size handle
  // means "make this bigger", so "object" is the default.
  scaleMode: "object",
  // Whether the keyring hole scales with the piece.
  //
  // ON by default: "make this bigger" means the whole thing, hole included, or
  // the result is not the same design at a different size. It was off first, on
  // the theory that the hole is constrained by the split ring rather than by the
  // model — true, but the ring is a 25 mm standard loop and the hole only
  // approaches it at the extremes, so refusing to scale by default fought the
  // common case to protect an unusual one. The thin-lug warning below still
  // covers the case where scaling shrinks the wall too far.
  scaleHole: true,
  // Which dimension the "exact size" control solves for. All three are just
  // measures of the same piece, and all three are affine in the object scale, so
  // the same two-probe solve works for each — the only thing that changes is
  // which number is read back.
  targetAxis: "w",
  targetH: 0,
  targetZ: 0,
  // One glyph per side, each independently empty. The four sides used to be
  // four POSITIONS for a single glyph, which meant "a cat on the left and a
  // moon above" was not expressible. Now a side holds whatever is in it, and an
  // empty string means no icon there. `ICON_SIDES` is the display order, so the
  // picker, the model and the fit calculation iterate one list instead of each
  // having its own idea of what the sides are.
  icons: { left: "heart", right: "", top: "", bottom: "" },
  iconSize: 11,
  iconColor: "#FFFFFF",
  iconGap: 1.2,
  iconHeight: 0,
  ring: true,
  ringStyle: "tab",
  ringSide: "left",
  ringHole: 4.0,
  ringWall: 2.4,
  ringSlot: 7.0,
  magnet: false,
  magnetDiameter: 6,
  magnetDepth: 2,
  magnetCount: 1,
  magnetSpacing: 20,
};
