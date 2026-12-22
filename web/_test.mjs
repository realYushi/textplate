/**
 * Headless smoke test: build a matrix of configurations and assert that every
 * extruded part is a closed manifold (every edge shared by exactly two faces).
 *
 *   node _test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));

/* ---- load the browser libraries into a sandbox, then expose them globally ---- */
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

// A scanbeam can compare many ordered neighbours without needing any points.
{
  const { Clipper, TEdge, IntPoint0 } = ctx.ClipperLib;
  const clip = new Clipper();
  const left = new TEdge(), right = new TEdge();
  clip.m_ActiveEdges = left;
  left.NextInAEL = right;
  right.PrevInAEL = left;
  left.Bot.Y = right.Bot.Y = left.Curr.Y = right.Curr.Y = 10;
  right.Bot.X = right.Top.X = 10;
  clip.SetDx(left);
  clip.SetDx(right);
  let points = 0;
  ctx.ClipperLib.IntPoint0 = class extends IntPoint0 {
    constructor() { super(); points++; }
  };
  try {
    clip.BuildIntersectList(0);
    assert.equal(points, 0, "ordered edges need no intersection points");
    assert.equal(clip.m_IntersectList.length, 0);
  } finally {
    ctx.ClipperLib.IntPoint0 = IntPoint0;
  }
  left.Top.X = 10;
  right.Top.X = 0;
  clip.SetDx(left);
  clip.SetDx(right);
  clip.BuildIntersectList(0);
  assert.equal(clip.m_IntersectList.length, 1);
  const { Pt } = clip.m_IntersectList[0];
  assert.deepEqual([Pt.X, Pt.Y], [5, 5]);
}

const core = await import("./core.js");

const buf = fs.readFileSync(path.join(here, "..", "textplate", "fonts", "DynaPuff.ttf"));
const font = globalThis.opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

// Icons are emoji, so every build needs the emoji font as well as the text one.
const ebuf = fs.readFileSync(path.join(here, "..", "textplate", "fonts", "NotoEmoji.ttf"));
const emojiFont = globalThis.opentype.parse(ebuf.buffer.slice(ebuf.byteOffset, ebuf.byteOffset + ebuf.byteLength));
core.ICONS._font = emojiFont;

// Missing lettering must not turn into printable copies of the same box.
for (const text of ["王芳", "李明", "Māia\n王🎂"]) {
  for (const fast of [true, false]) {
    assert.throws(() => core.buildModel({ text }, font, { fast, emojiFont }), /unsupported character/i);
  }
}
const lettering = text => core.buildModel({ text }, font, { emojiFont }).parts;
assert.deepEqual(lettering("Ma\u0304ia\tJosé\n👩‍👧 🇳🇿 1️⃣"), lettering("Māia José\n👩‍👧 🇳🇿 1️⃣"));

/**
 * Mesh audit: every undirected edge must be shared by exactly two triangles,
 * and those two triangles must traverse it in OPPOSITE directions (otherwise
 * the faces are flipped and slicers report "reversed faces"). The signed volume
 * must also be positive, i.e. normals point outwards.
 */
function audit(mesh) {
  const seen = new Map();
  for (const t of mesh.tris) {
    for (let i = 0; i < 3; i++) {
      const a = t[i], b = t[(i + 1) % 3];
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      let rec = seen.get(k);
      if (!rec) seen.set(k, (rec = { n: 0, dir: 0 }));
      rec.n++;
      rec.dir += a < b ? 1 : -1;
    }
  }
  let unpaired = 0, reversed = 0;
  for (const rec of seen.values()) {
    if (rec.n !== 2) unpaired++;
    else if (rec.dir !== 0) reversed++;
  }
  let vol = 0;
  for (const t of mesh.tris) {
    const a = mesh.verts[t[0]], b = mesh.verts[t[1]], c = mesh.verts[t[2]];
    vol += (
      a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])
    ) / 6;
  }
  return { unpaired, reversed, volume: vol };
}

// Intersect a vertical line through the pocket with the actual mesh caps.
function capHeights(mesh, x, y) {
  const heights = [];
  for (const tri of mesh.tris) {
    const points = tri.map(i => mesh.verts[i]);
    if (!points.every(p => p[2] === points[0][2])) continue;
    const sides = points.map(([a, b], i) => {
      const [c, d] = points[(i + 1) % 3];
      return (c - a) * (y - b) - (d - b) * (x - a);
    });
    if (sides.every(s => s >= 0) || sides.every(s => s <= 0)) heights.push(points[0][2]);
  }
  return heights;
}

for (const mode of ["raised", "engraved"]) {
  const cfg = { text: "Hi", icons: {}, ring: false, outline: 5, mode, magnet: true };
  const { parts } = core.buildModel(cfg, font);
  const { x0, x1, y0, y1 } = core.bounds(parts[0].polys);
  const hits = parts.flatMap(p => capHeights(core.extrudePart(p), (x0 + x1) / 2, (y0 + y1) / 2));
  assert.equal(Math.min(...hits), 2, mode + " pocket depth");
}

const cases = {
  "raised": {},
  "engraved": { mode: "engraved", raiseHeight: 1.0 },
  // Inlay is the DEFAULT for engraving now, so the interesting case is the one
  // where it is turned off — that is what a single-filament print needs.
  "engraved no inlay": { mode: "engraved", inlay: false },
  "engraved+inlay": { mode: "engraved", inlay: true },
  "magnet": { magnet: true, magnetCount: 2 },
  // Two Ø6 pockets 14 mm apart do not fit a 21 mm plate: the outer one leaves
  // the outline. The app used to cut a bite out of the plate edge and the CLI
  // used to write an open shell; both refuse it now and say so.
  "magnet too wide": { text: "Hi", magnet: true, magnetCount: 2, magnetSpacing: 14 },
  "magnet 4": { magnet: true, magnetCount: 4, magnetSpacing: 8, magnetDiameter: 4 },
  "engraved+magnet": { mode: "engraved", magnet: true, magnetCount: 3, magnetSpacing: 12 },
  "ring slot": { ringStyle: "slot" },
  "ring hole": { ringStyle: "hole", ringWall: 3, outline: 3.5 },
  "ring top": { ringSide: "top" },
  "curved": { text: "BIRTHDAY", curveDeg: 60, icons: { left: "", right: "", top: "", bottom: "" } },
  "two lines": { text: "Happy\nBirthday" },
  "uppercase": { uppercase: true, text: "Alexander", sizeLine1: 9 },
  "icon right": { icons: { left: "", right: "crown", top: "", bottom: "" }, text: "MAX" },
  "icon bottom": { icons: { left: "", right: "", top: "", bottom: "paw" } },
  "four icons": { icons: { left: "😀", right: "🐻", top: "🌙", bottom: "🎁" }, text: "ALL" },
  "two icons": { icons: { left: "⭐", right: "", top: "", bottom: "🎂" } },
  "max width": { maxWidth: 40, text: "Bartholomew" },
  "max width+icon": { maxWidth: 42, text: "Bartholomew", iconSize: 12, icons: { left: "⭐", right: "", top: "", bottom: "" } },
  // Icons sit INSIDE the width the cap is about, so a cap that ignored them
  // returned a 62 mm keychain for `max_width=40`. Asserting the bound on a
  // four-slot build is what keeps that from coming back.
  "max width+four": {
    maxWidth: 44, text: "Bartholomew", iconSize: 10,
    icons: { left: "😀", right: "🐻", top: "🌙", bottom: "🎁" },
  },
  "no icon": { icons: { left: "", right: "", top: "", bottom: "" } },
};

let failures = 0;

/**
 * Warnings a case must produce. The audit below proves the mesh is closed; this
 * proves the refusal was announced. The two are not the same test: the old
 * notch-cutting plate was watertight too, so deleting the containment filter
 * would leave every edge paired and the user with a plate that has a bite taken
 * out of it and no message.
 */
const expectWarn = { "magnet too wide": "do not fit inside the plate" };
for (const [name, cfg] of Object.entries(cases)) {
  const t0 = performance.now();
  try {
    const model = core.buildModel(cfg, font, { emojiFont });
    const parts = model.parts.map((p) => core.extrudePart(p));
    const audits = parts.map(audit);
    model.parts.forEach((p, i) => {
      if (p.name.endsWith("inlay")) assert.equal(Math.max(...parts[i].verts.map(v => v[2])), model.cfg.baseHeight);
    });
    // A max_width is advertised as an upper bound, so it gets asserted as one.
    const tooWide = cfg.maxWidth > 0 && model.info.plateW > cfg.maxWidth + 0.05;
    // A refused magnet pocket has to be counted honestly: the note must not
    // claim to have drilled a pocket that was skipped, in either direction.
    const none = model.warnings.find((w) => w.includes("no magnet pocket fits"));
    const some = model.warnings.find(
      (w) => w.includes("magnet pockets do not fit inside the plate"));
    const note = model.notes.find((n) => n.includes("magnet pocket")) || "";
    const claims = Number((note.match(/^(\d+)/) || [0])[0]);
    const wanted = Math.max(1, Math.round(cfg.magnetCount || 1));
    const refused = none ? wanted : Number((String(some).match(/^(\d+)/) || [0])[1] || 0);
    const miscounted = !!cfg.magnet && claims + refused !== wanted;
    const want = expectWarn[name];
    const quiet = !!want && !model.warnings.some((w) => w.includes(want));
    const ok = audits.every((a) => a.unpaired === 0 && a.reversed === 0 && a.volume > 0)
      && !tooWide && !miscounted && !quiet;
    if (!ok) failures++;
    if (tooWide) console.log(`      ! plate is ${model.info.plateW} mm, max_width was ${cfg.maxWidth} mm`);
    if (miscounted) console.log(`      ! note says ${claims} pocket(s), ${refused} refused of ${wanted}`);
    if (quiet) console.log(`      ! no warning matching "${want}": got ${JSON.stringify(model.warnings)}`);
    const tris = parts.reduce((a, m) => a + m.tris.length, 0);
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${name.padEnd(17)}`
      + `${(model.info.plateW + "×" + model.info.plateH + "×" + model.info.maxZ).padEnd(20)}`
      + `${String(parts.length).padStart(2)} part(s)  `
      + `${String(tris).padStart(6)} tris  `
      + `${Math.round(performance.now() - t0)} ms`
      + (ok ? "" : "   " + JSON.stringify(audits)),
    );
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name.padEnd(17)} threw: ${err.message}`);
  }
}

/* ---- keyring ear geometry ------------------------------------------------ */
/**
 * The ear has to be ATTACHED, and the three sides have to be the same part
 * rotated. Both properties were broken while every mesh above still audited
 * clean: closed solids that merely float next to the plate pass a manifoldness
 * check just as well as ones welded to it. Hence these two checks.
 */
{
  const problems = [];
  // 1. connectivity: the plate must be ONE closed shell. If the lug is detached
  //    it is a separate shell inside the same mesh, so counting connected
  //    components catches it without needing to know where the ear is.
  const shells = (mesh) => {
    const parent = new Int32Array(mesh.verts.length).map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
    for (const t of mesh.tris) { join(t[0], t[1]); join(t[1], t[2]); }
    const used = new Set();
    for (const t of mesh.tris) used.add(find(t[0]));
    return used.size;
  };
  for (const side of ["left", "right", "top"]) {
    for (const style of ["tab", "slot", "hole"]) {
      const model = core.buildModel({ ring: true, ringSide: side, ringStyle: style }, font, { emojiFont });
      const base = model.parts.find((p) => p.name === "base");
      const n = shells(core.extrudePart(base));
      if (n !== 1) problems.push(`${side}/${style} plate is ${n} separate shells (lug not attached?)`);
    }
  }
  // 2. symmetry: left and right must produce the same footprint. The lug used to
  //    be drawn with its connector always pointing +X, so "right" added a prong
  //    and came out 5 mm wider than "left".
  for (const style of ["tab", "slot", "hole"]) {
    const l = core.buildModel({ ring: true, ringSide: "left", ringStyle: style }, font, { emojiFont }).info;
    const r = core.buildModel({ ring: true, ringSide: "right", ringStyle: style }, font, { emojiFont }).info;
    if (Math.abs(l.plateW - r.plateW) > 0.05 || Math.abs(l.plateH - r.plateH) > 0.05) {
      problems.push(`${style}: left ${l.plateW}x${l.plateH} vs right ${r.plateW}x${r.plateH}`);
    }
  }
  // 3. top goes above: taller than wide is wrong for this text, so assert the
  //    plate GREW in the direction the lug was placed.
  const plain = core.buildModel({ ring: true, ringSide: "left" }, font, { emojiFont }).info;
  const top = core.buildModel({ ring: true, ringSide: "top" }, font, { emojiFont }).info;
  if (!(top.plateH > plain.plateH + 2)) problems.push(`top lug did not extend the plate in Y (${plain.plateH} -> ${top.plateH})`);
  const right = core.buildModel({ ring: true, ringSide: "right" }, font, { emojiFont }).info;
  if (!(right.plateW > plain.plateW - 0.01)) problems.push(`right lug did not extend the plate in X`);
  // 4. the lug hangs off the WORDS, not off whatever else is in the footprint.
  //    Centring it on the whole relief let an icon on one side drag the lug off
  //    centre in the other direction: a heart on the left moved a top lug 6 mm
  //    left, a sparkle on top lifted a side lug 6 mm. That is invisible in the
  //    numbers and obvious in the hand, so pin the axis here.
  const words = core.bounds(core.buildModel({ text: "Marisa" }, font, { emojiFont }).parts.find((p) => p.name === "text").polys);
  const wordsCx = (words.x0 + words.x1) / 2, wordsCy = (words.y0 + words.y1) / 2;
  const topWithHeart = core.buildModel({ text: "Marisa", ringSide: "top", icons: { left: "♥" } }, font, { emojiFont }).info;
  const leftWithSparkle = core.buildModel({ text: "Marisa", ringSide: "left", icons: { top: "✨" } }, font, { emojiFont }).info;
  if (Math.abs(topWithHeart.hole.cx - wordsCx) > 0.3) {
    problems.push(`a left icon moved the top lug ${(topWithHeart.hole.cx - wordsCx).toFixed(2)} mm off the words`);
  }
  if (Math.abs(leftWithSparkle.hole.cy - wordsCy) > 0.3) {
    problems.push(`a top icon moved the side lug ${(leftWithSparkle.hole.cy - wordsCy).toFixed(2)} mm off the words`);
  }

  if (problems.length) {
    failures++;
    console.log("FAIL  keyring ear        " + problems.join("; "));
  } else {
    console.log("PASS  keyring ear        attached and symmetric on all 3 sides x 3 styles, and hung off the words");
  }
}

/* ---- an icon rides the curve too ---------------------------------------- */
/**
 * `curveDeg` bends the band, and the icon is part of the band.
 *
 * It used to bend only the letters, then hang the icon off the BOUNDING BOX of
 * the arch — so at 60 degrees the heart sat beside the middle of the arch
 * instead of beside the end of the word, with the plate grown to reach it. A
 * mesh audit cannot see that (both versions are closed solids), hence a
 * measurement of the drawn geometry:
 *   1. the gap between the icon and the nearest letter stays the icon gap, so
 *      the two never drift apart;
 *   2. the icon's height follows the arc, i.e. it really moved — a fix that
 *      simply kept the icon flat would pass (1) on a shallow curve by luck.
 */
{
  const problems = [];
  const side = { left: "heart", right: "", top: "", bottom: "" };
  const under = (deg) => {
    const m = core.buildModel({ text: "Marisa", curveDeg: deg, icons: side }, font, { emojiFont });
    const points = (name) => m.parts.find((p) => p.name === name)
      .polys.flatMap((g) => g.flatMap((r) => r));
    const icon = points("icon"), text = points("text");
    let gap = Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of icon) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
    for (const p of icon) {
      for (const q of text) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < gap) gap = d;
      }
    }
    return { gap, cy: (y0 + y1) / 2 };
  };
  const flat = under(0);
  for (const deg of [0, 30, 60, 90]) {
    const { gap, cy } = under(deg);
    // 3 mm is the icon gap (1.5) with room for the arc's own curvature; the
    // pre-fix build measured 12.4 mm at 60 degrees.
    if (gap > 3) problems.push(`${deg} deg: icon is ${gap.toFixed(1)} mm from the nearest letter`);
    if (deg > 0 && Math.abs(cy - flat.cy) < 0.5 * (deg / 90) * 5) {
      problems.push(`${deg} deg: icon height barely moved (${(cy - flat.cy).toFixed(2)} mm)`);
    }
  }
  if (problems.length) {
    failures++;
    console.log("FAIL  icon on curve     " + problems.join("; "));
  } else {
    console.log("PASS  icon on curve     stays beside the word and follows the arc at 0/30/60/90 deg");
  }
}

/* ---- icon picker: tiles must be the shapes the model prints ------------- */
/**
 * The grid is baked from the font (icons.js, via _presets.mjs), which means it
 * can silently drift: change the font, or the weld, and every tile keeps
 * showing the outline it was generated from while the keychain prints
 * something else. That is precisely the class of bug this picker exists to
 * avoid, so it gets asserted rather than trusted.
 *
 * Three properties, each of which was a real failure mode:
 *   1. every tile still LOOKS like makeIcon()'s outline — compared by
 *      rasterising both and intersecting, not by area sums. Ring winding is not
 *      preserved through the bake (the y flip in the tile transform reverses
 *      it, so a correct tile sums to a negative area), and a signed sum also
 *      cannot see holes that moved; sampling coverage can see both;
 *   2. every tile clears the 0.45 mm thin-feature warning at the default icon
 *      size — a tile that warns the moment it is clicked is a trap;
 *   3. every tile builds a watertight model.
 */
{
  // Staleness first, and out of process: the generator is the only thing that
  // knows how to rebuild the grid, so asking it is cheaper and truer than
  // duplicating the bake here. Without this, adding a tile to GROUPS and
  // forgetting `node _presets.mjs` would pass every check below — the tiles
  // that exist are all still correct, there are just fewer of them than the
  // source says.
  const problems = [];
  try {
    execFileSync(process.execPath, [path.join(here, "_presets.mjs"), "--check"], { stdio: "pipe" });
  } catch (err) {
    const said = String(err.stderr || err.stdout || err.message).trim();
    problems.push(said.split("\n").pop() || "icons.js is stale");
  }
  const { ICON_GROUPS } = await import("./icons.js");
  const seen = new Set();
  let tiles = 0, worstMatch = 1;
  /** Outline -> rings of (x, y) pairs mapped into a shared 0..100 box. */
  const boxed = (polys) => {
    const bb = core.bounds(polys);
    const s = 100 / Math.max(bb.w, bb.h);
    return core.flattenGroups(polys).map((r) => r.map(([x, y]) => [(x - bb.x0) * s, (bb.y1 - y) * s]));
  };
  const parsePath = (d) => d.split("Z").filter((s) => s.trim()).map((chunk) => {
    const nums = chunk.match(/-?\d+(?:\.\d+)?/g) || [];
    const ring = [];
    for (let i = 0; i + 1 < nums.length; i += 2) ring.push([+nums[i], +nums[i + 1]]);
    return ring;
  }).filter((r) => r.length > 2);
  /**
   * Rasterise the rings into a GxG mask under the NONZERO rule — the rule the
   * picker renders with. Scanline rather than point-in-polygon per pixel: it is
   * the same result for a few thousand crossings instead of millions.
   */
  const mask = (rings, G = 56) => {
    const px = new Uint8Array(G * G);
    const x = [];
    for (let j = 0; j < G; j++) {
      const py = (j + 0.5) * 100 / G;
      x.length = 0;
      for (const r of rings) {
        for (let i = 0; i < r.length; i++) {
          const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length];
          if (y1 <= py && py < y2) x.push([x1 + (py - y1) * (x2 - x1) / (y2 - y1), 1]);
          else if (y2 <= py && py < y1) x.push([x1 + (py - y1) * (x2 - x1) / (y2 - y1), -1]);
        }
      }
      x.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let k = 0; k + 1 < x.length; k++) {
        wind += x[k][1];
        if (wind === 0) continue;
        // Span [x[k], x[k+1]) is inside; fill the pixel columns whose centres it covers.
        const from = Math.ceil(x[k][0] * G / 100 - 0.5), to = Math.ceil(x[k + 1][0] * G / 100 - 0.5);
        for (let i = Math.max(0, from); i < Math.min(G, to); i++) px[j * G + i] = 1;
      }
    }
    return px;
  };
  /** Intersection over union of two masks: 1 = identical picture. */
  const iou = (a, b) => {
    let both = 0, either = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] & b[i]) both++;
      if (a[i] | b[i]) either++;
    }
    return either ? both / either : 1;
  };
  for (const group of ICON_GROUPS) {
    for (const item of group.items) {
      tiles++;
      if (seen.has(item.icon)) problems.push(`duplicate tile ${item.icon}`);
      seen.add(item.icon);
      if (!item.label) problems.push(`${item.icon} has no label`);
      try {
        const polys = core.makeIcon(item.icon, 11, emojiFont);
        // 1. same picture, by overlap. Measured on the real grid: every tile
        //    scores 0.92-0.99 against its own outline, while the closest
        //    *wrong* pair (a 🌟 tile against an ✨ outline) scores 0.07 — so
        //    this threshold catches a swapped or stale outline with room to
        //    spare. (🐱 and 🐶 swapped by hand was verified to fail at 0.21.)
        const i = iou(mask(boxed(polys)), mask(parsePath(item.d)));
        worstMatch = Math.min(worstMatch, i);
        if (i < 0.85) {
          problems.push(`${item.icon} tile overlaps its outline only ${(i * 100).toFixed(0)}%`);
        }
        // 2. printable at the default size (same probe buildModel warns with)
        if (!core.offset(polys, -0.225).length) {
          problems.push(`${item.icon} ${item.label} warns at the default 11 mm`);
        }
        // 3. and it actually builds into closed solids
        const model = core.buildModel({ icons: { left: item.icon } }, font, { emojiFont });
        const closed = model.parts.every((p) => {
          const mesh = core.extrudePart(p);
          const edges = new Map();
          for (const t of mesh.tris) {
            for (let i = 0; i < 3; i++) {
              const a = t[i], b = t[(i + 1) % 3];
              const key = a < b ? `${a}_${b}` : `${b}_${a}`;
              edges.set(key, (edges.get(key) || 0) + 1);
            }
          }
          return [...edges.values()].every((n) => n === 2);
        });
        if (!closed) problems.push(`${item.icon} ${item.label} is not watertight`);
      } catch (err) {
        problems.push(`${item.icon} threw: ${err.message}`);
      }
    }
  }
  if (tiles < 24) problems.push(`only ${tiles} tiles — the grid lost most of its content`);
  if (problems.length) {
    failures++;
    console.log(`FAIL  icon picker       ${problems.slice(0, 6).join("; ")}` + (problems.length > 6 ? ` (+${problems.length - 6} more)` : ""));
  } else {
    console.log(`PASS  icon picker       ${tiles} tiles match the printed outline (worst overlap ${(worstMatch * 100).toFixed(0)}%), all printable and watertight`);
  }
}

/* ---- icon names are portable between the Python CLI and the web app ----- */
/**
 * `python -m textplate make --icon paw` writes `"icon": "paw"` into its JSON, and
 * the web app reads that file. Before these aliases existed, `iconText("paw")`
 * returned the string unchanged and the font shaped the three letters, so the
 * keychain came out with the word "paw" printed beside the name. Nothing
 * errored, which is what made it worth a test rather than a comment.
 *
 * The Python list is read out of textplate/icons.py rather than copied here: a
 * hand-maintained second copy is the same drift this guards against.
 */
{
  const problems = [];
  const pySrc = fs.readFileSync(path.join(here, "..", "textplate", "icons.py"), "utf8");
  const block = pySrc.match(/^ICONS = \{([\s\S]*?)^\}/m);
  const names = block
    ? [...block[1].matchAll(/^\s*"([\w-]+)":/gm)].map((m) => m[1])
    : [];
  let n = 0;
  for (const name of names) {
    n++;
    const glyph = core.iconText(name);
    if (glyph === name) { problems.push(`${name} still resolves to its own letters`); continue; }
    if (core.iconIsWord(name)) problems.push(`${name} treated as a word`);
    try {
      const polys = core.makeIcon(glyph, 16, core.ICONS._font);
      if (!polys.length) problems.push(`${name} -> ${glyph} has no outline`);
      // Same probe the app warns with: a Python name that lands on a glyph too
      // thin to print is ported but useless.
      if (!core.offset(polys, -0.225).length) problems.push(`${name} -> ${glyph} is under 0.45 mm`);
    } catch (err) {
      problems.push(`${name} -> ${glyph} threw: ${err.message}`);
    }
  }
  if (n < 15) problems.push(`parsed only ${n} Python icon names — did the ICONS block move?`);
  // And the other direction: a word that is NOT a known name must be flagged,
  // or the guard above would be silently green for everything.
  if (!core.iconIsWord("definitely-not-an-icon")) problems.push("unknown word not flagged as a word");
  if (core.iconIsWord("\u{1f43e}")) problems.push("bare emoji flagged as a word");
  if (problems.length) {
    failures++;
    console.log(`FAIL  icon names       ${problems.slice(0, 6).join("; ")}` + (problems.length > 6 ? ` (+${problems.length - 6} more)` : ""));
  } else {
    console.log(`PASS  icon names       ${n} Python icon names resolve to printable glyphs`);
  }
}

/* ---- four icon slots: independent sides, and the old config still loads -- */
/**
 * The icon used to be one glyph plus one side, and the two were separate
 * fields. A config saved by that version has to keep working, and a config
 * with four slots has to honour all four. Both are easy to break silently:
 * a fallback that fires when it should not would overwrite a deliberately
 * empty side, and a missing fallback would drop a saved icon on load.
 *
 * The fallback is a LOAD-time fold (`foldLegacyIcon`), so it is the fold that
 * gets asserted here — `iconSlots` is now a plain read of the slots.
 */
{
  const problems = [];
  const sides = ["left", "right", "top", "bottom"];
  // 1. Legacy config: one icon, one side.
  const legacy = core.foldLegacyIcon({ icon: "snowman", iconSide: "top" });
  if (legacy.icons.top !== "snowman") problems.push(`legacy icon did not reach its side (top=${JSON.stringify(legacy.icons.top)})`);
  if ("icon" in legacy || "iconSide" in legacy) problems.push("the fold left the legacy fields behind");
  // 1b. The old `inner-left` / `inner-right` spellings map onto left / right.
  const inner = core.foldLegacyIcon({ icon: "star", iconSide: "inner-right" });
  if (inner.icons.right !== "star") problems.push(`inner-right did not map to right (got ${JSON.stringify(inner.icons)})`);
  // 2. New config wins over the legacy fields, including when it is empty.
  const fresh = core.foldLegacyIcon({ icons: { left: "", right: "🌙" }, icon: "snowman", iconSide: "left" });
  if (fresh.icons.left) problems.push("legacy icon leaked into a side the slot map left empty");
  if (fresh.icons.right !== "🌙") problems.push(`slot map lost a side (right=${JSON.stringify(fresh.icons.right)})`);
  // 2b. The CLI wrote `"icons": {}` next to a legacy `--icon`, so an empty map
  //     must not be read as "already migrated" — that would strand the icon in
  //     a field nothing reads any more.
  const cli = core.foldLegacyIcon({ icons: {}, icon: "star", iconSide: "bottom" });
  if (cli.icons.bottom !== "star") problems.push(`empty icons map hid the legacy icon (got ${JSON.stringify(cli.icons)})`);
  // 2c. A legacy icon with no recorded side lands on the old default (`left`)
  //     rather than being dropped on the floor.
  const noSide = core.foldLegacyIcon({ icon: "crown" });
  if ("icon" in noSide) problems.push("a legacy icon with no side survived as a stray field");
  if (noSide.icons.left !== "crown") problems.push(`a side-less legacy icon did not default to left (got ${JSON.stringify(noSide.icons)})`);
  // 3. Every side present, always, whatever the input.
  for (const bad of [{}, { icons: {} }, { icons: { top: "none" } }]) {
    const s = core.iconSlots(bad);
    const missing = sides.filter((k) => !(k in s));
    if (missing.length) problems.push(`missing sides ${missing.join(",")} for ${JSON.stringify(bad)}`);
    if (s.top === "none") problems.push("\"none\" was not folded to an empty side");
  }
  // 4. Four different shapes all reach the plate. Each one has to add material
  //    to a different edge, so the four single-icon models are all distinct
  //    from each other and from the bare one: a placement bug that put every
  //    icon on the same side would pass a "did it build" check.
  const bare = core.buildModel({ text: "ALL", icons: core.cleanIcons({}) }, font, { emojiFont });
  const solo = {};
  for (const side of sides) {
    const glyph = { left: "😀", right: "🐻", top: "🌙", bottom: "🎁" }[side];
    const m = core.buildModel({ text: "ALL", icons: core.cleanIcons({ [side]: glyph }) }, font, { emojiFont });
    solo[side] = [m.info.plateW, m.info.plateH];
    if (m.info.plateW <= bare.info.plateW + 0.5 && m.info.plateH <= bare.info.plateH + 0.5) {
      problems.push(`${side} icon did not make the plate bigger (${m.info.plateW}x${m.info.plateH} vs ${bare.info.plateW}x${bare.info.plateH})`);
    }
  }
  const keys = Object.keys(solo).map((k) => solo[k].join("x"));
  if (new Set(keys).size !== 4) problems.push(`four sides produced ${new Set(keys).size} distinct plate sizes: ${keys.join(" ")}`);
  // 5. Two icons at two corners cost more plate than either one alone.
  const pair = core.buildModel({ text: "ALL", icons: core.cleanIcons({ left: "😀", bottom: "🎁" }) }, font, { emojiFont });
  if (pair.info.plateW <= solo.left[0] + 0.5 && pair.info.plateH <= solo.bottom[1] + 0.5) {
    problems.push("two icons did not grow the plate past either one alone");
  }
  // 6. A word in a slot warns about the letters it would print.
  const wordy = core.buildModel({ text: "ALL", icons: core.cleanIcons({ right: "narwhal" }) }, font, { emojiFont });
  if (!wordy.warnings.some((w) => /not a known icon/.test(w))) problems.push("a word in a slot did not warn");
  // 7. hasIcons follows the slots, not the legacy field.
  if (core.hasIcons({ icons: { left: "" } })) problems.push("hasIcons true for all-empty slots");
  if (!core.hasIcons({ icons: { bottom: "🎂" } })) problems.push("hasIcons false with one slot filled");
  if (problems.length) {
    failures++;
    console.log(`FAIL  icon slots        ${problems.slice(0, 5).join("; ")}` + (problems.length > 5 ? ` (+${problems.length - 5} more)` : ""));
  } else {
    console.log(`PASS  icon slots        four independent sides, legacy config still loads, words still warn`);
  }
}

/* ---- the retired floating mode still loads, onto `raised` ---------------- */
{
  const problems = [];
  const notes = [];
  const out = core.fromPython({ text: "Zed", mode: "floating" }, notes);
  if (out.mode !== "raised") problems.push(`mode stayed ${JSON.stringify(out.mode)}`);
  if (!notes.some((n) => n.includes("floating"))) problems.push(`no note, got ${JSON.stringify(notes)}`);
  // A raised config is untouched, and gets no note about a mode it never used.
  const quiet = [];
  const same = core.fromPython({ text: "Zed", mode: "raised" }, quiet);
  if (same.mode !== "raised") problems.push("raised was changed");
  if (quiet.length) problems.push(`raised produced ${JSON.stringify(quiet)}`);
  if (problems.length) {
    failures++;
    console.log("FAIL  retired mode      " + problems.join("; "));
  } else {
    console.log("PASS  retired mode      floating configs load as raised, with a note");
  }
}

/* ---- the retired sizeAuto flag keeps the shape it described ------------- */
{
  const problems = [];
  for (const [data, label] of [
    [{ text: "Zed", size_auto: true, size_line1: 12, size_line2: 9 }, "CLI spelling"],
    [{ text: "Zed", sizeAuto: true, sizeLine1: 12, sizeLine2: 9 }, "web spelling"],
  ]) {
    const notes = [];
    const out = core.fromPython(data, notes);
    if (out.sizeLine1 !== 12 || out.sizeLine2 !== 12) {
      problems.push(`${label}: ${out.sizeLine1}/${out.sizeLine2}, wanted 12/12`);
    }
    if (!notes.some((n) => n.includes("size_auto"))) problems.push(`${label}: no note, got ${JSON.stringify(notes)}`);
  }
  // Flag off always meant two sizes: untouched, and silent.
  const quiet = [];
  const two = core.fromPython({ text: "Zed", size_auto: false, size_line1: 12, size_line2: 9 }, quiet);
  if (two.sizeLine1 !== 12 || two.sizeLine2 !== 9) problems.push(`flag-off changed the sizes to ${two.sizeLine1}/${two.sizeLine2}`);
  if (quiet.length) problems.push(`flag-off produced ${JSON.stringify(quiet)}`);
  // And the retired key never leaves again.
  if ("size_auto" in core.toPython(two)) problems.push("toPython still emits size_auto");
  if (problems.length) {
    failures++;
    console.log("FAIL  retired size      " + problems.join("; "));
  } else {
    console.log("PASS  retired size      one-size configs keep both lines equal, with a note");
  }
}

{
  const { parseCfg } = await import("./config.js");
  const notes = [];
  const legacy = { icon: "star", icon_side: "top", ring_slot: 1.75, ring_hole: 4 };
  for (const icons of [undefined, {}, { right: "moon" }]) {
    const cfg = parseCfg(JSON.stringify({ ...legacy, icons }), notes);
    assert.deepEqual(cfg.icons, core.cleanIcons(icons?.right ? icons : { top: "star" }));
    assert.equal(cfg.ringSlot, 7);
    assert.equal(core.toPython(cfg).ring_slot, 1.75);
  }
  assert.deepEqual(notes, []);
}

/* ---- Share links: a design that leaves through the URL fragment has to come
 * back as the same design. The QR is only the carrier, so the promise under
 * test is the payload: every field, in both directions, plus a size budget that
 * keeps a real design inside one screenshot-able code. ---- */
{
  const { encodeShare, decodeShare, shareUrl, SHARE_BASE } = await import("./share.js");
  const { mergeCfg } = await import("./config.js");
  const qrLib = (await import("./libs/qrcode.mjs")).default;
  const problems = [];

  // Every field at once: the case that catches a key the encoder skips. A field
  // added to DEFAULTS without a way to encode it shows up here as a mismatch.
  const everything = Object.fromEntries(Object.entries(core.DEFAULTS).map(([k, v]) => {
    if (k === "icons") return [k, { left: "paw", right: "note", top: "smile", bottom: "lightning" }];
    if (typeof v === "boolean") return [k, !v];
    if (typeof v === "number") return [k, v + 1];
    if (k.endsWith("Color")) return [k, v === "#FFFFFF" ? "#123456" : "#ABCDEF"];
    if (typeof v === "string") return [k, v + "x"];
    return [k, v];
  }));
  // A colour is three bytes, so its capitalisation is the one thing a packed
  // payload cannot carry. Compare colours case-folded; everything else has to
  // come back exactly.
  const fold = (cfg) => {
    const o = { ...cfg };
    for (const k of Object.keys(o)) if (k.endsWith("Color")) o[k] = String(o[k]).toUpperCase();
    return o;
  };
  const round = (cfg) => fold(mergeCfg(decodeShare(encodeShare(cfg))));
  if (JSON.stringify(round(everything)) !== JSON.stringify(fold(mergeCfg(everything)))) {
    problems.push("a design with every field changed did not survive the round trip");
  }

  // The characters that break a naive `key=value~key=value` format, plus the
  // one object in the config and a colour that would otherwise carry its hash.
  const nasty = mergeCfg({
    ...core.DEFAULTS,
    text: "A~B=C&D 100%25\nZoe 🎒",
    icons: { left: "cat", right: "", top: "", bottom: "" },
    baseColor: "#0a0B0c",
    targetWidth: 42.5,
    curveDeg: -12,
  });
  if (JSON.stringify(round(nasty)) !== JSON.stringify(fold(nasty))) {
    problems.push(`awkward text did not survive: ${JSON.stringify(decodeShare(encodeShare(nasty)).text)}`);
  }
  // The body is base64url, so the design's own text and the field names must not
  // appear in it. That is what packing the payload is for.
  const emo = mergeCfg({ ...core.DEFAULTS, text: "Alice 🎒\nRoom~12", icons: { left: "", right: "💙", top: "", bottom: "" } });
  const emoPayload = encodeShare(emo);
  if (!/^2[A-Za-z0-9_-]*$/.test(emoPayload)) problems.push(`the payload is not plain base64url: ${emoPayload}`);
  if (/Alice|Room|text=|icons=/i.test(emoPayload)) problems.push(`the payload still reads as a design: ${emoPayload}`);
  // A link in the readable format this build replaced must still open: it was
  // sent before the change and cannot be reissued.
  const legacy = "1~text=Alice%20%F0%9F%8E%92%0ARoom%7E12~icons=|%F0%9F%92%99||";
  if (JSON.stringify(mergeCfg(decodeShare(legacy))) !== JSON.stringify(emo)) problems.push("an escaped (older) link no longer opens");
  const viaHash = new URL(`${SHARE_BASE}#d=${emoPayload}`).hash.slice(3);
  if (JSON.stringify(mergeCfg(decodeShare(viaHash))) !== JSON.stringify(emo)) problems.push("a browser-escaped hash did not round-trip");

  // A link whose `|` separators were re-escaped as `%7C` by a chat app or the
  // address bar still has to reach four slots; splitting on the literal alone
  // put all of them in the left slot and drew the bars as part of the icon.
  const escaped = "1~text=Marisa%20%0AHCA%20%2F%20H%26S%20REP~icons=%E2%99%A5%7C%7C%E2%9C%A8%7C";
  const escIcons = decodeShare(escaped).icons;
  if (escIcons.left !== "♥" || escIcons.right !== "" || escIcons.top !== "✨" || escIcons.bottom !== "") {
    problems.push(`re-escaped separators split wrongly: ${JSON.stringify(escIcons)}`);
  }

  // An empty icon map is a design too, and must not come back as the default.
  const bare = mergeCfg({ ...core.DEFAULTS, icons: { left: "", right: "", top: "", bottom: "" } });
  if (round(bare).icons.left !== "") problems.push("a cleared icon slot came back filled");

  // An untouched design still needs a payload, or the link would send nothing
  // and the reader would open their OWN saved design instead.
  if (encodeShare(core.DEFAULTS) !== "2") problems.push("the default design has no version");
  let refused = false;
  try { decodeShare("9qZeCide"); } catch { refused = true; }
  if (!refused) problems.push("a payload from an unknown format was accepted");
  let garbled = false;
  try { decodeShare("2qZe~Cide"); } catch { garbled = true; }
  if (!garbled) problems.push("a payload with a bad character was accepted");

  // Size budget. A realistic keychain measures 76 characters and 33 modules;
  // past ~61 modules a screenshot through a chat app starts to lose modules, so
  // a change that doubles the payload has to fail here rather than in a remark.
  const real = mergeCfg({
    ...core.DEFAULTS, text: "Alice", font: "Bungee", sizeLine1: 9,
    baseColor: "#1E5AA8", textColor: "#F5E6C8", iconColor: "#F5E6C8",
  });
  const url = shareUrl(real, SHARE_BASE);
  const code = qrLib(0, "L");
  code.addData(unescape(encodeURIComponent(url)), "Byte");
  code.make();
  if (!/^https:\/\/textplate\.yushi91\.com\/#d=\S+$/.test(url)) problems.push(`unexpected link shape: ${url}`);
  if (!/^[\x20-\x7e]+$/.test(url)) problems.push("the link is not plain ASCII");
  if (code.getModuleCount() > 61) problems.push(`a plain name needs ${code.getModuleCount()} modules`);

  // Structure of the code itself, read back off the matrix: the three finder
  // squares, the timing row that alternates, and a quiet zone of four.
  const n = code.getModuleCount();
  const dark = (r, c) => (r < 0 || c < 0 || r >= n || c >= n ? false : code.isDark(r, c));
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    const ring = [...Array(7)].every((_, i) => dark(r0, c0 + i) && dark(r0 + 6, c0 + i)
      && dark(r0 + i, c0) && dark(r0 + i, c0 + 6));
    if (!ring || !dark(r0 + 3, c0 + 3)) problems.push(`finder square at ${r0},${c0} is not a QR finder`);
  }
  for (let i = 8; i < n - 8; i++) {
    if (dark(6, i) === dark(6, i + 1)) problems.push("the timing row does not alternate");
  }
  if (n % 4 !== 1) problems.push(`module count ${n} is not 1 mod 4`);

  if (problems.length) {
    failures++;
    console.log("FAIL  share link        " + problems.join("; "));
  } else {
    console.log(`PASS  share link        ${url.length} chars of link, ${n} modules, every field round-trips`);
  }
}

// The finished product spans all parts, not just the original base.
{
  const parts = lettering("Māia").map(p => ({ ...p, mesh: core.extrudePart(p) }));
  const verts = parts.flatMap(p => p.mesh.verts);
  const edge = Math.min(...verts.map(v => v[0])) + 180;
  const vertex = parts.at(-1).mesh.verts[0];
  vertex[0] = edge;
  const zip = globalThis.fflate.unzipSync(core.to3MF(parts));
  const xml = new TextDecoder().decode(zip["3D/3dmodel.model"]);
  const dx = Number(xml.match(/<item .*?transform="([^"]+)"/)[1].split(" ")[9]);
  const xs = Array.from(xml.matchAll(/<vertex x="([^"]+)"/g), m => Number(m[1]) + dx);
  assert.ok(Math.abs(Math.min(...xs)) < 1e-6 && Math.abs(Math.max(...xs) - 180) < 1e-6);
  vertex[0] += 0.01;
  assert.throws(() => core.to3MF(parts), /180 mm/);
  assert.throws(() => core.toOBJ(parts), /180 mm/);
  assert.throws(() => core.toBinarySTL(core.mergeMeshes(parts.map(p => p.mesh))), /180 mm/);
  vertex[0] = 0;
  vertex[1] += 220;
  assert.throws(() => core.to3MF(parts), /180 mm/);
}

/* ---- 3MF packaging: colours reach the slicer palette, and any core reader
 * can open the file. The two promises are checked together because they pull in
 * opposite directions: Bambu's project metadata is what makes filaments per
 * part work, the core shape is what makes lib3mf (and Cura, and 3D Viewer)
 * willing to open it at all. ---- */
{
  const model = core.buildModel({ mode: "engraved", baseColor: "#1A1A1A", iconColor: "#D6202A" }, font, { emojiFont });
  const parts = model.parts.map((p) => ({ name: p.name, color: p.color, mesh: core.extrudePart(p) }));
  const zip = globalThis.fflate.unzipSync(new Uint8Array(core.to3MF(parts, "t")));
  const dec = new TextDecoder();
  const names = Object.keys(zip).sort();
  const main = dec.decode(zip["3D/3dmodel.model"]);
  const settings = JSON.parse(dec.decode(zip["Metadata/project_settings.config"]));
  const ms = dec.decode(zip["Metadata/model_settings.config"]);
  const partBlocks = [...ms.matchAll(/<part id="\d+"[\s\S]*?<\/part>/g)].map((m) => m[0]);
  const extruders = partBlocks.map((b) => +(b.match(/key="extruder" value="(\d+)"/) || [])[1]);
  const palette = settings.filament_colour;
  const problems = [];

  // Bambu reads project settings only from a file it thinks it wrote.
  if (!/<metadata name="Application">BambuStudio-[\d.]+<\/metadata>/.test(main)) {
    problems.push("missing Bambu Studio project marker");
  }
  if (palette?.join(" ") !== "#1A1A1A #FFFFFF #D6202A") {
    problems.push(`unexpected palette: ${palette}`);
  }
  // One extruder per part, in part order, all inside the palette: the base
  // plate and the second same-coloured part share slot 1.
  if (extruders.length !== parts.length) {
    problems.push(`${extruders.length} extruder entries for ${parts.length} parts`);
  }
  if (extruders.some((e) => e < 1 || e > palette.length)) {
    problems.push(`extruder outside the palette: ${extruders}`);
  }
  if (extruders[0] !== 1) problems.push(`first part is not filament 1: ${extruders}`);

  // Core spec, the part that decides whether lib3mf opens the file at all:
  // one model part, resources sharing one id space, every reference resolving.
  // The shape is a wrapper object holding one component per colour part, which
  // is how Bambu Studio itself stores a multi-colour object.
  const modelParts = names.filter((n) => n.endsWith(".model"));
  if (modelParts.join() !== "3D/3dmodel.model") {
    problems.push(`expected one model part, got ${modelParts.join()}`);
  }
  const ids = [...main.matchAll(/<(?:object|basematerials) id="(\d+)"/g)].map((m) => m[1]);
  if (ids.length !== new Set(ids).size) problems.push(`duplicate resource ids: ${ids}`);
  const objectIds = [...main.matchAll(/<object id="(\d+)"/g)].map((m) => m[1]);
  const volumes = [...main.matchAll(/<object id="(\d+)"[^>]*pid="\d+"/g)].map((m) => m[1]);
  const wrapper = objectIds.filter((id) => !volumes.includes(id));
  const items = [...main.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1]);
  if (volumes.length !== parts.length) problems.push(`${volumes.length} volumes for ${parts.length} parts`);
  if (wrapper.join() !== items.join() || items.length !== 1) {
    problems.push(`build item ${items} is not the single wrapper of objects ${objectIds}`);
  }
  const components = [...main.matchAll(/<component objectid="(\d+)"/g)].map((m) => m[1]);
  if (components.join() !== volumes.join()) {
    problems.push(`components ${components} vs volumes ${volumes}`);
  }
  const settingIds = [...ms.matchAll(/<object id="(\d+)"/g)].map((m) => m[1]);
  if (settingIds.join() !== wrapper.join()) {
    problems.push(`model_settings ids ${settingIds} vs wrapper ${wrapper}`);
  }
  // Bambu Studio pairs a <part> with a volume by matching ids. Numbering parts
  // 1..n while the volumes are 2..n+1 fails the whole plate at 80% with
  // `found slicing or export error` and no other message.
  const partIds = [...ms.matchAll(/<part id="(\d+)"/g)].map((m) => m[1]);
  if (partIds.join() !== volumes.join()) {
    problems.push(`part ids ${partIds} vs volume ids ${volumes}`);
  }
  // No Bambu-only attributes on core elements: lib3mf warns once per item about
  // `printable` and a core-only reader has no reason to tolerate it.
  for (const tag of ["item", "build", "model"]) {
    const attrs = [...main.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "g"))]
      .flatMap((m) => [...m[1].matchAll(/([\w:]+)=/g)].map((a) => a[1]))
      .filter((a) => !a.startsWith("xmlns") && !(tag === "item" ? ["objectid", "transform", "partnumber"] : ["unit", "xml:lang", "xmlns", "requiredextensions", "name", "displaycolor", "pid", "pindex", "type", "id"]).includes(a));
    if (attrs.length) problems.push(`<${tag}> carries non-core attributes: ${attrs.join(", ")}`);
  }
  const triangleCounts = volumes.map((id) => {
    const body = main.match(new RegExp(`<object id="${id}"[^>]*>([\\s\\S]*?)</object>`))[1];
    return (body.match(/<triangle /g) || []).length;
  });
  if (triangleCounts.join() !== parts.map((p) => p.mesh.tris.length).join()) {
    problems.push(`triangle counts ${triangleCounts} vs ${parts.map((p) => p.mesh.tris.length)}`);
  }

  const placements = [...main.matchAll(/<item objectid="\d+" transform="([^"]+)"/g)].map((m) => m[1]);
  if (placements.length !== 1) problems.push(`${placements.length} placements, expected one on the wrapper`);
  const transform = main.match(/<item [^>]*transform="([^"]+)"/)?.[1].split(" ").map(Number);
  const vertices = parts.flatMap((p) => p.mesh.verts);
  for (const axis of [0, 1]) {
    const coords = vertices.map((v) => v[axis] + (transform?.[9 + axis] ?? NaN));
    const center = (Math.min(...coords) + Math.max(...coords)) / 2;
    if (!(Math.abs(center - 90) < 0.001)) problems.push(`model is off center on axis ${axis}: ${center}`);
  }

  if (problems.length) {
    failures++;
    console.log("FAIL  3mf package        " + problems.join("; "));
  } else {
    console.log(`PASS  3mf package        ${palette.length} filament(s): ${palette.join(" ")}, `
      + `${parts.length} volumes of one wrapper, part ids match volume ids`);
  }
}

console.log(failures ? `\n${failures} failing case(s)` : "\nall cases watertight, correctly wound, positive volume");
process.exit(failures ? 1 : 0);
