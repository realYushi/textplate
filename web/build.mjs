#!/usr/bin/env node
/**
 * Bundle the whole app into ONE self-contained HTML file: libraries, fonts and
 * code are inlined, so dist/textplate.html opens straight from disk (file://) with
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
const icons = read("icons.js");

/* ---- fonts -> data URLs, keyed by the names app.js asks for ---- */
/*
 * Every font is stored pre-deflated and tagged `;deflate`; `loadFont` inflates
 * it with fflate before parsing. This is not only for the emoji face: TrueType
 * outlines are mostly repeated table data, so the whole set compresses ~46%
 * (2.41 MB of TTF -> 1.74 MB of base64, against 3.21 MB base64'd raw), and the
 * built file has to fit on a USB stick and open instantly.
 */
const fontDir = path.join(here, "fonts");
const fontFiles = fs.readdirSync(fontDir).filter((f) => /\.(ttf|otf)$/i.test(f));
const fontMap = {};
const EMOJI_FONT = "NotoEmoji";
let fontRaw = 0, fontPacked = 0;
for (const f of fontFiles) {
  const name = f.replace(/^f_/, "").replace(/\.(ttf|otf)$/i, "");
  const buf = fs.readFileSync(path.join(fontDir, f));
  // RAW deflate: fflate.inflateSync expects no zlib header/adler32 wrapper.
  const packed = zlib.deflateRawSync(buf, { level: 9 });
  fontMap[name] = "data:font/ttf;deflate;base64," + packed.toString("base64");
  fontRaw += buf.length;
  fontPacked += fontMap[name].length;
  if (name === EMOJI_FONT) {
    console.log(
      `  emoji font: ${(buf.length / 1e6).toFixed(2)} MB -> ` +
      `${(packed.length / 1e6).toFixed(2)} MB deflated ` +
      `(${(fontMap[name].length / 1e6).toFixed(2)} MB in the bundle)`,
    );
  }
}
console.log(
  `  ${fontFiles.length} fonts: ${(fontRaw / 1e6).toFixed(2)} MB raw -> ` +
  `${(fontPacked / 1e6).toFixed(2)} MB inlined`,
);

/*
 * The font table in app.js and the files on disk are two lists that have to
 * agree, and nothing enforced it: a font added to the table without its TTF is
 * silently absent from the picker, and a TTF dropped in without a table entry is
 * inlined and unreachable. Both are one line to fix and invisible otherwise.
 */
{
  const declared = [...app.matchAll(/^\s{2}([A-Za-z0-9]+): "f_/gm)].map((m) => m[1]);
  const onDisk = fontFiles
    .filter((f) => f.startsWith("f_"))
    .map((f) => f.replace(/^f_/, "").replace(/\.(ttf|otf)$/i, ""));
  const missing = declared.filter((n) => !onDisk.includes(n));
  const unlisted = onDisk.filter((n) => !declared.includes(n));
  if (missing.length || unlisted.length) {
    if (missing.length) console.error(`  ! in the font table but no file: ${missing.join(", ")}`);
    if (unlisted.length) console.error(`  ! file on disk but not in the table: ${unlisted.join(", ")}`);
    process.exit(1);
  }
}

/* ---- libraries, in classic-script order ---- */
const libs = ["clipper.js", "opentype.min.js", "earcut.min.js", "fflate.min.js"]
  .map((f) => `<script>/* ${f} */\n${read("libs/" + f)}\n</script>`)
  .join("\n");

/* ---- core.js becomes a module that registers itself on window.textplateCore ---- */
const CORE_EXPORTS = [
  "DEFAULTS", "buildModel", "extrudePart", "mergeMeshes", "prepareScene",
  "renderPreview", "screenGuide", "autoFit", "toBinarySTL", "toOBJ", "toMTL", "to3MF", "hexRgb",
  "groupRings", "triangulateGrouped", "offset", "boolOp", "bounds", "clean",
  "dropPinholes", "shapeText", "makeIcon", "iconText", "iconIsWord", "scalePolys", "translate",
  "iconSlots", "cleanIcons", "hasIcons", "ICON_SIDES", "foldLegacyIcon",
  "ICONS", "PLACEHOLDER_TEXT",
  "glyphRuns", "applyLigatures", "segmentEmoji", "hasEmoji",
  "fromPython", "toPython", "looksLikePython",
];
const coreSrc = core.replace(/^export\s+(function|const|class|let)/gm, "$1")
  + `\nwindow.textplateCore = { ${CORE_EXPORTS.join(", ")} };\n`;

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
    return `const { ${clean.join(", ")} } = window.textplateCore;`;
  })
  // icons.js is a plain data module with one binding; inlining it costs less
  // than a second global, and there is nothing in it that needs a scope.
  .replace(/import\s*\{\s*ICON_GROUPS\s*\}\s*from\s*["']\.\/icons\.js["'];?/,
    () => icons.replace(/^export\s+/gm, ""))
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
const outPath = path.join(distDir, "textplate.html");
fs.writeFileSync(outPath, out);

// A second copy under the name every static host serves by default. The file is
// the same bytes; without this, "upload this folder to Cloudflare Pages (or any
// static host)" lands on a directory listing, and the fix is either a _redirects
// file or a rename by hand — both of which are easy to forget and silently ship
// a broken URL. Kept rather than renamed because the README tells people to
// `open dist/textplate.html`, and that path should keep working.
fs.writeFileSync(path.join(distDir, "index.html"), out);

const kb = (n) => (n / 1024).toFixed(0) + " KB";
console.log(`wrote ${path.relative(process.cwd(), outPath)} (${kb(Buffer.byteLength(out))})`);
console.log(`  fonts inlined: ${Object.keys(fontMap).join(", ")}`);
console.log("open it with:  open dist/textplate.html   (no server needed)");
console.log("host it with:  dist/index.html is the same bytes for a static host");
