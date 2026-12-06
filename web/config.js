import { DEFAULTS, cleanIcons, foldLegacyIcon, fromPython, looksLikePython } from "./core.js";
import { EMOJI_FONT, fontFiles } from "./fonts.js";

const STORE_KEY = "textplate.cfg.v1";

/**
 * Merge a plain object over the defaults, keeping only keys of the right type.
 *
 * Shared by the boot path and by "Load config", because a file and a saved
 * session are the same shape and two copies of this loop would drift: the
 * version that forgot to run `migrateCfg` would drop a legacy `icon` pair.
 */
function mergeCfg(saved, base = DEFAULTS) {
  if (!saved || typeof saved !== "object") return { ...base };
  const out = { ...base };
  for (const k of Object.keys(base)) {
    if (!(k in saved)) continue;
    if (typeof saved[k] !== typeof base[k]) continue;
    out[k] = saved[k];
  }
  return migrateCfg(saved, out);
}

/**
 * Restore the last session.
 *
 * Only plain values are stored. A user-loaded font cannot be restored (the file
 * itself is gone), so `font` is validated against the built-in list and silently
 * falls back rather than leaving the app pointing at a face it cannot load.
 */
export function restoreCfg() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { /* private mode */ }
  const out = mergeCfg(saved);
  // A saved config can name a font that is no longer offered — the emoji face
  // used to be selectable as "Emoji only", and earlier builds let you load your
  // own file under its filename. Neither appears in the picker any more, so
  // snapping them to the default is what keeps the label, the list and the
  // model describing the same font.
  if (!Object.prototype.hasOwnProperty.call(fontFiles, out.font) || out.font === EMOJI_FONT) {
    out.font = DEFAULTS.font;
  }
  return out;
}

/**
 * Bring an older saved config forward.
 *
 * A config written before the four slots has one `icon` and one `iconSide` and
 * no `icons` map. `foldLegacyIcon` moves that pair onto the map, and it is
 * called here on the SAVED object rather than on the merge result — `icons` is
 * always present after merging in the defaults, so the merged object cannot
 * tell an old save from a new one.
 *
 * A save that HAS an `icons` key owns its slots, even when all four are empty.
 * Without that check an intentionally blank keychain would come back with the
 * default heart on the left.
 */
function migrateCfg(saved, out) {
  const folded = foldLegacyIcon(saved);
  if (folded && folded.icons) out.icons = cleanIcons(folded.icons);
  delete out.icon;
  delete out.iconSide;
  // The retired mode is folded on the SAVED object too: merging in the defaults
  // first would hide it, since `mode` is always present afterwards.
  if (saved && saved.mode === "floating") out.mode = "raised";
  // Same reason for the retired size flag: `mergeCfg` copies `sizeLine1` from a
  // saved config but leaves `sizeLine2` at its default, so a design that asked
  // for one size would come back with two different ones.
  if (saved && saved.sizeAuto) out.sizeLine2 = out.sizeLine1;
  delete out.sizeAuto;
  return out;
}

export function persistCfg(config) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch { /* private mode */ }
}

/** Read a design JSON file from the CLI or an older browser build. */
export function parseCfg(text, notes) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("that file is not JSON"); }
  // The CLI stores ring_slot as a ratio of the hole diameter. Browser configs
  // store ringSlot in millimetres.
  return looksLikePython(data) ? fromPython(data, notes) : mergeCfg(data);
}
