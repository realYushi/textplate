/**
 * Headless smoke test: build a matrix of configurations and assert that every
 * extruded part is a closed manifold (every edge shared by exactly two faces).
 *
 *   node _test.mjs
 */
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";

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

const core = await import("./core.js");

const buf = fs.readFileSync(path.join(here, "fonts", "f_DynaPuff.ttf"));
const font = globalThis.opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

// Icons are emoji, so every build needs the emoji font as well as the text one.
const ebuf = fs.readFileSync(path.join(here, "fonts", "NotoEmoji.ttf"));
const emojiFont = globalThis.opentype.parse(ebuf.buffer.slice(ebuf.byteOffset, ebuf.byteOffset + ebuf.byteLength));
core.ICONS._font = emojiFont;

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

const cases = {
  "raised": {},
  "engraved": { mode: "engraved", raiseHeight: 1.0 },
  // Inlay is the DEFAULT for engraving now, so the interesting case is the one
  // where it is turned off — that is what a single-filament print needs.
  "engraved no inlay": { mode: "engraved", inlay: false },
  "engraved+inlay": { mode: "engraved", inlay: true },
  "floating": { mode: "floating", text: "LUCY" },
  "magnet": { magnet: true, magnetCount: 2 },
  "magnet 4": { magnet: true, magnetCount: 4, magnetSpacing: 8, magnetDiameter: 4 },
  "engraved+magnet": { mode: "engraved", magnet: true, magnetCount: 3, magnetSpacing: 12 },
  "ring slot": { ringStyle: "slot" },
  "ring hole": { ringStyle: "hole", ringWall: 3, outline: 3.5 },
  "ring top": { ringSide: "top" },
  "curved": { text: "BIRTHDAY", curveDeg: 60, icon: "none" },
  "two lines": { text: "Happy\nBirthday" },
  "uppercase": { uppercase: true, text: "Alexander", sizeLine1: 9 },
  "icon right": { icon: "crown", iconSide: "right", text: "MAX" },
  "icon bottom": { icon: "paw", iconSide: "bottom" },
  "max width": { maxWidth: 40, text: "Bartholomew" },
  "max width+icon": { maxWidth: 42, text: "Bartholomew", icon: "star", iconSize: 12 },
  "no icon": { icon: "none" },
};

let failures = 0;
for (const [name, cfg] of Object.entries(cases)) {
  const t0 = performance.now();
  try {
    const model = core.buildModel(cfg, font, { emojiFont });
    const parts = model.parts.map((p) => core.extrudePart(p));
    const audits = parts.map(audit);
    // A max_width is advertised as an upper bound, so it gets asserted as one.
    const tooWide = cfg.maxWidth > 0 && model.info.plateW > cfg.maxWidth + 0.05;
    const ok = audits.every((a) => a.unpaired === 0 && a.reversed === 0 && a.volume > 0) && !tooWide;
    if (!ok) failures++;
    if (tooWide) console.log(`      ! plate is ${model.info.plateW} mm, max_width was ${cfg.maxWidth} mm`);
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

  if (problems.length) {
    failures++;
    console.log("FAIL  keyring ear        " + problems.join("; "));
  } else {
    console.log("PASS  keyring ear        attached and symmetric on all 3 sides x 3 styles");
  }
}

/* ---- 3MF packaging: colours must reach the slicer palette ---------------- */
{
  const model = core.buildModel({}, font, { emojiFont });
  const parts = model.parts.map((p) => ({ name: p.name, color: p.color, mesh: core.extrudePart(p) }));
  const zip = globalThis.fflate.unzipSync(new Uint8Array(core.to3MF(parts, "t")));
  const dec = new TextDecoder();
  const settings = JSON.parse(dec.decode(zip["Metadata/project_settings.config"]));
  const ms = dec.decode(zip["Metadata/model_settings.config"]);
  const extruders = [...ms.matchAll(/<metadata key="extruder" value="(\d+)"\/>/g)].map((m) => +m[1]);
  const palette = settings.filament_colour;
  const problems = [];
  if (!palette) problems.push("no filament_colour in project_settings.config");
  if (palette && palette.length !== new Set(parts.map((p) => p.color.toLowerCase())).size) {
    problems.push(`palette has ${palette.length} entries for ${new Set(parts.map((p) => p.color)).size} distinct colours`);
  }
  if (!extruders.length) problems.push("no extruder assignment in model_settings.config");
  if (extruders.some((e) => e < 1 || e > (palette ? palette.length : 0))) {
    problems.push(`extruder out of palette range: ${extruders}`);
  }
  if (problems.length) {
    failures++;
    console.log("FAIL  3mf colours        " + problems.join("; "));
  } else {
    console.log(`PASS  3mf colours        ${palette.length} filament(s): ${palette.join(" ")}`);
  }
}

console.log(failures ? `\n${failures} failing case(s)` : "\nall cases watertight, correctly wound, positive volume");
process.exit(failures ? 1 : 0);
