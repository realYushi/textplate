/* share.js — a design as a link, and a link back into a design.
 *
 * Why this exists: the app is opened from a link, and on a phone that link is
 * usually inside someone else's browser (Facebook, Instagram, Messenger). Those
 * webviews block the file download the export uses, so the design cannot leave
 * the phone as a file. A link can. The link is also a QR code, which is the one
 * thing a screenshot carries through a chat app intact.
 *
 * The payload rides in the fragment, so no server sees it, it works from a
 * static host, and a realistic design is a 120-character link — one QR code.
 */
import { DEFAULTS, cleanIcons, ICON_SIDES } from "./core.js";

/** Where the link points when the app is a file on disk. */
export const SHARE_BASE = "https://textplate.yushi91.com/";

/** The fragment key. One letter: every byte of the link is a byte of the code. */
export const SHARE_PARAM = "d";

/** The payload format this build writes. A link outlives the build that wrote it. */
export const SHARE_VERSION = "1";

const isColor = (key) => key.endsWith("Color");

/**
 * `encodeURIComponent`, but with non-ASCII left as raw UTF-8.
 *
 * An emoji is 12 characters percent-encoded and 4 bytes raw, and every byte of
 * the link is a byte of the QR code. Only runs of escapes for bytes 0x80–0xFF
 * are undone, so `~ = % # |`, spaces and newlines stay escaped. Browsers accept
 * raw non-ASCII after the `#`, and `decodeURIComponent` returns it unchanged, so
 * links already sent with escapes still open.
 */
function escapeAscii(s) {
  return encodeURIComponent(s).replace(/(?:%[89A-F][0-9A-F])+/g, (m) => {
    try { return decodeURIComponent(m); } catch { return m; }
  });
}

/**
 * Compare a design value with its default.
 *
 * `icons` is the only object in the config, so JSON is the whole comparison:
 * `cleanIcons` gives all four sides in a fixed order, which makes the string
 * canonical and keeps the key order from leaking into the payload.
 */
function isDefault(key, v) {
  const d = DEFAULTS[key];
  if (key === "icons") return JSON.stringify(cleanIcons(v)) === JSON.stringify(cleanIcons(d));
  return v === d;
}

function encodeValue(key, v) {
  if (key === "icons") {
    const slots = cleanIcons(v);
    return ICON_SIDES.map((s) => escapeAscii(slots[s])).join("|");
  }
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") return String(v);
  // A filament colour is always `#RRGGBB`, and the hash is one byte of noise in
  // a payload that is measured in bytes.
  if (isColor(key) && /^#[0-9a-f]{6}$/i.test(v)) return v.slice(1);
  // `~` separates fields and `encodeURIComponent` leaves it alone, so it is the
  // one character that has to be escaped by hand. Everything else a text field
  // can hold (newline, emoji, `=` and `%`) is already escaped by that call.
  return escapeAscii(v).replace(/~/g, "%7E");
}

/**
 * The current design as the payload behind `#d=`, delta-encoded against the
 * defaults so a link carries only what the user changed.
 *
 * Field names, not indices: a link outlives the build that wrote it, and an
 * index would quietly start meaning a different setting the first time a field
 * is inserted into `DEFAULTS`. The cost is about eight bytes per changed field
 * and the measured payload is 85 to 180 characters for real designs.
 *
 * The leading version makes an untouched default design a real payload (`1`)
 * instead of an empty one, and gives a future format a way to be refused rather
 * than misread.
 */
export function encodeShare(cfg) {
  const parts = [SHARE_VERSION];
  for (const key of Object.keys(DEFAULTS)) {
    const v = cfg[key];
    if (v === undefined || isDefault(key, v)) continue;
    parts.push(`${key}=${encodeValue(key, v)}`);
  }
  return parts.join("~");
}

/** One decoded field, or `undefined` when the payload cannot mean anything. */
function decodeValue(key, raw) {
  if (key === "icons") {
    // Copying a link out of the address bar, or sending it through a chat app
    // that normalises URLs, turns the `|` between slots into `%7C`. Splitting on
    // the literal only would put all four icons into the left slot, where the
    // font draws the separators as bars.
    const parts = raw.split(/\||%7C/i);
    const out = {};
    for (let i = 0; i < ICON_SIDES.length; i++) {
      out[ICON_SIDES[i]] = decodeURIComponent(parts[i] || "");
    }
    return cleanIcons(out);
  }
  if (typeof DEFAULTS[key] === "boolean") return raw === "1" ? true : raw === "0" ? false : undefined;
  if (typeof DEFAULTS[key] === "number") {
    const n = Number(raw);
    return raw !== "" && Number.isFinite(n) ? n : undefined;
  }
  if (isColor(key) && /^[0-9a-f]{6}$/i.test(raw)) return `#${raw}`;
  return decodeURIComponent(raw);
}

/**
 * The design inside a payload, as a plain object of changed fields.
 *
 * Unknown fields are dropped rather than refused: a link written by a later
 * build still opens, just without whatever that build added. A payload in a
 * format this build does not know throws, so the caller falls back to the saved
 * design instead of loading a nonsense one. A broken percent-escape throws too.
 */
export function decodeShare(payload) {
  const parts = String(payload).split("~");
  if (parts[0] !== SHARE_VERSION) throw new Error(`unknown share format ${JSON.stringify(parts[0])}`);
  const out = {};
  for (const pair of parts.slice(1)) {
    const at = pair.indexOf("=");
    if (at < 1) continue;
    const key = pair.slice(0, at);
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) continue;
    const v = decodeValue(key, pair.slice(at + 1));
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/**
 * The absolute link for a design.
 *
 * Hosted, it is the page's own URL, so a fork or a self-hosted copy shares a
 * link that resolves. Opened from disk it cannot be — `file:///Users/you/…` is
 * nobody else's path — so the public one is used instead.
 */
export function shareUrl(cfg, base = null) {
  const at = base ?? (location.protocol === "file:" ? SHARE_BASE : location.href.split(/[?#]/)[0]);
  return `${at}#${SHARE_PARAM}=${encodeShare(cfg)}`;
}

/** The payload in a URL fragment, or null when there is none. */
export function readShareHash(hash = location.hash) {
  const m = /^#([^=]*)=(.*)$/.exec(hash || "");
  return m && m[1] === SHARE_PARAM ? m[2] : null;
}
