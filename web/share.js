/* share.js — a design as a link, and a link back into a design.
 *
 * Why this exists: the app is opened from a link, and on a phone that link is
 * usually inside someone else's browser (Facebook, Instagram, Messenger). Those
 * webviews block the file download the export uses, so the design cannot leave
 * the phone as a file. A link can. The link is also a QR code, which is the one
 * thing a screenshot carries through a chat app intact.
 *
 * The payload rides in the fragment, so no server sees it, it works from a
 * static host, and a realistic design is a 60 to 130 character link — one QR
 * code.
 *
 * The payload is PACKED AND SCRAMBLED, not encrypted. The key below ships in the
 * page, so anyone who reads the source can decode a link. What the scramble buys
 * is that a link stops reading as `text=Marisa~baseColor=1B4EA0` when it is
 * pasted into a chat, and that the person receiving it has to open the app
 * rather than edit the URL by hand. Packing is what makes that affordable: a
 * design is ~60 bytes as fields, so the base64 body is shorter than the readable
 * text form it replaced, even after the scramble.
 */
import { DEFAULTS, cleanIcons, ICON_SIDES } from "./core.js";

/** Where the link points when the app is a file on disk. */
export const SHARE_BASE = "https://textplate.yushi91.com/";

/** The fragment key. One letter: every byte of the link is a byte of the code. */
export const SHARE_PARAM = "d";

/** Marks a packed payload. `1` and `1~…` are the readable format this replaced. */
export const SHARE_VERSION = "2";

const isColor = (key) => key.endsWith("Color");

/**
 * The fields a link carries, in the order their indices mean.
 *
 * APPEND ONLY. An index is what a link stores, so inserting a name in the middle
 * would silently turn every old link's `sizeLine1` into whatever moved into its
 * place. The order is therefore written out here rather than taken from
 * `DEFAULTS`, and `_test.mjs` fails if this list and `DEFAULTS` disagree.
 */
const FIELDS = [
  "text", "font", "sizeLine1", "sizeLine2", "letterSpacing", "lineGap",
  "uppercase", "align", "curveDeg", "outline", "baseHeight", "baseColor",
  "mode", "raiseHeight", "textColor", "inlay", "maxWidth", "targetWidth",
  "scale", "scaleMode", "scaleHole", "targetAxis", "targetH", "targetZ",
  "icons", "iconSize", "iconColor", "iconGap", "iconHeight", "ring",
  "ringStyle", "ringSide", "ringHole", "ringWall", "ringSlot", "magnet",
  "magnetDiameter", "magnetDepth", "magnetCount", "magnetSpacing",
];

const INDEX = new Map(FIELDS.map((name, i) => [name, i]));

/** How one field goes into the byte stream, read from its default's type. */
const KIND = FIELDS.map((name) => {
  const d = DEFAULTS[name];
  if (name === "icons") return "icons";
  if (typeof d === "boolean") return "bool";
  if (typeof d === "number") return "num";
  if (isColor(name)) return "color";
  return "text";
});

/**
 * Numbers are stored in thousandths.
 *
 * A millimetre is the unit of every size here and the UI steps in hundredths, so
 * thousandths is already finer than the machine can cut and leaves room for a
 * config written by the CLI. Rounding happens once, on the way in, so what a
 * link carries is exactly what the app shows afterwards.
 */
const NUM_SCALE = 1000;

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

/* ------------------------------------------------------------ byte plumbing */

function putVarint(out, n) {
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
}

/** Read one varint, advancing `at`. Throws when the bytes run out mid-number. */
function getVarint(bytes, at) {
  let n = 0, mul = 1, b;
  do {
    if (at.i >= bytes.length) throw new Error("share payload ends mid-number");
    b = bytes[at.i++];
    n += (b & 0x7f) * mul;
    mul *= 0x80;
    if (mul > 2 ** 49) throw new Error("share payload has an oversized number");
  } while (b & 0x80);
  return n;
}

const utf8 = (s) => new TextEncoder().encode(s);
const fromUtf8 = (b) => new TextDecoder().decode(b);

function putString(out, s) {
  const b = utf8(s);
  putVarint(out, b.length);
  for (const byte of b) out.push(byte);
}

function getString(bytes, at) {
  const n = getVarint(bytes, at);
  if (at.i + n > bytes.length) throw new Error("share payload ends mid-text");
  const s = fromUtf8(bytes.subarray(at.i, at.i + n));
  at.i += n;
  return s;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b === undefined) break;
    out += B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c === undefined) break;
    out += B64[c & 63];
  }
  return out;
}

function fromBase64(text) {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let acc = 0, bits = 0, n = 0;
  for (const ch of text) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error(`share payload has a bad character ${JSON.stringify(ch)}`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/**
 * The scramble. Symmetric, so decoding runs the same call.
 *
 * A keystream from a fixed 32-bit seed, plus a fixed pad, so the body does not
 * repeat every N bytes and never contains the readable field text. This is
 * obfuscation and is meant to be: the seed is three lines below.
 */
const SEED = 0x2545f491;
const PAD = [0x93, 0x2b, 0x6f, 0xd1, 0x3a, 0x87, 0x55, 0xc4];

function scramble(bytes) {
  const out = new Uint8Array(bytes.length);
  let s = SEED;
  for (let i = 0; i < bytes.length; i++) {
    s ^= (s << 13) >>> 0; s >>>= 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0; s >>>= 0;
    out[i] = bytes[i] ^ (s & 0xff) ^ PAD[i & 7];
  }
  return out;
}

/* --------------------------------------------------------------- encoding */

/** True when a field's value has a byte form. The decoder knows no other, and a
 * value it cannot parse would leave the stream misaligned, so it is dropped
 * rather than written as a length-prefixed string of the wrong kind. */
function canEncode(kind, v) {
  if (kind === "num") return Number.isFinite(v);
  if (kind === "color") return /^#[0-9a-f]{6}$/i.test(String(v).trim());
  return true;
}

/** One field's bytes. */
function putValue(out, kind, v) {
  if (kind === "bool") return void out.push(v ? 1 : 0);
  if (kind === "num") {
    const n = Math.round(v * NUM_SCALE);
    return putVarint(out, n >= 0 ? n * 2 : -n * 2 - 1);
  }
  if (kind === "color") {
    const hex = String(v).trim();
    for (let i = 1; i < 7; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return undefined;
  }
  if (kind === "icons") {
    const slots = cleanIcons(v);
    for (const side of ICON_SIDES) putString(out, slots[side]);
    return undefined;
  }
  return putString(out, String(v));
}

/**
 * The current design as the payload behind `#d=`.
 *
 * Only fields that differ from the defaults are written, each as its index and
 * its value, in index order (which is what lets a newer build's link still open
 * in an older one — see `decodeShare`).
 */
export function encodeShare(cfg) {
  const bytes = [];
  for (let i = 0; i < FIELDS.length; i++) {
    const key = FIELDS[i];
    const v = cfg[key];
    if (v === undefined || isDefault(key, v) || !canEncode(KIND[i], v)) continue;
    putVarint(bytes, i);
    putValue(bytes, KIND[i], v);
  }
  return SHARE_VERSION + toBase64(scramble(Uint8Array.from(bytes)));
}

/* --------------------------------------------------------------- decoding */

function getValue(bytes, at, kind) {
  if (kind === "bool") {
    if (at.i >= bytes.length) throw new Error("share payload ends mid-field");
    return bytes[at.i++] === 1;
  }
  if (kind === "num") {
    const z = getVarint(bytes, at);
    const n = z % 2 === 0 ? z / 2 : -(z + 1) / 2;
    return n / NUM_SCALE;
  }
  if (kind === "color") {
    if (at.i + 3 > bytes.length) throw new Error("share payload ends mid-colour");
    const [r, g, b] = bytes.subarray(at.i, at.i + 3);
    at.i += 3;
    return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  }
  if (kind === "icons") {
    const out = {};
    for (const side of ICON_SIDES) out[side] = getString(bytes, at);
    return cleanIcons(out);
  }
  return getString(bytes, at);
}

/**
 * The design inside a payload, as a plain object of changed fields.
 *
 * A packed payload is read field by field until the bytes run out. An index this
 * build does not know means the field was added later, and since fields are
 * written in index order, everything after it was added later too, so the prefix
 * already read is kept and the rest is dropped — a newer link opens here with
 * the settings that exist rather than failing whole.
 *
 * The readable `1~…` format is still read: links in that shape were sent before
 * this build and cannot be reissued. Anything else throws, so the caller falls
 * back to the saved design instead of loading a nonsense one.
 */
export function decodeShare(payload) {
  const text = String(payload ?? "");
  if (/^1(~|$)/.test(text)) return decodeShareText(text);
  if (!text.startsWith(SHARE_VERSION)) throw new Error(`unknown share format ${JSON.stringify(text.slice(0, 2))}`);
  const bytes = scramble(fromBase64(text.slice(SHARE_VERSION.length)));
  const at = { i: 0 };
  const out = {};
  while (at.i < bytes.length) {
    const i = getVarint(bytes, at);
    if (i >= FIELDS.length) return out;
    out[FIELDS[i]] = getValue(bytes, at, KIND[i]);
  }
  return out;
}

/* ------------------------------------------------- readable format, read only */

/** One decoded field of a `1~…` payload, or `undefined` when it means nothing. */
function decodeTextValue(key, raw) {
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

function decodeShareText(payload) {
  const parts = payload.split("~");
  const out = {};
  for (const pair of parts.slice(1)) {
    const at = pair.indexOf("=");
    if (at < 1) continue;
    const key = pair.slice(0, at);
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) continue;
    const v = decodeTextValue(key, pair.slice(at + 1));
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
