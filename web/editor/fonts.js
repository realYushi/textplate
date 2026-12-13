import { EMOJI_FONT, fontUrls } from "../fonts.js";
import { ICONS } from "../core.js";
const fontCache = new Map();
const fontBytes = new Map();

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

export async function loadFont(name, url = fontUrls[name]) {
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
  fontBytes.set(name, buf);
  fontCache.set(name, font);
  return font;
}

// The resize worker needs the same faces as the editor, including offline.
// Share the vendored parser instead of bundling a second copy in the page.
export async function resizeFonts(worker, design, affected, original) {
  const script = document.querySelector('script[src="libs/opentype.min.js"], script[data-src="libs/opentype.min.js"]');
  // A worker on file:// cannot import a blob URL created by the page.
  const parser = script.src || `data:text/javascript,${encodeURIComponent(script.textContent)}`;
  return worker.assess({ design, affected, original, parser,
    font: fontBytes.get(design.font), emoji: fontBytes.get(EMOJI_FONT) });
}

export let emojiFont;
export async function loadEmoji() {
  emojiFont ??= await loadFont(EMOJI_FONT);
  ICONS._font = emojiFont;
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
export async function installFontFaces() {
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
