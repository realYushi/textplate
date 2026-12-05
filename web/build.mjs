#!/usr/bin/env node
/**
 * Bundle the whole app into ONE self-contained HTML file: libraries, fonts and
 * code are inlined, so dist/keygen.html opens straight from disk (file://) with
 * no server and no network access.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(here, p), "utf8");

const html = read("index.html");
const core = read("core.js");
const app = read("app.js");

/* ---- fonts -> data URLs, keyed by the names app.js asks for ---- */
/*
 * Text fonts are base64'd as-is (they are small). The emoji font is ~2 MB of
 * outlines and base64 alone would add 33%, so it is stored pre-deflated and
 * tagged `;deflate` — `loadFont` inflates it with fflate before parsing.
 */
const fontDir = path.join(here, "fonts");
const fontFiles = fs.readdirSync(fontDir).filter((f) => /\.(ttf|otf)$/i.test(f));
const fontMap = {};
const EMOJI_FONT = "NotoEmoji";
for (const f of fontFiles) {
  const name = f.replace(/^f_/, "").replace(/\.(ttf|otf)$/i, "");
  const buf = fs.readFileSync(path.join(fontDir, f));
  if (name === EMOJI_FONT) {
    // RAW deflate: fflate.inflateSync expects no zlib header/adler32 wrapper.
    const packed = zlib.deflateRawSync(buf, { level: 9 });
    fontMap[name] = "data:font/ttf;deflate;base64," + packed.toString("base64");
    console.log(
      `  emoji font: ${(buf.length / 1e6).toFixed(2)} MB -> ` +
      `${(packed.length / 1e6).toFixed(2)} MB deflated ` +
      `(${(fontMap[name].length / 1e6).toFixed(2)} MB in the bundle)`,
    );
  } else {
    fontMap[name] = "data:font/ttf;base64," + buf.toString("base64");
  }
}

/* ---- libraries, in classic-script order ---- */
const libs = ["clipper.js", "opentype.min.js", "earcut.min.js", "fflate.min.js"]
  .map((f) => `<script>/* ${f} */\n${read("libs/" + f)}\n</script>`)
  .join("\n");

/* ---- core.js becomes a module that registers itself on window.keygenCore ---- */
const CORE_EXPORTS = [
  "DEFAULTS", "buildModel", "extrudePart", "mergeMeshes", "prepareScene",
  "renderPreview", "toBinarySTL", "toOBJ", "toMTL", "to3MF", "hexRgb",
  "groupRings", "triangulateGrouped", "offset", "boolOp", "bounds", "clean",
  "dropPinholes", "shapeText", "makeIcon", "iconText", "scalePolys", "translate",
  "ICONS", "PLACEHOLDER_TEXT",
  "glyphRuns", "applyLigatures", "segmentEmoji", "hasEmoji",
];
const coreSrc = core.replace(/^export\s+(function|const|class|let)/gm, "$1")
  + `\nwindow.keygenCore = { ${CORE_EXPORTS.join(", ")} };\n`;

/*
 * app.js: rewrite its import into a destructure of the global. The destructured
 * names are derived from the import statement itself, so adding an export to
 * the app never silently yields `undefined` after bundling.
 */
const appSrc = app
  .replace(/import\s*\{([^}]*)\}\s*from\s*["']\.\/core\.js["'];?/s, (_m, names) => {
    const clean = names.split(",").map((n) => n.trim()).filter(Boolean);
    const missing = clean.filter((n) => !CORE_EXPORTS.includes(n));
    if (missing.length) throw new Error(`app.js imports non-exported: ${missing.join(", ")}`);
    return `const { ${clean.join(", ")} } = window.keygenCore;`;
  })
  .replace(/const FONT_DIR = "fonts\/";\s*\n/, "")
  .replace(/const fontFiles = \{[^}]*\};/s,
    "const fontFiles = " + JSON.stringify(fontMap) + ";")
  .replace(/async function loadFont\(name, url = FONT_DIR \+ \(fontFiles\[name\] \|\| ""\)\) \{/,
    "async function loadFont(name, url = fontFiles[name]) {");

if (appSrc.includes("from \"./core.js\"") || appSrc.includes("from './core.js'")) {
  throw new Error("app.js import was not rewritten");
}
// Strip BOTH comment forms before looking for module syntax. Only block
// comments were skipped at first, so a line comment that merely used the word
// "export" in a sentence failed the build — and the message sent you looking for
// an import that was not there.
const withoutComments = appSrc
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|\s)\/\/[^\n]*/g, "$1");
if (/\b(import|export)\s/.test(withoutComments)) {
  throw new Error("app.js still has module syntax after rewriting");
}

// NOTE: every replacement is a function, so `$&`/`$'` inside the inlined code
// is emitted literally instead of being treated as a replacement pattern.
const inject = `${libs}
<script>
${coreSrc}
</script>
<script>
(() => {
${appSrc}
})();
</script>`;

const out = html
  .replace(/<script src="libs\/[^"]+"><\/script>\s*/g, () => "")
  .replace('<script type="module" src="app.js"></script>', () => inject);

const distDir = path.join(here, "dist");
fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, "keygen.html");
fs.writeFileSync(outPath, out);

const kb = (n) => (n / 1024).toFixed(0) + " KB";
console.log(`wrote ${path.relative(process.cwd(), outPath)} (${kb(Buffer.byteLength(out))})`);
console.log(`  fonts inlined: ${Object.keys(fontMap).join(", ")}`);
console.log("open it with:  open dist/keygen.html   (no server needed)");
