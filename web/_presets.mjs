#!/usr/bin/env node
/**
 * Regenerate `web/icons.js` — the baked outlines behind the icon picker.
 *
 *   node _presets.mjs            # rewrite icons.js
 *   node _presets.mjs --check    # fail if icons.js is stale (used by _test.mjs)
 *
 * Why bake instead of calling makeIcon() on the fly: the picker shows 40 tiles
 * at once, and shaping + welding 40 emoji costs ~0.5 s and needs the 0.9 MB
 * emoji face inflated before the first tile can be painted. The outlines here
 * are the SAME geometry the model builds — produced by makeIcon, simplified to
 * 0.044 mm at the 11 mm icon size (0.4 % of the glyph, the same relative
 * tolerance the tiles were tuned with, indistinguishable in a 16 px tile) and
 * stored as normalised SVG paths: no curves, coordinates rounded to 3 decimals
 * and mapped into a 0..100 box. The tolerance is in millimetres, so it has to
 * scale with the geometry it is applied to — pinning it to 0.004 at an 11 mm
 * icon keeps 3x the points for nothing (91 KB -> 280 KB of path data).
 *
 * The paths need `fill-rule="nonzero"` (the SVG default): the shapes are
 * outlines built from overlapping strokes, and even-odd would punch the overlaps
 * out as holes — the bug that made `🎂` print as an empty outline.
 */
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/* ---- load the browser libraries, exactly like _test.mjs does ---- */
const sandbox = {
  console, TextEncoder, TextDecoder, Math, JSON, Object, Array, Number, String,
  Map, Set, Uint8Array, Uint16Array, Uint32Array, Int32Array, Float32Array,
  Float64Array, ArrayBuffer, DataView, Promise, performance, isNaN, isFinite,
  parseFloat, parseInt, Error, RegExp, navigator: { userAgent: "node" },
};
const ctx = vm.createContext(sandbox);
ctx.globalThis = ctx;
ctx.self = ctx;
ctx.window = ctx;
for (const f of ["clipper.js", "earcut.min.js", "fflate.min.js", "opentype.min.js"]) {
  vm.runInContext(fs.readFileSync(path.join(here, "libs", f), "utf8"), ctx, { filename: f });
}
for (const k of ["ClipperLib", "earcut", "fflate", "opentype"]) globalThis[k] = ctx[k];

const core = await import("./core.js");
const ebuf = fs.readFileSync(path.join(here, "..", "textplate", "fonts", "NotoEmoji.ttf"));
const emojiFont = globalThis.opentype.parse(
  ebuf.buffer.slice(ebuf.byteOffset, ebuf.byteOffset + ebuf.byteLength));

/**
 * The grid, row by row. `icon` is the stored value (an emoji), `label` is what
 * a screen reader says and what the tile's tooltip shows.
 *
 * Ordering is by theme, not by stroke width: a grid sorted by "prints well"
 * says nothing while you are looking for a cat. Every tile here clears the
 * 0.45 mm warning at the default 11 mm icon — build() measures each one and
 * throws rather than bake a tile that would warn the moment it was clicked, so
 * this list can only grow by adding emoji that actually print.
 */
const GROUPS = [
  {
    name: "Faces",
    items: [
      ["😎", "cool"], ["🥰", "in love"], ["😍", "heart eyes"], ["🥳", "party"],
      ["😴", "sleepy"], ["😜", "silly"], ["👻", "ghost"], ["👽", "alien"],
    ],
  },
  {
    name: "Symbols",
    items: [
      ["♥", "heart"], ["🌟", "star"], ["✨", "sparkle"], ["👑", "crown"],
      ["⚡", "bolt"], ["🔥", "flame"], ["🌈", "rainbow"], ["💎", "gem"],
    ],
  },
  {
    name: "Animals",
    items: [
      ["🐻", "bear"], ["🐱", "cat"], ["🐶", "dog"], ["🐼", "panda"],
      ["🦊", "fox"], ["🦄", "unicorn"], ["🦋", "butterfly"], ["🐙", "octopus"],
    ],
  },
  {
    name: "Things",
    items: [
      ["🎂", "cake"], ["🎁", "gift"], ["🎉", "party popper"], ["🚀", "rocket"],
      ["🎸", "guitar"], ["⚽", "ball"], ["🏆", "trophy"], ["☕", "coffee"],
    ],
  },
  {
    name: "Nature",
    items: [
      ["☀️", "sun"], ["🌙", "moon"], ["❄️", "snowflake"], ["🌊", "wave"],
      ["🍀", "clover"], ["🍄", "mushroom"], ["🌵", "cactus"], ["🌻", "sunflower"],
    ],
  },
];

/** Thin-feature warning threshold used by the build; kept in sync with core.js. */
const THIN = 0.45;

/**
 * The same erosion probe buildModel uses to decide whether to warn.
 *
 * It matters at GENERATE time, not at run time: a tile that prints below
 * 0.45 mm puts a warning in the panel the moment it is clicked, so the grid
 * should not offer one. Measuring here is free; finding out after printing a
 * white blob is not.
 */
function strokeWidth(polys) {
  if (core.offset(polys, -THIN / 2).length) return THIN;   // clears the threshold
  let lo = 0, hi = THIN / 2;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    if (core.offset(polys, -mid).length) lo = mid; else hi = mid;
  }
  return 2 * lo;
}

const round = (v) => Math.round(v * 1000) / 1000;

/**
 * One ring -> `M x,y L … Z` in a 0..100 box.
 *
 * Every point is emitted, including the first one twice (once after M, once
 * after the final L). That looks redundant, but it is what lets a renderer drop
 * `Z` and still close the shape, and at these point counts the bytes do not
 * matter: the whole set is ~70 KB against a 2.4 MB bundle.
 */
function ringPath(ring, map) {
  const pts = ring.map(map);
  let d = `M${round(pts[0][0])} ${round(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += `L${round(pts[i][0])} ${round(pts[i][1])}`;
  return d + "Z";
}

function build() {
  const groups = [];
  const seen = new Set();
  const thin = [];
  for (const g of GROUPS) {
    const items = [];
    for (const [ch, label] of g.items) {
      if (seen.has(ch)) throw new Error(`duplicate tile ${ch} (${label})`);
      seen.add(ch);
      // Measure at the DEFAULT icon size, because that is the size the warning
      // is judged at; the tile itself is only ever a few millimetres on screen.
      const raw = core.makeIcon(ch, 11, emojiFont);
      const w = strokeWidth(raw);
      if (w < THIN) thin.push(`${ch} ${label} ${w.toFixed(2)} mm`);
      // Same call the model makes, then simplified for the tile only, at 0.4 %
      // of the glyph — see the file header for why the tolerance is scaled.
      const polys = core.simplifyPolys(raw, 0.044);
      const rings = core.flattenGroups(polys);
      const bb = core.bounds(polys);
      const s = 100 / Math.max(bb.w, bb.h);
      const map = ([x, y]) => [(x - bb.x0) * s, (bb.y1 - y) * s];
      items.push({ icon: ch, label, d: rings.map((r) => ringPath(r, map)).join("") });
    }
    groups.push({ name: g.name, items });
  }
  // Refuse to write a grid with a trap in it.
  if (thin.length) {
    throw new Error(`these tiles warn at the default 11 mm icon: ${thin.join(", ")}`);
  }
  return groups;
}

const groups = build();
const all = groups.flatMap((g) => g.items);

/**
 * `d` strings are written one group per line rather than as one long string:
 * a diff on a regenerated file should point at the glyph that changed, not at
 * line 1 of 30 000 characters.
 */
const src = `/**
 * Baked outlines for the icon picker. GENERATED — edit _presets.mjs, not this.
 *
 * Each entry is one emoji plus the SVG path the picker draws for its tile. The
 * path is the SAME outline makeIcon() extrudes, simplified to 0.044 mm and
 * normalised into a 0..100 box, so a tile can never show a shape the model
 * would not print. Render with \`fill-rule="nonzero"\`: these outlines are built
 * from overlapping strokes and even-odd punches their overlaps out as holes.
 *
 * Every tile clears the 0.45 mm thin-feature warning at the default 11 mm icon
 * — the generator refuses to write a grid that would warn the moment it is
 * clicked. ${all.length} icons in ${groups.length} groups.
 */
export const ICON_GROUPS = [
${groups.map((g) => `  {
    name: ${JSON.stringify(g.name)},
    items: [
${g.items.map((it) => `      {
        icon: ${JSON.stringify(it.icon)},
        label: ${JSON.stringify(it.label)},
        d: ${JSON.stringify(it.d)},
      },`).join("\n")}
    ],
  },`).join("\n")}
];
`;

const outPath = path.join(here, "icons.js");
if (process.argv.includes("--check")) {
  const old = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
  if (old !== src) {
    console.error("icons.js is stale — run `node _presets.mjs`");
    process.exit(1);
  }
  console.log(`icons.js up to date (${all.length} icons, ${(src.length / 1024).toFixed(0)} KB)`);
} else {
  fs.writeFileSync(outPath, src);
  const bytes = Buffer.byteLength(src);
  console.log(`wrote icons.js (${all.length} icons, ${(bytes / 1024).toFixed(0)} KB)`);
  const big = all
    .map((it) => [it.icon, it.d.length])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  console.log("  largest tiles: " + big.map(([c, n]) => `${c} ${(n / 1024).toFixed(1)} KB`).join(", "));
}
