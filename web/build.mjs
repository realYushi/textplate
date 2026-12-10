#!/usr/bin/env node
/**
 * Bundle the app into a self-contained HTML file that opens from disk.
 * esbuild resolves the JavaScript modules. This script embeds the resulting
 * browser script, stylesheet, vendored libraries, fonts, logo and licences.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { build } from "esbuild";
import { EMOJI_FONT, fontFiles } from "./fonts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, file), "utf8");

const fontDir = path.join(here, "..", "textplate", "fonts");
const onDisk = fs.readdirSync(fontDir).filter((file) => /\.(ttf|otf)$/i.test(file)).sort();
const namesByFile = new Map(Object.entries(fontFiles).map(([name, file]) => [file, name]));
const missing = [...namesByFile.keys()].filter((file) => !onDisk.includes(file));
const unlisted = onDisk.filter((file) => !namesByFile.has(file));
if (missing.length || unlisted.length) {
  if (missing.length) console.error(`  ! in the font table but no file: ${missing.join(", ")}`);
  if (unlisted.length) console.error(`  ! file on disk but not in the font table: ${unlisted.join(", ")}`);
  process.exit(1);
}

// Store raw deflate so fflate can inflate each font before opentype parses it.
const fontUrls = {};
let rawBytes = 0;
let inlineBytes = 0;
for (const file of onDisk) {
  const name = namesByFile.get(file);
  const raw = fs.readFileSync(path.join(fontDir, file));
  const packed = zlib.deflateRawSync(raw, { level: 9 });
  const url = `data:font/ttf;deflate;base64,${packed.toString("base64")}`;
  fontUrls[name] = url;
  rawBytes += raw.length;
  inlineBytes += url.length;
  if (name === EMOJI_FONT) {
    console.log(
      `  emoji font: ${(raw.length / 1e6).toFixed(2)} MB -> ` +
      `${(packed.length / 1e6).toFixed(2)} MB deflated ` +
      `(${(url.length / 1e6).toFixed(2)} MB in the bundle)`,
    );
  }
}
console.log(
  `  ${onDisk.length} fonts: ${(rawBytes / 1e6).toFixed(2)} MB raw -> ` +
  `${(inlineBytes / 1e6).toFixed(2)} MB inlined`,
);

const { outputFiles: [script] } = await build({
  absWorkingDir: here,
  entryPoints: ["app.js"],
  bundle: true,
  format: "iife",
  charset: "utf8",
  write: false,
  define: { "import.meta.inlineFontUrls": JSON.stringify(fontUrls) },
});

const html = read("index.html");
const stylesheetTag = '<link rel="stylesheet" href="styles.css">';
const appTag = '<script type="module" src="app.js"></script>';
const logoSrc = 'src="logo.png"';
const iconTag = '<link rel="icon" type="image/png" href="logo.png">';
for (const entry of [stylesheetTag, appTag, logoSrc, iconTag]) {
  if (!html.includes(entry)) throw new Error(`Missing build entry in index.html: ${entry}`);
}
const logoBytes = fs.readFileSync(path.join(here, "logo.png"));
const logo = logoBytes.toString("base64");

/**
 * A PNG wrapped in an ICO container: 6-byte header, one 16-byte directory
 * entry, then the PNG untouched. `logo.png` is already 96x96, so the entry
 * says so; building the container here keeps the tab icon derived from the
 * wordmark instead of adding a second file that could drift from it.
 */
function icoFromPng(png) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0);              // reserved
  head.writeUInt16LE(1, 2);              // 1 = icon
  head.writeUInt16LE(1, 4);              // one image in the file
  head[6] = 96;                          // width
  head[7] = 96;                          // height
  head[8] = 0;                           // no palette
  head[9] = 0;                           // reserved
  head.writeUInt16LE(1, 10);             // colour planes
  head.writeUInt16LE(32, 12);            // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);            // bytes before the image
  return Buffer.concat([head, png]);
}

/** Width and height straight out of the PNG header, so the check below reads
 *  the file a crawler would fetch rather than a number we typed twice. */
function pngSize(buf) {
  if (buf.toString("latin1", 12, 16) !== "IHDR") throw new Error("not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
const noticeFiles = [
  "../LICENSE",
  "../THIRD-PARTY-NOTICES.md",
  "../licenses/BSL-1.0.txt",
  "../licenses/MIT.txt",
  "../licenses/ISC.txt",
  "../textplate/fonts/README.md",
  "../textplate/fonts/licenses/OFL-1.1.txt",
  "../textplate/fonts/licenses/Apache-2.0.txt",
];
// A licence file that never reaches that list is the mistake worth catching:
// the page would then ship narrower terms than the repository grants.
const unshipped = ["../licenses", "../textplate/fonts/licenses"]
  .flatMap((dir) => fs.readdirSync(path.join(here, dir))
    .filter((file) => file.endsWith(".txt"))
    .map((file) => `${dir}/${file}`))
  .filter((file) => !noticeFiles.includes(file));
if (unshipped.length) {
  throw new Error(`Licence file not carried into the page: ${unshipped.join(", ")}`);
}
const notices = noticeFiles.map((file) => read(file).trimEnd()).join("\n\n");
const out = html
  .replace(logoSrc, `src="data:image/png;base64,${logo}"`)
  .replace(iconTag, `<link rel="icon" type="image/png" href="data:image/png;base64,${logo}">`)
  .replace(stylesheetTag, () => `<!--\n${notices}\n-->\n<style>\n${read("styles.css")}</style>`)
  .replace(/<script src="(libs\/[^"\n]+)"><\/script>/g,
    (_tag, file) => `<script>/* ${file} */\n${read(file)}\n</script>`)
  .replace(appTag, () => `<script>\n${script.text}</script>`);

const distDir = path.join(here, "dist");
fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, "textplate.html");
fs.writeFileSync(outPath, out);
// Static hosts serve index.html by default. Both names contain the full app.
fs.writeFileSync(path.join(distDir, "index.html"), out);
// Nobody opens a 2.5 MB page to look for its terms, so check the bytes on disk
// instead of the string we meant to write.
if (!fs.readFileSync(outPath, "utf8").includes(notices)) {
  throw new Error("Licence notices did not survive into dist/textplate.html");
}

/* The files something else fetches by name, as opposed to the page it does not.
 *
 * Facebook, Slack and iMessage read the og: tags and then fetch og:image
 * themselves: no JavaScript, no data: URI, no page to resolve a relative path
 * against. So the card is a real PNG at the URL the tag names, and the tags
 * live in index.html — a crawler that finds no card fails silently, which is
 * exactly the bug this replaced.
 */
for (const tag of ["og:image", "og:title", "og:description", "og:url"]) {
  if (!out.includes(`property="${tag}"`)) throw new Error(`index.html lost its ${tag} tag`);
}
const og = fs.readFileSync(path.join(here, "og.png"));
const ogSize = pngSize(og);
// 1.91:1 is the ratio Facebook crops to; anything else is cropped for us.
if (ogSize.width !== 1200 || ogSize.height !== 630) {
  throw new Error(`og.png is ${ogSize.width}x${ogSize.height}, needs 1200x630`);
}
fs.writeFileSync(path.join(distDir, "og.png"), og);
// Safari asks for /favicon.ico when it will not use a data: URI, and a home
// screen icon has to be a URL, not an inline byte string.
fs.writeFileSync(path.join(distDir, "favicon.ico"), icoFromPng(logoBytes));
fs.writeFileSync(path.join(distDir, "logo.png"), logoBytes);

const kb = (Buffer.byteLength(out) / 1024).toFixed(0);
console.log(`wrote ${path.relative(process.cwd(), outPath)} (${kb} KB)`);
console.log(`  fonts inlined: ${Object.keys(fontUrls).join(", ")}`);
console.log("open it with:  open dist/textplate.html   (no server needed)");
console.log("host it with:  dist/index.html is the same bytes for a static host");
