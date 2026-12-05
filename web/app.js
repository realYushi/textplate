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
  toBinarySTL, toOBJ, toMTL, to3MF, hexRgb, ICONS, makeIcon, iconText, hasEmoji,
  PLACEHOLDER_TEXT,
} from "./core.js";

const $ = (id) => document.getElementById(id);
const FONT_DIR = "fonts/";
const EMOJI_FONT = "NotoEmoji";
const fontFiles = {
  DynaPuff: "f_DynaPuff.ttf",
  LuckiestGuy: "f_LuckiestGuy.ttf",
  TitanOne: "f_TitanOne.ttf",
  Fredoka: "f_Fredoka.ttf",
  Chewy: "f_Chewy.ttf",
  Righteous: "f_Righteous.ttf",
  BubblegumSans: "f_BubblegumSans.ttf",
  NotoEmoji: "NotoEmoji.ttf",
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

async function loadFont(name, url = FONT_DIR + (fontFiles[name] || "")) {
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

const STORE_KEY = "keygen.cfg.v1";

/**
 * Restore the last session.
 *
 * Only plain values are stored. A user-loaded font cannot be restored (the file
 * itself is gone), so `font` is validated against the built-in list and silently
 * falls back rather than leaving the app pointing at a face it cannot load.
 */
function restoreCfg(base) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { /* private mode */ }
  if (!saved || typeof saved !== "object") return { ...base };
  const out = { ...base };
  for (const k of Object.keys(base)) {
    if (!(k in saved)) continue;
    const want = typeof base[k];
    if (typeof saved[k] !== want) continue;
    out[k] = saved[k];
  }
  if (!Object.prototype.hasOwnProperty.call(fontFiles, out.font) && out.font !== EMOJI_FONT) {
    out.font = base.font;
  }
  return out;
}

function persistCfg() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch { /* private mode */ }
}

const cfg = restoreCfg(DEFAULTS);

/**
 * Which level of the interface is showing.
 *
 * "simple" is the same app with defaulted rows hidden, not a reduced feature
 * set: every value keeps its meaning and keeps working, and the advanced rows
 * come back exactly as configured. Stored separately from `cfg` because it is a
 * view preference, not part of the design.
 */
const UI_KEY = "keygen.ui";
function readUiMode() {
  try {
    const v = localStorage.getItem(UI_KEY);
    if (v === "adv" || v === "simple") return v;
  } catch { /* private mode */ }
  return "simple";
}
let uiMode = readUiMode();

function applyUiMode(mode, save = true) {
  uiMode = mode === "adv" ? "adv" : "simple";
  document.body.classList.toggle("adv", uiMode === "adv");
  for (const b of $("uimode").children) {
    const on = b.dataset.v === uiMode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  }
  // The visible page changes, so the panel's scroll position is meaningless —
  // and jumping to the top is what someone switching level expects.
  const sc = document.querySelector(".scroll");
  if (sc) sc.scrollTop = 0;
  if (save) { try { localStorage.setItem(UI_KEY, uiMode); } catch { /* private mode */ } }
}
let font = null;
let emojiFont = null;
let model = null;
let parts3d = [];
let scene = null;
let azimuth = 20, elevation = 26, zoom = 1;
// Pan is a fraction of the viewport, not a world offset: the renderer re-fits the
// scene to the canvas every frame, so only a normalised value survives a resize.
let panX = 0, panY = 0;
let spin = false;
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
const THEME_KEY = "keygen.theme";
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

const bindRange = (id, key, fmt = (v) => v.toFixed(2), scale = 1) => {
  const el = $(id), out = $(id + "v");
  if (out) out.textContent = fmt(cfg[key] * scale);
  el.value = cfg[key];
  el.addEventListener("input", () => {
    cfg[key] = parseFloat(el.value);
    if (out) out.textContent = fmt(cfg[key] * scale);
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
 * A small insert-as-you-go palette. Picking from the OS emoji keyboard works
 * too, but a keychain is usually designed on a desktop, where that thing is
 * buried — and a text box cannot show what the font will actually resolve.
 * Insertion happens at the caret so it composes with typing.
 */
const EMOJI_SETS = [
  "😀 😍 🥳 😎 🤩 🥰 😴 🤔 🫠 😭 😡 🤯 🙃 🥺 😇",
  "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💖 💔 ✨ ⭐ 🌟 🔥 🎈 🎁",
  "🎂 🎉 🎊 🍰 🎄 🎃 🌈 ☀️ 🌙 ⚡ ❄️ 🌸 🌻 🍀 🍕 🦄",
  "👍 👎 ✌️ 🤞 👏 🙌 💪 🤙 🫶 🙏 👀 🧠 🫀 🦷 🦴 👶",
  "🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧",
  "🦄 🐝 🦋 🐢 🐙 🦈 🐬 🐳 🦖 🐉 🦕 🐿️ 🦔 🐦 🐤 🦉",
  "🚗 🚕 🚲 🛵 ✈️ 🚀 🛸 ⛵ 🚂 🚁 🛹 🏍️ 🚜 🚑 🚒 🚓",
  "⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🎳 🎯 🎮 🕹️ 🎲 🎸 🎹 🥁 🎺",
  "🏠 🏰 🗼 🗻 🏔️ 🌋 🏖️ 🏝️ 🌲 🌴 🌵 🍄 🌍 🗺️ 🧭 🕰️",
  "💡 📚 ✏️ 📐 🔧 🔨 ⚙️ 🔬 🔭 💻 📱 ⌨️ 🎧 📷 🎬 🖌️",
];

/**
 * The single picker, whose CONTENTS follow the target switch.
 *
 * One grid in one place beats two grids side by side: the switch says what a
 * tap does, and the tiles show what it can do it with. In text mode that is the
 * curated emoji palette; in icon mode it is the icon presets, drawn from the
 * same outlines the model prints.
 */
async function buildEmojiPicker() {
  const wrap = $("emojipick");
  if (!wrap) return;
  if (!emojiFont) {
    try {
      emojiFont = await loadFont(EMOJI_FONT);
      ICONS._font = emojiFont;
    } catch { /* tiles fall back to text glyphs */ }
  }
  iconPicker = wrap;                 // one element serves both roles
  renderPalette();
}

function renderPalette() {
  const wrap = $("emojipick");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (emojiTarget === "icon") {
    wrap.classList.add("iconpick");
    for (const name of ["none", ...ICONS.presets]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "iconbtn" + (cfg.icon === name ? " on" : "");
      b.dataset.v = name;
      b.title = name === "none" ? "no icon" : iconText(name);
      if (name === "none") b.textContent = "\u2205";
      else b.innerHTML = iconPreviewSvg(iconText(name));
      b.onclick = () => setIcon(name);
      wrap.appendChild(b);
    }
    return;
  }
  wrap.classList.remove("iconpick");
  for (const ch of EMOJI_SETS.join(" ").split(" ").filter(Boolean)) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = ch;
    b.title = ch;
    b.onclick = () => insertEmoji(ch);
    wrap.appendChild(b);
  }
}

/**
 * Where an emoji goes.
 *
 * Two adjacent grids with different destinations and no label was the whole
 * complaint: both looked like "an emoji picker", so tapping one sometimes
 * appended to the text and sometimes replaced the icon. One grid plus this
 * switch means the destination is chosen before the tap, and the header text
 * restates it in words.
 */
let emojiTarget = "text";

function setEmojiTarget(target, save = true) {
  emojiTarget = target === "icon" ? "icon" : "text";
  document.body.classList.toggle("icontarget", emojiTarget === "icon");
  for (const b of $("emojitarget").children) {
    const on = b.dataset.v === emojiTarget;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  }
  const hint = $("emojihint");
  if (hint) {
    hint.textContent = emojiTarget === "icon"
      ? "Taps replace the icon. Only one emoji."
      : "Taps add to the text at the caret.";
  }
  // The field's placeholder has to agree with what a tap does, too.
  const box = $("emojicustom");
  if (box) box.placeholder = emojiTarget === "icon" ? "or type an icon emoji…" : "or type an emoji…";
  if (typeof renderPalette === "function" && $("emojipick")) renderPalette();
  updateIconCurrent();
  if (save) { try { localStorage.setItem("keygen.emojitarget", emojiTarget); } catch { /* private mode */ } }
}

/** One line saying what the icon currently is, since the grid can be scrolled. */
function updateIconCurrent() {
  const el = $("iconcurrent");
  if (!el) return;
  const on = cfg.icon && cfg.icon !== "none";
  // In icon mode the grid already shows the selection, so the line only adds
  // the NAME of the choice (the tiles are drawings). In text mode it is the
  // only place the icon is named at all.
  el.hidden = !on;
  if (on) el.textContent = `Icon: ${iconText(cfg.icon)}${emojiTarget === "icon" ? "" : " (switch to \u201cas icon\u201d to change)"}`;
}

/** Put one emoji where the switch says it belongs. */
function placeEmoji(ch) {
  if (emojiTarget === "icon") {
    setIcon(ch);
  } else {
    insertEmoji(ch);
  }
}

/** Set the icon from any path (a tile, a typed emoji, the random button). */
function setIcon(v) {
  cfg.icon = v || "none";
  if (iconPicker) {
    [...iconPicker.children].forEach((x) => x.classList.toggle("on", x.dataset.v === cfg.icon));
  }
  updateIconCurrent();
  syncIconDependent();
  scheduleBuild(false, 0);
}

/**
 * Every emoji the bundled font can actually draw, harvested from its cmap.
 *
 * The 159 tiles above are a curated palette; "random" should not be limited to
 * them, so the pool is built from the font itself. Ranges cover emoji,
 * dingbats and symbols — the blocks Noto Emoji populates. The 2190-21FF arrow
 * block is deliberately excluded: those are directional glyphs meant to sit in
 * running text, and they read as noise on a keychain.
 * Skin-tone modifiers, variation selectors, ZWJ and tag characters are skipped
 * because they are fragments of a sequence, never a standalone glyph, and
 * regional indicators are skipped for the same reason (a single one draws as a
 * letter box; they are only meaningful as a pair).
 */
const POOL_RANGES = [[0x1f000, 0x1faff], [0x2600, 0x27bf], [0x2b00, 0x2bff]];

let emojiPool = null;

function buildEmojiPool() {
  if (emojiPool) return emojiPool;
  // Do NOT cache an empty result: on a cold start the emoji font may still be
  // loading, and caching [] would make the button dead for the whole session.
  if (!emojiFont || !emojiFont.tables.cmap) return [];
  const map = emojiFont.tables.cmap.glyphIndexMap || {};
  const isFragment = (n) =>
    n === 0x200d || (n >= 0xfe00 && n <= 0xfe0f) || (n >= 0x1f3fb && n <= 0x1f3ff) ||
    (n >= 0x1f1e6 && n <= 0x1f1ff) || (n >= 0xe0020 && n <= 0xe007f);
  const pool = [];
  for (const key of Object.keys(map)) {
    const n = +key;
    if (!map[n] || isFragment(n)) continue;
    if (!POOL_RANGES.some(([a, z]) => n >= a && n <= z)) continue;
    pool.push(String.fromCodePoint(n));
  }
  if (pool.length) emojiPool = pool;
  return pool;
}

/** Insert a random emoji from the font, avoiding an immediate repeat. */
function randomEmoji() {
  const pool = buildEmojiPool();
  if (!pool.length) return;
  let ch = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1 && ch === lastRandom) {
    ch = pool[(pool.indexOf(ch) + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length];
  }
  lastRandom = ch;
  if (emojiTarget === "icon") { setIcon(ch); flashRandom(ch); return; }
  insertEmoji(ch, true);
}

let lastRandom = null;

function insertEmoji(ch, flash = false) {
  const ta = $("text");
  // An unfocused textarea reports selectionStart 0, so a click on the palette
  // would silently prepend to the text. Append instead unless the caret is
  // really inside the field.
  const focused = document.activeElement === ta;
  const at = ta.value.length;
  const start = focused ? (ta.selectionStart ?? at) : at;
  const end = focused ? (ta.selectionEnd ?? at) : at;
  ta.value = ta.value.slice(0, start) + ch + ta.value.slice(end);
  const caret = start + ch.length;
  ta.focus();
  ta.setSelectionRange(caret, caret);
  cfg.text = ta.value;
  interacting = false;
  scheduleBuild(false, 0);
  if (flash) flashRandom(ch);
}

/** A random pick is easy to miss in a wall of emoji, so the button says what it chose. */
function flashRandom(ch) {
  const btn = $("btnRandom");
  if (!btn) return;
  btn.classList.remove("picked");
  void btn.offsetWidth;                     // restart the animation
  btn.classList.add("picked");
  btn.title = `random emoji (R) — last: ${ch}`;
}

/* ------------------------------------------------------------ icon picker */

let iconPicker = null;

/**
 * Render a tile from the SAME 2D geometry the model uses, so the picker can
 * never disagree with the printed shape.
 */
function iconPreviewSvg(text) {
  let polys;
  try {
    polys = makeIcon(text, 1, emojiFont);
  } catch {
    return `<span class="iconface"></span>`;
  }
  const d = polys.map((g) => g.map((r) =>
    "M" + r.map(([x, y]) => `${x.toFixed(3)},${(-y).toFixed(3)}`).join("L") + "Z").join("")).join("");
  // non-zero: emoji outlines overlap, and even-odd would hollow them out
  return `<svg viewBox="-0.62 -0.62 1.24 1.24" aria-hidden="true"><path d="${d}" fill-rule="nonzero"/></svg>`;
}

/* ----------------------------------------------------------- view helpers */

function syncIconDependent() {
  const has = cfg.icon && cfg.icon !== "none";
  $("iconopts").classList.toggle("off", !has);
}

/**
 * The legend is generated from the parts that actually exist, so it never
 * advertises a colour that is not in the model. Colour-only edits call this
 * directly; it is cheap.
 */
function updateLegend() {
  const wrap = $("legend");
  if (!wrap) return;
  if (!parts3d.length) { wrap.innerHTML = ""; return; }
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
  const auto = cfg.sizeAuto;
  $("size2row")?.classList.toggle("off", auto);
  const mOn = !!cfg.magnet;
  ["magnetDiameter", "magnetDepth", "magnetSpacing", "magnetCount"].forEach((id) => {
    $(id)?.closest(".row")?.classList.toggle("off", !mOn);
  });
}

const reveal = () => $("hint")?.classList.add("gone");

function updateModeHint() {
  const hints = {
    raised: "Raised text on a coloured plate — 2 filaments, no supports.",
    engraved: "Text carved into the plate; enable the inlay for a flush second colour.",
    floating: "Just the letters as one solid — no plate, no tab.",
  };
  $("modehint").textContent = hints[cfg.mode] || "";

  // Only dim a row when the value genuinely has no effect in this mode — an
  // enabled-but-ignored control is worse than no control at all.
  //   raised   → relief height is the text height above the plate
  //   engraved → the same field is the carve depth
  //   floating → no plate, so plate height / inlay / relief are all unused
  const floating = cfg.mode === "floating";
  const engraved = cfg.mode === "engraved";
  const dim = (el, off) => {
    if (!el) return;
    el.classList.toggle("off", !!off);
    el.style.opacity = "";
    el.style.pointerEvents = "";
  };
  dim($("inlaywrap"), !engraved);
  dim($("raiseRow"), floating);
  dim($("baseHeight").closest(".row"), floating);
  const label = $("raiseRow").querySelector("span");
  if (label && label.firstChild) {
    label.firstChild.textContent = engraved ? "Engrave depth " : "Relief height ";
  }
}

const initUI = () => {
  initTheme();
  bindText("text", "text");
  bindSelect("font", "font");
  bindRange("sizeLine1", "sizeLine1", (v) => v.toFixed(2) + " mm");
  bindRange("sizeLine2", "sizeLine2", (v) => v.toFixed(2) + " mm");
  bindCheck("sizeAuto", "sizeAuto");
  bindRange("lineGap", "lineGap", (v) => v.toFixed(1) + " mm");
  bindRange("letterSpacing", "letterSpacing", (v) => v.toFixed(2) + " mm");
  bindRange("curveDeg", "curveDeg", (v) => v.toFixed(0) + "°");
  bindSeg("align", "align");
  bindCheck("uppercase", "uppercase");

  buildEmojiPicker();
  $("emojitarget").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (b) setEmojiTarget(b.dataset.v);
  });
  try {
    const saved = localStorage.getItem("keygen.emojitarget");
    if (saved === "icon" || saved === "text") emojiTarget = saved;
  } catch { /* private mode */ }
  setEmojiTarget(emojiTarget, false);
  $("btnRandom").onclick = () => randomEmoji();
  addEventListener("keydown", (e) => {
    if (e.key !== "r" && e.key !== "R") return;
    const t = e.target;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;  // don't hijack typing
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    randomEmoji();
  });
  const custom = $("emojicustom");
  if (custom) {
    custom.value = iconText(cfg.icon) !== cfg.icon ? "" : cfg.icon;
    custom.addEventListener("input", () => {
      const v = custom.value.trim();
      // Typing goes to the same place a tap does, so the two cannot disagree.
      if (emojiTarget === "icon") {
        setIcon(v || "none");
        return;
      }
      // Text target: treat the box as "insert this into the text now", which is
      // what someone typing here while the switch says "into text" means.
      insertEmoji(v);
      custom.value = "";
    });
    custom.addEventListener("change", () => { interacting = false; scheduleBuild(false, 0); });
  }
  bindRange("iconSize", "iconSize", (v) => v.toFixed(1) + " mm");
  bindSelect("iconSide", "iconSide");
  syncIconDependent();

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

  // interface level
  $("uimode").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (b) applyUiMode(b.dataset.v);
  });
  applyUiMode(uiMode, false);   // no write on load: it would store a default

  // tabs — one function for clicks and keys, so the ARIA state and the visual
  // state cannot disagree.
  const selectTab = (b, focus = false) => {
    const tabs = [...$("tabs").children];
    for (const t of tabs) {
      const on = t === b;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;      // roving tabindex: one stop for the group
    }
    document.querySelectorAll(".page").forEach((p) =>
      p.classList.toggle("on", p.id === "page-" + b.dataset.page));
    if (focus) b.focus();
  };
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-page]");
    if (b) selectTab(b);
  });
  $("tabs").addEventListener("keydown", (e) => {
    const tabs = [...$("tabs").children];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let j = null;
    if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    selectTab(tabs[j], true);
  });

  // font file input + drag&drop
  // The visible control is a button; the real input is visually hidden but
  // remains the keyboard- and screen-reader-reachable element.
  $("fontfilebtn").addEventListener("click", () => $("fontfile").click());
  $("fontfile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (f) await useFontFile(f);
  });
  const drop = $("drop");
  addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("on"); });
  addEventListener("dragleave", () => drop.classList.remove("on"));
  addEventListener("drop", async (e) => {
    e.preventDefault(); drop.classList.remove("on");
    const f = [...e.dataTransfer.files].find((x) => /\.(ttf|otf)$/i.test(x.name));
    if (f) await useFontFile(f);
  });

  // view buttons
  $("btnSpin").onclick = () => setSpin(!spin);
  // The view presets re-frame, so they clear any pan as well: after panning to
  // inspect an end, "front" should show the whole piece centred, not the same
  // off-centre crop at a different angle.
  const setView = (az, el, z) => {
    if (spin) setSpin(false);   // a preset is an explicit aim; keep it
    azimuth = az; elevation = el; zoom = z; panX = 0; panY = 0; dirty = true; noteMovement();
  };
  $("btnTop").onclick = () => setView(0, 90, zoom);
  $("btnFront").onclick = () => setView(0, 0, zoom);
  $("btnIso").onclick = () => setView(20, 26, 1);
  $("btn3mf").onclick = () => download("3mf");
  $("btnStl").onclick = () => download("stl");
  $("btnObj").onclick = () => download("obj");
  $("btnAll").onclick = () => download("all");

  updateModeHint();
  $("mode").addEventListener("click", updateModeHint);
  $("sizeAuto").addEventListener("change", syncDependentRows);
  syncDependentRows();
  updateLegend();
};

async function useFontFile(file) {
  const buf = await file.arrayBuffer();
  const parsed = globalThis.opentype.parse(buf);
  const name = file.name.replace(/\.(ttf|otf)$/i, "");
  fontCache.set(name, parsed);
  const sel = $("font");
  if (![...sel.options].some((o) => o.value === name)) {
    sel.append(new Option(name, name));
  }
  sel.value = name;
  cfg.font = name;
  font = parsed;
  // The label doubles as the confirmation that the file was actually picked up;
  // a file dialog that closes with nothing on screen changing reads as a bug.
  const label = $("fontfileName");
  if (label) label.textContent = file.name;
  const btn = $("fontfilebtn");
  if (btn) btn.textContent = name;
  scheduleBuild(false, 0);
}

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

async function doBuild() {
  if (building) { buildAgain = true; return; }
  building = true;
  lastBuildAt = performance.now();
  cv.classList.add("busy");
  const t0 = performance.now();
  const fast = interacting;
  try {
    const wanted = cfg.font;
    font = fontCache.get(wanted) || await loadFont(wanted);
    // Lazily pull in the emoji face the first time the text needs it, so the
    // ~0.9 MB inflate + parse does not tax a plain-lettering session.
    // The icon is an emoji now, so the emoji font is needed for it as well.
    if (!emojiFont && (hasEmoji(cfg.text) || !!iconText(cfg.icon))) {
      emojiFont = await loadFont(EMOJI_FONT);
      ICONS._font = emojiFont;
    }
    // An empty text field is a normal state while the user is retyping, not an
    // error. Freezing the previous model was worse than useless: "Download all"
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
    const tris = scene.count;
    const ms = Math.round(performance.now() - t0);
    lastBuildMs = ms;
    const warn = model.warnings;   // an ARRAY; `.length` is used by the legend dot
    const nWarn = warn.length;
    $("stat").innerHTML =
      `<b>${model.info.plateW.toFixed(1)} × ${model.info.plateH.toFixed(1)} × ${model.info.maxZ.toFixed(1)} mm</b>`
      + `<i>·</i>${model.info.parts.length} part${model.info.parts.length > 1 ? "s" : ""}`
      + `<i>·</i><span class="tris">${(tris / 1000).toFixed(1)}k tris</span>`
      + `<i>·</i>${ms} ms${fast ? " (fast)" : ""}`;
    if (emptyModel) {
      $("stat").innerHTML = `<span class="placeholder">No text yet — type something to build a keychain</span>`;
    }
    // Export needs something to export. Disabling the buttons says so up front;
    // a button that looks live and silently does nothing reads as broken.
    for (const id of ["btn3mf", "btnStl", "btnObj", "btnAll"]) {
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
    persistCfg();
    dirty = true;
  } catch (err) {
    console.error(err);
    $("stat").textContent = "⚠️ " + err.message;
  } finally {
    building = false;
    cv.classList.remove("busy");
    if (buildAgain) { buildAgain = false; scheduleBuild(false, 0); }
  }
}

/* ------------------------------------------------------------------- view */

let dragging = false, lastX = 0, lastY = 0, sharpeningTimer = null;
let panning = false;      // right-button drag (or two-finger scroll) moves the view

/**
 * Turn the turntable on or off, keeping the button's highlight in sync.
 *
 * Every path that changes the view goes through here rather than flipping `spin`
 * directly, because the highlight is state, not decoration: leaving it lit while
 * the spin is off tells the user the wrong thing about what the next click does.
 */
function setSpin(on) {
  spin = on;
  $("btnSpin").classList.toggle("primary", spin);
  if (!spin) noteMovement();   // settle back to full resolution when stopped
}

// Panning is stored normalised (fraction of the viewport), so it has to be
// divided by the canvas size in CSS pixels. That makes the drag 1:1 — the model
// keeps up with the pointer regardless of window size — instead of a fixed
// factor that would drift as the window resizes.

cv.addEventListener("contextmenu", (e) => e.preventDefault());

cv.addEventListener("pointerdown", (e) => {
  // Touching the canvas takes over the camera, so the turntable stops. It does
  // not resume on release: once you have aimed the model by hand, a spin
  // restarting a moment later would undo the aim. Press the spin button again.
  if (spin) setSpin(false);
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
  dragging = false; panning = false;
  cv.classList.remove("drag", "pan");
  try { cv.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  sharpeningTimer = setTimeout(() => { if (quality !== 1) { quality = 1; dirty = true; } }, 90);
});
cv.addEventListener("pointercancel", () => {
  dragging = false; panning = false; cv.classList.remove("drag", "pan");
});
cv.addEventListener("pointermove", (e) => {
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
  if (spin) setSpin(false);   // same rule as a drag: touching the view stops it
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

// pinch zoom on trackpads / touch
const touches = new Map();
cv.addEventListener("pointerdown", (e) => touches.set(e.pointerId, e));
cv.addEventListener("pointerup", (e) => touches.delete(e.pointerId));

cv.addEventListener("dblclick", () => { azimuth = 20; elevation = 26; zoom = 1; panX = 0; panY = 0; dirty = true; });

let lastSpin = performance.now();

/**
 * Resolution policy — the second half of the lag fix.
 *
 * Cost is proportional to pixels, and every frame here is a software
 * rasteriser. While the user is moving something (orbit, spin, slider) we draw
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
  if (dragging || spin) {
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
function frame(now) {
  requestAnimationFrame(frame);
  resizeCanvas();
  if (spin) {
    // Same sense as a rightward drag, so releasing mid-spin does not appear to
    // reverse direction.
    azimuth -= (now - lastSpin) * 0.02;
    noteMovement();
  }
  lastSpin = now;
  if (!dirty || !scene) return;
  dirty = false;
  const t0 = performance.now();
  renderPreview(ctx, scene, {
    width: cv.width, height: cv.height,
    azimuth, elevation, zoom, panX, panY,
    bg: stageBg, shadow: stageShadow,
  });
  const work = performance.now() - t0;
  adaptMoveBudget(work);
}

/* --------------------------------------------------------------- download */

function download(kind) {
  if (!parts3d.length || emptyModel) return;
  const stem = slug((cfg.name || cfg.text.split("\n")[0] || "keychain")) || "keychain";
  const btn = $("btnAll");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "…";
  // let the button repaint before the (synchronous) encoder runs
  setTimeout(() => {
    try {
      if (kind === "3mf" || kind === "all") saveBlob(new Blob([to3MF(parts3d, cfg.text)], { type: "model/3mf" }), `${stem}.3mf`);
      if (kind === "stl" || kind === "all") saveBlob(new Blob([toBinarySTL(mergeMeshes(parts3d.map((p) => p.mesh)))], { type: "model/stl" }), `${stem}.stl`);
      if (kind === "obj" || kind === "all") {
        saveBlob(new Blob([toOBJ(parts3d)], { type: "text/plain" }), `${stem}.obj`);
        saveBlob(new Blob([toMTL(parts3d)], { type: "text/plain" }), `${stem}.mtl`);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }, 16);
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}

const slug = (s) =>
  s.normalize("NFKD").replace(/[^\w\- ]/g, "").trim().replace(/\s+/g, "-").slice(0, 40).toLowerCase();

/* ------------------------------------------------------------------- boot */

(async () => {
  initUI();
  try {
    font = await loadFont(cfg.font);
    await doBuild();
  } catch (err) {
    console.error(err);
    $("stat").textContent = "⚠️ " + err.message;
  }
  requestAnimationFrame(frame);
})();
