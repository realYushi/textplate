/* core.js — textplate in the browser.
 *
 * Pure ES module. No build step, no bundler, no server framework: the page
 * loads it directly. Everything the Python package does (flatten glyphs, boolean
 * ops, extrude, export STL/OBJ/3MF, raytrace a preview) is reimplemented here so
 * the same generator runs offline in a tab.
 *
 * Layout of this file:
 *   1. numeric helpers + Clipper bridge
 *   2. text shaping (opentype.js -> mm polylines, kerning, lines, arc)
 *   3. shapes (icons, keyring ear)
 *   4. model build (plate / relief / engraving / magnets / fit)
 *   5. meshing (earcut + walls) and writers (STL / OBJ / 3MF)
 *   6. preview raytracer
 */

/* ------------------------------------------------------------------ 1. util */

const CURVE_STEPS = 10;
const CLIP_SCALE = 1000; // clipper works in integers: 1/1000 mm
/* Thinnest stroke worth printing, in mm. A 0.4 mm nozzle struggles below it.
 * textplate/model.py names the same number, and tests/test_cli.py fails when
 * the two drift apart. */
const THIN_STROKE_MM = 0.45;
const SHELLS = new Set(["base", "plate_top"]);
const OV = 0.15;         // mm of overlap between stacked parts

/** Call into the global ClipperLib loaded by a plain <script> tag. */
const CL = () => globalThis.ClipperLib;

/** earcut ships as UMD: the browser build exposes the fn as `.default`. */
const earcutFn = () =>
  typeof globalThis.earcut === "function" ? globalThis.earcut : globalThis.earcut.default;

/** A "polys" value is an array of groups; a group is [outerRing, ...holeRings]. */
export function flattenGroups(groups) {
  const out = [];
  for (const g of groups) for (const ring of g) out.push(ring);
  return out;
}

function pathsToClipper(polys) {
  return flattenGroups(polys).map((p) =>
    p.map(([x, y]) => ({ X: Math.round(x * CLIP_SCALE), Y: Math.round(y * CLIP_SCALE) })),
  );
}

function clipperToPaths(paths) {
  return paths.map((p) => p.map((pt) => [pt.X / CLIP_SCALE, pt.Y / CLIP_SCALE]));
}

function clipperToGroups(tree) {
  return polyTreeToGroups(tree).map((g) =>
    g.map((ring) => ring.map((pt) => [pt.X / CLIP_SCALE, pt.Y / CLIP_SCALE])));
}

/**
 * Flatten a PolyTree into [[outer, hole, hole...], ...] groups.
 * A PolyTree alternates levels: outer -> hole -> island -> hole-in-island...
 * so only nodes at even depth start a new group.
 */
function polyTreeToGroups(node) {
  const out = [];
  // A PolyTree alternates outer -> hole -> island -> hole ... A solid nested
  // inside a hole is its own region (the eyes and mouth of a NotoEmoji smiley
  // sit inside the ring formed by the face outline). Recursing without
  // collecting the child region silently deleted every such island.
  const region = (outerNode) => {
    const group = [outerNode.Contour()];
    for (const hole of outerNode.Childs()) {
      if (hole.Contour().length >= 3) group.push(hole.Contour());
      for (const island of hole.Childs()) {
        const g = region(island).filter((r) => r.length >= 3);
        if (g.length) out.push(g);
      }
    }
    return group;
  };
  for (const child of node.Childs()) {
    const g = region(child).filter((r) => r.length >= 3);
    if (g.length) out.push(g);
  }
  return out;
}

/**
 * Boolean op on polygon sets. `polys` is an array of arrays of rings; the first
 * ring of each is the outer boundary, the rest are holes (even-odd is handled by
 * Clipper's NonZero/pftEvenOdd flag we pass).
 */
export function boolOp(a, b, op) {
  const c = new (CL().Clipper)();
  c.AddPaths(pathsToClipper(a), CL().PolyType.ptSubject, true);
  if (b && b.length) c.AddPaths(pathsToClipper(b), CL().PolyType.ptClip, true);
  const tree = new (CL().PolyTree)();
  const ok = c.Execute(
    op === "union" ? CL().ClipType.ctUnion
      : op === "diff" ? CL().ClipType.ctDifference
      : op === "xor" ? CL().ClipType.ctXor
      : CL().ClipType.ctIntersection,
    tree,
    CL().PolyFillType.pftNonZero,
    CL().PolyFillType.pftNonZero,
  );
  if (!ok) return [];
  return clipperToGroups(tree);
}

/** Offset (dilate d>0 / erode d<0) of a polygon set, with round joins. */
export function offset(polys, d, arcTol = 18, join = null) {
  // arcTolerance is in scaled units (1e-3 mm). 0.2 -> 0.0002 mm made Clipper
  // emit ~7x more vertices than needed on every round join; 18 -> 0.018 mm is
  // still far below the nozzle width.
  const co = new (CL().ClipperOffset)(2, arcTol);
  co.AddPaths(
    pathsToClipper(polys),
    join || CL().JoinType.jtRound,
    d > 0 ? CL().EndType.etClosedPolygon : CL().EndType.etClosedPolygon,
  );
  const tree = new (CL().PolyTree)();
  co.Execute(tree, d * CLIP_SCALE);
  return clipperToGroups(tree);
}

/** Fill raw TrueType contours with the even-odd rule -> polygon groups. */
/**
 * Resolve a set of glyph contours into filled polygons.
 *
 * NON-ZERO winding, not even-odd. TrueType specifies non-zero for glyph
 * outlines, and NotoEmoji builds a shape like 🎂 out of overlapping strokes:
 * with even-odd those overlaps are punched out as holes and the emoji renders
 * as an empty outline (measured: 122 mm² instead of 346 mm²). Text fonts agree
 * between the two rules to within 0.7%, where the difference is exactly the
 * overlap that even-odd wrongly cuts away.
 */
export function evenOdd(contours) {
  const rings = contours.filter((r) => r.length >= 3).map(close);
  if (!rings.length) return [];
  const c = new (CL().Clipper)();
  c.AddPaths(pathsToClipper([rings]), CL().PolyType.ptSubject, true);
  const tree = new (CL().PolyTree)();
  c.Execute(CL().ClipType.ctUnion, tree, CL().PolyFillType.pftNonZero, CL().PolyFillType.pftNonZero);
  return clipperToGroups(tree);
}

const close = (ring) => {
  const r = ring.slice();
  const a = r[0], b = r[r.length - 1];
  if (a[0] !== b[0] || a[1] !== b[1]) r.push(a);
  return r;
};

/**
 * Weld touching contours apart.
 *
 * Two rings that share an exact vertex make the extrude step emit the same edge
 * from both of them, which breaks edge pairing (4 uses of one edge = an
 * unpaired-edge count on a model that looks perfect). This happens for real:
 * curved text and stacked two-line text both produce coincident outlines.
 * A tiny +d/-d round trip moves each shared vertex onto its own arc so the
 * rings no longer touch. Must stay small: at 0.02 mm the round join blows
 * corners back into contact and makes it worse again (measured: 0 -> 151).
 */
export function weldContours(polys, eps = 0.003) {
  if (!polys.length) return polys;
  // Per group: ClipperOffset compares every input ring against the others, so
  // one call with ~100 rings costs 63 ms while the same work split over 46
  // groups costs ~15 ms. Groups are already disjoint solids, so welding them
  // independently is equivalent — the round trip only unbinds rings that touch
  // at a point, and that contact is always within a single group.
  if (polys.length > 4) {
    const out = [];
    for (const g of polys) {
      const grown = offset([g], eps);
      const back = grown.length ? offset(grown, -eps) : [];
      out.push(...(back.length ? back : [g]));
    }
    if (out.length) return out;
  }
  const grown = offset(polys, eps);
  if (!grown.length) return polys;
  const back = offset(grown, -eps);
  return back.length ? back : polys;
}

/**
 * Round-trip buffer (+eps then -eps) to smooth away sub-eps pinches, slivers and
 * self-touching contours that would otherwise break edge pairing in the mesh.
 */
export function clean(polys, eps = 0.02) {
  if (!polys.length) return polys;
  const grown = offset(polys, eps);
  if (!grown.length) return polys;
  const back = offset(grown, -eps);
  return back.length ? back : polys;
}

/**
 * Douglas–Peucker on every ring of a polygon group.
 *
 * Flattened TrueType curves arrive at ~10 segments per curve, which makes the
 * offset step (superlinear in vertex count) dominate the whole build: 1570
 * points cost 124 ms, 362 points cost 8 ms. A 0.02 mm tolerance is far below
 * what a 0.4 mm nozzle can resolve, so this is free accuracy-wise — but it
 * must be gentler for export, hence the tolerance is a parameter.
 */
export function simplifyPolys(polys, tol) {
  if (!(tol > 0)) return polys;
  const out = [];
  for (const group of polys) {
    const g = [];
    for (const ring of group) {
      const r = ring.length > 3 ? dpRing(ring, tol) : ring;
      if (r.length >= 3) g.push(r);
    }
    if (g.length) out.push(g);
  }
  return out;
}

function dpRing(ring, tol) {
  const n = ring.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const t2 = tol * tol;
  const stack = [0, n - 1];
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    if (b - a < 2) continue;
    const ax = ring[a][0], ay = ring[a][1];
    const dx = ring[b][0] - ax, dy = ring[b][1] - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = ring[i][0], py = ring[i][1];
      let d2;
      if (len2 < 1e-12) {
        d2 = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        let t = ((px - ax) * dx + (py - ay) * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d2 > best) { best = d2; bi = i; }
    }
    if (best > t2) { keep[bi] = 1; stack.push(a, bi, bi, b); }
  }
  const res = [];
  for (let i = 0; i < n; i++) if (keep[i]) res.push(ring[i]);
  return res.length >= 3 ? res : ring;
}

export function bounds(polys) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of flattenGroups(polys)) for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0 };
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

const mapRings = (polys, fn) => polys.map((g) => g.map((ring) => ring.map(fn)));

export const translate = (polys, dx, dy) => mapRings(polys, ([x, y]) => [x + dx, y + dy]);
export const scalePolys = (polys, k) => mapRings(polys, ([x, y]) => [x * k, y * k]);

const circleRing = (cx, cy, r, n = 64) => {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return close(pts);
};
const circle = (cx, cy, r, n = 64) => [circleRing(cx, cy, r, n)];

const roundRectPath = (x0, y0, x1, y1, r, n = 8) => {
  const pts = [];
  const corners = [
    [x1 - r, y0 + r, -90, 0],
    [x1 - r, y1 - r, 0, 90],
    [x0 + r, y1 - r, 90, 180],
    [x0 + r, y0 + r, 180, 270],
  ];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return close(pts);
};

/* --------------------------------------------------------------- 2. shaping */

/**
 * Flatten one opentype Path into closed millimetre contours.
 * `sizeMm` is the em size (same meaning as OpenSCAD's text(size=)).
 */
export function pathToContours(path) {
  // opentype.js already returns millimetres (we ask for sizeMm) but with a
  // y-down / baseline-at-0 convention, so flip y to get +y = up.
  const k = 1;
  const out = [];
  let cur = null;
  let px = 0, py = 0;
  const push = (x, y) => { cur.push([x * k, -y * k]); px = x; py = y; };
  for (const c of path.commands) {
    if (c.type === "M") {
      cur = [];
      out.push(cur);
      push(c.x, c.y);
    } else if (c.type === "L") {
      push(c.x, c.y);
    } else if (c.type === "Q") {
      const x0 = px, y0 = py;
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS, u = 1 - t;
        push(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x,
             u * u * y0 + 2 * u * t * c.y1 + t * t * c.y);
      }
    } else if (c.type === "C") {
      const x0 = px, y0 = py;
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS, u = 1 - t;
        push(
          u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
        );
      }
    } else if (c.type === "Z") {
      cur = null;
    }
  }
  return out.filter((p) => p.length > 2);
}

/* ------------------------------------------------------ 2b. emoji sequences */

/**
 * Collect the type-4 (ligature) GSUB subtables from a font.
 *
 * opentype.js ships a shaper, but it only registers features inside `arab` and
 * `latn` *word contexts* (`defaultRenderOptions.features`), so emoji text never
 * enters a context and none of the font's substitutions are ever applied —
 * `👨‍👩‍👧` comes back as five separate glyphs. Emoji fonts encode ZWJ sequences,
 * regional-indicator flags, keycaps and skin tones as ordinary GSUB ligatures
 * (Noto Emoji has 227 subtable coverages for them), so the substitution can be
 * driven directly from the tables.
 */
function ligatureTables(font) {
  const gsub = font.tables && font.tables.gsub;
  if (!gsub || !gsub.lookups) return [];
  const out = [];
  for (const lk of gsub.lookups) {
    for (const st of lk.subtables || []) {
      if (lk.lookupType === 4 && st.substFormat === 1 && st.ligatureSets && st.coverage) {
        const cov = st.coverage.glyphs || st.coverage;
        if (cov && typeof cov.indexOf === "function") out.push({ cov, sets: st.ligatureSets });
      }
    }
  }
  return out;
}

/**
 * Replace glyph-id sequences by the font's ligatures (longest match wins).
 *
 * `components` in a ligature record excludes the parent glyph (which the
 * coverage index already matched), so a match consumes `1 + components.length`.
 * Repeated passes are needed because one substitution can expose another
 * (`👍` + tone -> `👍`, then that result joins with ZWJ + 🦰).
 */
export function applyLigatures(font, gids) {
  const tables = font.__ligTables || (font.__ligTables = ligatureTables(font));
  if (!tables.length || !gids.length) return gids.slice();
  let seq = gids.slice();
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const out = [];
    let i = 0;
    while (i < seq.length) {
      let best = null;
      for (const t of tables) {
        const ci = t.cov.indexOf(seq[i]);
        if (ci < 0) continue;
        const set = t.sets[ci];
        if (!set) continue;
        for (const lig of set) {
          const comps = lig.components || [];
          if (1 + comps.length > seq.length - i) continue;
          if (best && comps.length <= best.comps.length) continue;
          let ok = true;
          for (let j = 0; j < comps.length; j++) {
            if (seq[i + 1 + j] !== comps[j]) { ok = false; break; }
          }
          if (ok) best = { comps, ligGlyph: lig.ligGlyph };
        }
      }
      if (best) {
        out.push(best.ligGlyph);
        i += 1 + best.comps.length;
        changed = true;
      } else {
        out.push(seq[i]);
        i += 1;
      }
    }
    seq = out;
    if (!changed) break;
  }
  return seq;
}

/**
 * Cluster a string into glyph runs, resolving emoji sequences to one glyph.
 *
 * Also drops variation selectors and ZWJ when the font has no ligature for the
 * cluster, because their advance is often non-zero and would otherwise leave a
 * visible hole between glyphs.
 */
/**
 * Resolve one cluster against one font. Returns [] when the font cannot draw it.
 *
 * A cluster is "drawable" only if EVERY base codepoint has a glyph — otherwise
 * a name typed as `Happy 🎂` would render `🎂` as the primary font's .notdef box
 * instead of falling through to the emoji font.
 */
function clusterGids(font, cluster) {
  const zwj = font.charToGlyphIndex("\u200d");
  const gids = [];
  let missing = false;
  for (const ch of cluster) {
    const cp = ch.codePointAt(0);
    // Variation selectors are presentation hints with no ink. Emoji fonts do
    // NOT include them in their ligature records (Noto Emoji maps `one`+`20E3`
    // to a keycap, not `one`+`FE0F`+`20E3`), so leaving them in would make
    // every sequence fail to match.
    if (isVariationSelector(cp)) continue;
    const g = font.charToGlyphIndex(ch);
    if (!g) { missing = true; break; }
    gids.push(g);
  }
  if (missing) return [];
  const out = [];
  for (const gid of applyLigatures(font, gids)) {
    // A ZWJ that survived shaping matched no ligature; drawing it would add
    // an unsightly gap (its advance is not zero in these fonts).
    if (gid === zwj) continue;
    out.push(gid);
  }
  return out;
}

/**
 * Resolve a string to a flat list of { font, gid } glyphs.
 *
 * With a `fallback` font (the emoji face), any cluster the primary font cannot
 * draw switches to it — so a single line can mix lettering and emoji. Without
 * one, the primary font's own glyphs are used (and .notdef for the rest).
 */
export function glyphRuns(font, text, fallback = null) {
  const runs = [];
  for (const cluster of segmentEmoji(text)) {
    let picked = clusterGids(font, cluster);
    let owner = font;
    if (!picked.length && fallback) {
      const alt = clusterGids(fallback, cluster);
      if (alt.length) { picked = alt; owner = fallback; }
    }
    if (!picked.length) {
      // Nothing can draw it: fall back to the notdef glyph so the gap is a
      // visible box rather than a silent omission.
      const nd = font.charToGlyphIndex("\ufffd") || 0;
      picked = [nd];
    }
    for (const gid of picked) runs.push({ font: owner, gid });
  }
  return runs;
}

/** True when the string contains codepoints that only an emoji font can draw. */
export function hasEmoji(text) {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x1f000 || (cp >= 0x2190 && cp <= 0x2bff) || cp === 0x20e3
      || (cp >= 0xfe0f && cp <= 0xfe0f) || cp === 0x200d) return true;
  }
  return false;
}

const isVariationSelector = (cp) => cp >= 0xfe00 && cp <= 0xfe0f;

/* ZWJ and the variation selectors never carry ink of their own. */
const ZERO_WIDTH = new Set([0x200d, 0xfe0e, 0xfe0f, 0xfe00, 0xfe01, 0xfe02, 0xfe03,
  0xfe04, 0xfe05, 0xfe06, 0xfe07, 0xfe08, 0xfe09, 0xfe0a, 0xfe0b, 0xfe0c, 0xfe0d]);

const isRegional = (cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
const isModifier = (cp) => cp >= 0x1f3fb && cp <= 0x1f3ff;   // skin tones
const isHair = (cp) => cp >= 0x1f9b0 && cp <= 0x1f9b3;        // red/curly/white/bald

/**
 * Split text into grapheme-ish clusters that the font can ligate as a unit.
 *
 * This is intentionally a small, emoji-specific approximation of UAX #29: it
 * groups a base codepoint with its emoji modifiers, its variation selectors,
 * anything joined through ZWJ, and pairs regional indicators into flags. That
 * covers every RGI sequence without pulling in a full segmenter.
 */
export function segmentEmoji(text) {
  const cps = [...text];
  const out = [];
  let i = 0;
  while (i < cps.length) {
    const cp = cps[i].codePointAt(0);
    // a flag is exactly two regional indicators
    if (isRegional(cp) && i + 1 < cps.length && isRegional(cps[i + 1].codePointAt(0))) {
      out.push(cps[i] + cps[i + 1]);
      i += 2;
      continue;
    }
    let cluster = cps[i];
    i++;
    while (i < cps.length) {
      const n = cps[i].codePointAt(0);
      if (isModifier(n) || isHair(n) || isVariationSelector(n)) {
        cluster += cps[i];
        i++;
        continue;
      }
      // keycap sequences: base + VS16 + U+20E3
      if (n === 0x20e3) { cluster += cps[i]; i++; continue; }
      // A joiner binds the NEXT character into this cluster, and that
      // character in turn may carry its own selectors — so keep looping
      // instead of ending the cluster at the ZWJ.
      if (n === 0x200d) {
        cluster += cps[i];
        i++;
        if (i < cps.length) { cluster += cps[i]; i++; }
        continue;
      }
      break;
    }
    out.push(cluster);
  }
  return out;
}

/**
 * Shape `text` into polygons. Returns { polys, lines: [{advance, asc, desc}], upem }.
 * `sizeMm` may be a number (all lines) or an array (per line, shortened with the last value).
 */
export function shapeText(font, text, opts = {}) {
  const {
    sizeMm = 7.5,
    letterSpacing = 0,
    lineGap = 0,
    align = "center",
    uppercase = false,
    curveDeg = 0,
    emojiFont = null,
  } = opts;
  const upem = font.unitsPerEm;
  const raw = uppercase ? text.toUpperCase() : text;
  const lines = raw.split("\n");
  const sizes = Array.isArray(sizeMm) ? sizeMm : lines.map(() => sizeMm);

  // ---- per line: glyph contours in mm plus metrics
  const lineData = lines.map((line, li) => {
    const size = sizes[Math.min(li, sizes.length - 1)];
    let x = 0;
    const contours = [];
    let prev = null;
    // Walk resolved glyphs rather than characters: a ZWJ family or a flag is
    // ONE glyph in the font, and shaping it character-by-character would place
    // every component separately. Each glyph carries its own face, because a
    // mixed line can switch to the emoji font mid-word.
    for (const { font: gf, gid } of glyphRuns(font, line, opts.emojiFont || null)) {
      const glyph = gf.glyphs.get(gid) || gf.glyphs.get(0);
      const kf = size / gf.unitsPerEm;
      if (prev && prev.font === gf) x += gf.getKerningValue(prev.glyph, glyph) * kf;
      const p = glyph.getPath(x, 0, size);
      for (const c of pathToContours(p)) contours.push(c);
      x += glyph.advanceWidth * kf + letterSpacing;
      prev = { font: gf, glyph };
    }
    const scale = font.tables.os2?.sCapHeight
      ? font.tables.os2.sCapHeight / upem
      : 0.7;
    return {
      contours,
      advance: Math.max(0, x - letterSpacing),
      asc: (font.ascender / upem) * size,
      desc: (font.descender / upem) * size,
      cap: scale * size,
      size,
    };
  });

  // ---- vertical placement: line 1 on top, walk downwards
  const gap = lineGap;
  let top = lineData[0].asc;
  for (const ld of lineData) ld.yTop = top;
  for (let i = 1; i < lineData.length; i++) {
    top -= lineData[i - 1].cap + gap + lineData[i].cap;
    lineData[i].yTop = top;
  }
  const placed = lineData.map((ld) => {
    const dy = ld.yTop - ld.asc;
    return ld.contours.map((c) => c.map(([x, y]) => [x, y + dy]));
  });
  // horizontal alignment
  const width = Math.max(...lineData.map((l) => l.advance), 0);
  const aligned = placed.map((contours, i) => {
    const dx = align === "left" ? 0 : align === "right" ? width - lineData[i].advance : (width - lineData[i].advance) / 2;
    return contours.map((c) => c.map(([x, y]) => [x + dx, y]));
  });

  let contours = aligned.flat();
  // vertical centring of the whole block
  const all = boundsOfContours(contours);
  const cy = (all.y0 + all.y1) / 2;
  contours = contours.map((c) => c.map(([x, y]) => [x, y - cy]));

  // The frame the curve is bent around, kept so anything else that belongs to
  // the same composition can ride it. An icon beside a bent word used to sit
  // flat against the arc's bounding box, which is nowhere near the words: the
  // band is what curves, and the icon is part of the band.
  const flat = boundsOfContours(contours);
  let arc = null;
  if (Math.abs(curveDeg) > 0.5) {
    const bent = arcBend(contours, curveDeg);
    contours = bent.polys;
    arc = { bbox: bent.bbox, deg: curveDeg, shift: bent.shift };
  }
  // Resolve overlaps on a simplified copy. `evenOdd` runs a full Clipper union,
  // and its cost is quadratic-ish in ring points: 16 586 raw points cost 123 ms,
  // the same rings at 0.02 mm cost 33 ms and give the identical 46 groups /
  // 100 rings. The raw contours are still returned for callers that need exact
  // glyph outlines (only the export path uses `polys`).
  const tol = opts.simplifyTol > 0 ? opts.simplifyTol : 0;
  const forUnion = tol
    ? contours.map((r) => {
        const g = simplifyPolys([[r]], tol);
        // g is [group], group is [ring] — unwrap both, and keep the original
        // ring when simplification collapses it below a triangle.
        const simp = g.length && g[0].length ? g[0][0] : null;
        return simp || r;
      })
    : contours;
  return {
    polys: evenOdd(forUnion),
    contours,
    lines: lineData.map((l) => ({ advance: l.advance, cap: l.cap })),
    width,
    upem,
    // Bounds before the bend, and the bend itself: a caller that places
    // anything relative to the text (an icon, a lug) needs the flat frame and
    // the same arc, not the bent bounding box.
    flat,
    arc,
  };
}

function boundsOfContours(contours) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of contours) for (const [x, y] of c) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0 };
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/** Bend text along an arc of `deg` total sweep (0 = flat). */
export function bendToArc(contours, deg) {
  return arcBend(contours, deg).polys;
}

/**
 * Bend flat contours onto an arc, and report the frame that was used.
 *
 * `bbox` is measured across the composition, so every polygon bent with the
 * same frame shares one circle: text and the icons beside it cannot drift apart
 * by being measured separately. `shift` is the translation that lands the bent
 * set centred on the origin; anything else riding the arc has to apply it too.
 */
function arcBend(polys, deg) {
  const bbox = boundsOfContours(polys);
  const bend = arcMap(bbox, deg);
  const bent = polys.map((c) => c.map(bend));
  const after = boundsOfContours(bent);
  const shift = [-(after.x0 + after.x1) / 2, -(after.y0 + after.y1) / 2];
  return {
    polys: bent.map((c) => c.map(([x, y]) => [x + shift[0], y + shift[1]])),
    bbox,
    deg,
    shift,
  };
}

/** The point map for a `deg` sweep across `bbox`; no translation applied. */
function arcMap(bbox, deg) {
  const sweep = (Math.abs(deg) * Math.PI) / 180;
  const R = Math.max(bbox.w, 1e-3) / Math.max(sweep, 1e-6);
  const mid = (bbox.x0 + bbox.x1) / 2;
  // Wrap around a circle of radius R whose centre sits R below the baseline:
  // local height maps to radius, horizontal offset to angle, so the middle of
  // the string rises and its ends fall (an arch, not a bowl).
  return ([x, y]) => {
    const theta = (x - mid) / R;
    const rho = R + (y - bbox.y0);
    return [Math.sin(theta) * rho, -R + Math.cos(theta) * rho];
  };
}

/** Scale a bounds record, so a frame can follow the fit factor. */
function scaleBounds(b, k) {
  return { x0: b.x0 * k, y0: b.y0 * k, x1: b.x1 * k, y1: b.y1 * k, w: b.w * k, h: b.h * k };
}

/** Scale an arc frame, so geometry placed in post-fit units rides the same arc. */
function scaleArc(arc, k) {
  if (!arc) return null;
  return { bbox: scaleBounds(arc.bbox, k), deg: arc.deg, shift: [arc.shift[0] * k, arc.shift[1] * k] };
}

/** Map a polygon set onto the arc the text was bent along. */
function rideArc(polys, arc) {
  if (!arc) return polys;
  const bend = arcMap(arc.bbox, arc.deg);
  return mapRings(polys, ([x, y]) => {
    const [bx, by] = bend([x, y]);
    return [bx + arc.shift[0], by + arc.shift[1]];
  });
}

/* --------------------------------------------------------------- 3. icons */

/**
 * The icon IS an emoji — there is no second icon set to maintain.
 *
 * Icons used to be 16 hand-drawn SVG paths. Every one of them already existed
 * as a better-drawn emoji in the font we ship, so those paths were duplicated
 * artwork: two sets to keep visually consistent, and the hand-drawn ones could
 * not be swapped for anything outside their table. An icon is now any emoji.
 */
export const ICONS = {};

/* Every entry below is a legacy name -> glyph alias; the picker itself is
 * `ICON_GROUPS` in icons.js, baked from the font by _presets.mjs. These are kept
 * so a config saved by an old build ("star", "heart") still resolves to the
 * emoji it meant, and so `iconText()` can fall back to a bare emoji.
 * New tiles go in _presets.mjs, not here.
 *
 * The Python CLI has its own icon set (procedural shapely shapes, `textplate
 * icons`), and the two only overlapped by accident. A config written by
 * `python -m textplate make --icon paw` says `"icon": "paw"`, and the web app had
 * no alias for it, so `iconText()` returned the string "paw" and the font
 * happily shaped the three LETTERS p-a-w into an icon band. Nothing failed: it
 * built a keychain with the word "paw" squeezed beside the name. The six names
 * below close that hole with the closest glyph that clears the 0.45 mm probe at
 * the default size. They are not pixel-matches of the shapely shapes — a paw is
 * a paw — but a config is now portable without changing the artwork system.
 * `_test.mjs` asserts every Python name resolves to a glyph and prints. */
ICONS.glyphs = {
  /* U+2665 (BLACK HEART SUIT) rather than U+2764. Noto Emoji's monochrome face
   * has no COLR/CPAL/SVG table, so it expresses colour where it needs to with a
   * HATCH fill: U+2764 comes out of the font as a heart outline plus eight thin
   * vertical slivers, and so did the extruded keychain icon — the default model
   * looked striped. U+2665 is a single solid contour (1 ring, 24 points).
   * Checked across the whole emoji block with a hatch signature (>1 hole over
   * 45% of the exterior, plus >=3 slivers of aspect >=4:1): 86 of 3520 glyphs
   * hatch, and no preset besides `heart` is among them. */
  heart: "\u2665", star: "\u{1f31f}", sparkle: "\u2728", moon: "\u{1f319}",
  crown: "\u{1f451}", bolt: "\u26a1", rainbow: "\u{1f308}", clover: "\u{1f340}",
  bear: "\u{1f43b}", cat: "\u{1f431}", unicorn: "\u{1f984}", flower: "\u{1f33c}",
  cake: "\u{1f382}", gift: "\u{1f381}", party: "\u{1f389}", rocket: "\u{1f680}",
  /* Python-only names, so its saved configs load here. `lightning` is the one
   * the old web set already had as `bolt`; `crescent-star` is `moon` here, since
   * the bundled face has no moon-with-star at printable weight. */
  paw: "\u{1f43e}", circle: "\u26ab", note: "\u{1f3b5}", smile: "\u{1f600}",
  sun: "\u2600\ufe0f", lightning: "\u26a1", "crescent-star": "\u{1f319}",
};

/**
 * Shape one emoji (or a short sequence) into icon polygons.
 *
 * `size` is the longest axis in mm — the same contract the hand-drawn icons
 * had, so every icon placement path keeps working unchanged. Emoji advances are
 * wider than the em box, so the fit is measured on the real outline instead of
 * being derived from the advance.
 */
export function makeIcon(icon, size, emojiFont = null) {
  const font = emojiFont || ICONS._font;
  if (!font) throw new Error("icon needs the emoji font");
  const text = String(icon || "").trim();
  if (!text) throw new Error("empty icon");
  const shaped = shapeText(font, text, { sizeMm: Math.max(size, 0.1) });
  if (!shaped.polys.length) throw new Error(`icon "${text}" has no outline`);
  const bb = bounds(shaped.polys);
  const k = size / Math.max(bb.w, bb.h, 1e-9);
  let polys = scalePolys(shaped.polys, k);
  const bb2 = bounds(polys);
  polys = translate(polys, -(bb2.x0 + bb2.x1) / 2, -(bb2.y0 + bb2.y1) / 2);
  // Relative weld: the icon is scaled to `size`, so a proportional epsilon
  // separates outlines that touch at a single point without moving anything a
  // nozzle could resolve. 0.1% of the icon, floored so tiny icons stay sane.
  return weldContours(polys, Math.max(0.004, size * 0.001));
}

/** Resolve an icon setting ("heart", "none", or a literal emoji) to a string. */
export function iconText(icon) {
  if (!icon || icon === "none") return "";
  return ICONS.glyphs[icon] || icon;
}

/**
 * True when an icon setting resolves to something the font will draw as letters.
 *
 * The field takes any text, so this must stay a warning rather than an error:
 * typing letters is allowed, it just is not an icon. It is how a config from
 * another tool ("paw", before it had an alias) ended up printing its own name.
 */
export function iconIsWord(icon) {
  if (!icon || icon === "none" || ICONS.glyphs[icon]) return false;
  const t = String(icon).trim();
  return /[A-Za-z]/.test(t) && !hasEmoji(t);
}

/**
 * Shape and place one icon on each occupied side.
 *
 * Returns `{left, right, top, bottom}` of polygon sets (or null where the side
 * is empty). Shared by the build and by the max-width estimate so the reserved
 * band and the geometry that actually gets drawn are the same numbers: they
 * used to be computed separately, and the estimate was 1 mm short.
 *
 * `textBounds` is the FLAT text, already scaled by `f`, and the icon is sized
 * with the same factor, so the two stay in proportion as the type shrinks to
 * fit. `arc` is the bend the text took: the icon is placed beside the flat text
 * and then taken onto the same circle, which is what keeps it attached to the
 * word it belongs to instead of hanging off the bounding box of the arch.
 */
function placeIcons(c, textBounds, f, emojiFont, arc = null) {
  const slots = iconSlots(c);
  const out = { left: null, right: null, top: null, bottom: null };
  const t = textBounds;
  const tx = (t.x0 + t.x1) / 2, ty = (t.y0 + t.y1) / 2;
  for (const side of ICON_SIDES) {
    const glyph = iconText(slots[side]);
    if (!glyph) continue;
    const polys = makeIcon(glyph, c.iconSize * f, emojiFont);
    const i = bounds(polys);
    const ix = (i.x0 + i.x1) / 2, iy = (i.y0 + i.y1) / 2;
    let placed;
    if (side === "left") placed = translate(polys, t.x0 - c.iconGap - i.w - i.x0, ty - iy);
    else if (side === "right") placed = translate(polys, t.x1 + c.iconGap - i.x0, ty - iy);
    else if (side === "top") placed = translate(polys, tx - ix, t.y1 + c.iconGap - i.y0);
    else placed = translate(polys, tx - ix, t.y0 - c.iconGap - i.h - i.y0);
    out[side] = rideArc(placed, arc);
  }
  return out;
}

/** Union a list of polygon sets (skipping empties). */
function unionPolys(list) {
  const live = (list || []).filter((p) => p && p.length);
  if (!live.length) return null;
  if (live.length === 1) return live[0];
  let acc = live[0];
  for (let i = 1; i < live.length; i++) acc = boolOp(acc, live[i], "union");
  return acc.length ? acc : null;
}

/** The four sides an icon can sit on, in the order the UI shows them. */
export const ICON_SIDES = ["left", "right", "top", "bottom"];

/** Side names an older config can carry, mapped onto the four above. */
export const LEGACY_SIDES = { "inner-left": "left", "inner-right": "right" };

/**
 * Move a pre-four-slot `icon` / `iconSide` pair onto the `icons` map.
 *
 * Configs written before the slots existed carry one icon and the side it sat
 * on. Folding on read is what lets those files keep working now that the
 * single-icon fields are gone, and doing it at the boundary means no build or
 * draw path has to know the old shape. An explicit non-empty `icons` map wins;
 * only a missing or empty one falls back to the legacy pair, because the CLI
 * used to write `"icons": {}` next to a `--icon`.
 *
 * Returns a new object; the input is not mutated.
 */
export function foldLegacyIcon(saved) {
  if (!saved || typeof saved !== "object") return saved;
  const out = { ...saved };
  const name = typeof out.icon === "string" ? out.icon.trim() : "";
  const want = typeof out.iconSide === "string" ? out.iconSide.trim() : "";
  delete out.icon;
  delete out.iconSide;
  if (!name || name === "none") return out;
  const slots = cleanIcons(out.icons);
  if (ICON_SIDES.some((s) => slots[s])) return out;
  const side = LEGACY_SIDES[want] || want || "left";
  out.icons = ICON_SIDES.includes(side) ? { ...slots, [side]: name } : slots;
  return out;
}

/**
 * Read the icon slots from a config.
 *
 * Returns a fresh object keyed by side, always with all four keys, values
 * trimmed and "none" folded to "". Every caller wants all four sides present,
 * so this is a function rather than a field read — and there is exactly one of
 * it, so a value cannot be normalised two different ways.
 */
export function iconSlots(c) {
  return cleanIcons(c && c.icons);
}

/** True when at least one side holds something the font can draw. */
export function hasIcons(c) {
  const slots = iconSlots(c);
  return ICON_SIDES.some((s) => !!iconText(slots[s]));
}

/**
 * Normalise an icon map: valid sides only, trimmed, "none" folded to "".
 *
 * The model takes whatever it is given, so this is where a hand-written config
 * or a stale saved map gets its edges filed off.
 */
export function cleanIcons(icons) {
  const out = {};
  for (const side of ICON_SIDES) {
    const raw = (icons && icons[side]) || "";
    const v = String(raw).trim();
    out[side] = v === "none" ? "" : v;
  }
  return out;
}

/* ------------------------------------------------- config interchange
 *
 * The CLI (Python, snake_case) and this app (camelCase) implement the same
 * generator twice, and a config written by one was read by the other as "no
 * fields known", silently producing a different keychain. These two functions
 * are this side of the bridge; `textplate/config.py` is the other, and
 * `tests/test_config_map.py` fails when the two tables disagree.
 *
 * One field is not a case change. `ringSlot` is millimetres here and a
 * MULTIPLE of `ringHole` in the CLI, so the number is converted rather than
 * copied: copying turns a 6 mm slot into 28 mm one way and into a sliver the
 * other.
 */
const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
/** Keys only the CLI has. Dropped, with a reason. */
export const PY_ONLY = ["name", "outDir", "preview"];
/** Keys only this app has. Dropped, with a reason. */
export const WEB_ONLY = [
  "scaleHole", "scaleMode", "targetAxis", "targetH", "targetWidth", "targetZ",
];

/** A CLI config object as this app's cfg, plus a note per dropped key. */
/**
 * The retired `floating` mode, folded onto `raised` with a note.
 *
 * Same reason as `_migrate_mode` in `textplate/config.py`: a design saved in
 * that mode is a shape this program no longer makes, and there is no control
 * left to change it back. Mirrored here because a web-format config never goes
 * through the Python reader.
 */
export function migrateMode(cfg, notes = []) {
  if (!cfg || typeof cfg !== "object" || cfg.mode !== "floating") return cfg;
  notes.push("mode 'floating' was removed — using 'raised'");
  return { ...cfg, mode: "raised" };
}

/**
 * Fold the retired `sizeAuto` flag: "one size for every line".
 *
 * Both sliders are always read now, so a design saved with the flag on would
 * silently grow its second line to the stored `sizeLine2`. Copying the first
 * line's size across keeps the shape the author was looking at.
 *
 * Takes the RAW object, before unknown keys are filtered out — otherwise the
 * flag would already be gone and there would be nothing to migrate.
 */
export function migrateSizeAuto(raw, out, notes = []) {
  if (!raw || typeof raw !== "object") return out;
  // The key arrives in either spelling — a CLI file says `size_auto` — so look
  // it up rather than assuming camelCase.
  const key = "sizeAuto" in raw ? "sizeAuto" : ("size_auto" in raw ? "size_auto" : null);
  if (!key) return out;
  if (raw[key]) {
    out.sizeLine2 = out.sizeLine1;
    notes.push("size_auto was removed — both lines use sizeLine1");
  }
  return out;
}

export function fromPython(data, notes = []) {
  if (!data || typeof data !== "object") throw new Error("config must be a JSON object");
  const out = { ...DEFAULTS };
  const src = {};
  for (const [k, v] of Object.entries(data)) {
    const name = camel(k);
    if (name === "sizeAuto") continue; // retired; folded from `data` below
    if (!(name in DEFAULTS)) {
      if (!PY_ONLY.includes(name)) notes.push(`ignored unknown key ${k}`);
      continue;
    }
    src[name] = v;
  }
  const hole = Number(src.ringHole ?? out.ringHole) || 0;
  for (const [name, v] of Object.entries(src)) {
    if (name === "ringSlot") continue;  // unit differs, handled below
    if (name === "icons") { out.icons = cleanIcons(v); continue; }
    const want = typeof out[name];
    if (want === "number") { out[name] = Number(v) || 0; continue; }
    if (want === "boolean") { out[name] = !!v; continue; }
    out[name] = v;
  }
  if ("ringSlot" in src) {
    // mm here, left unrounded: it is a length, and rounding it to six decimals
    // shows up as a slot two nanometres off after a round trip.
    if (hole > 0) out.ringSlot = Number(src.ringSlot) * hole;
    else notes.push("ring_slot ignored: ring_hole is 0");
  }
  // Old CLI files carry one `icon` + `icon_side`; fold them like a saved config.
  const folded = foldLegacyIcon(src);
  if (folded && folded.icons) out.icons = cleanIcons(folded.icons);
  migrateSizeAuto(data, out, notes);
  return migrateMode(out, notes);
}

export function looksLikePython(data) {
  if (!data || typeof data !== "object") return false;
  for (const key of Object.keys(data)) {
    if (key.includes("_")) return true;
    if (key !== key.toLowerCase()) return false;
  }
  return false;
}

/** This app's cfg as the object the CLI reads, with no extra fields. */
export function toPython(cfg) {
  const out = {};
  for (const [k, v] of Object.entries({ ...DEFAULTS, ...cfg })) {
    if (WEB_ONLY.includes(k)) continue;
    out[snake(k)] = k === "icons" ? cleanIcons(v) : v;
  }
  // mm -> multiple of the hole.
  const hole = Number(cfg.ringHole ?? DEFAULTS.ringHole) || 0;
  // mm -> multiple of the hole, unrounded: the ratio is not a distance.
  out.ring_slot = hole > 0 ? Number(cfg.ringSlot ?? DEFAULTS.ringSlot) / hole : 1;
  return out;
}

/* ---------------------------------------------------------------- 4. build */

/** Shown in the preview (never exported) while the text field is empty. */
export const PLACEHOLDER_TEXT = "textplate";

export const DEFAULTS = {
  // Two lines AND an emoji, because that is the whole point of the text box:
  // the previous single-word default made neither discoverable.
  text: "Happy\nBirthday 🎂",
  font: "DynaPuff",
  sizeLine1: 8,
  sizeLine2: 6,
  letterSpacing: 0,
  lineGap: 1.0,
  uppercase: false,
  align: "center",
  curveDeg: 0,
  outline: 2.0,
  baseHeight: 3.0,
  baseColor: "#D6202A",
  mode: "raised",
  raiseHeight: 0.8,
  textColor: "#FFFFFF",
  // Fill the engraving with the text colour. On by default: an engraved keychain
  // with an empty groove is a single-colour part with a shadow, and the whole
  // point of engraving on a multi-material printer is the second colour sitting
  // flush in the groove.
  inlay: true,
  maxWidth: 0,
  // Target footprint width in mm, 0 = natural size. Unlike `maxWidth` (a hard
  // upper bound that can only shrink) this is BIDIRECTIONAL: it is what a
  // print-oriented "make it 48 mm wide" control needs, and it is enforced by
  // measurement in buildModel().
  targetWidth: 0,
  scale: 1.0,
  // What the size control scales. "object" grows every dimension of the piece —
  // type, outline, plate thickness, relief height, icon, lug wall — so the
  // result is the same shape made bigger. "text" grows only the type, which
  // changes the proportions (thicker outline, thicker plate for the same
  // letter size) and is a different design decision. Dragging a size handle
  // means "make this bigger", so "object" is the default.
  scaleMode: "object",
  // Whether the keyring hole scales with the piece.
  //
  // ON by default: "make this bigger" means the whole thing, hole included, or
  // the result is not the same design at a different size. It was off first, on
  // the theory that the hole is constrained by the split ring rather than by the
  // model — true, but the ring is a 25 mm standard loop and the hole only
  // approaches it at the extremes, so refusing to scale by default fought the
  // common case to protect an unusual one. The thin-lug warning below still
  // covers the case where scaling shrinks the wall too far.
  scaleHole: true,
  // Which dimension the "exact size" control solves for. All three are just
  // measures of the same piece, and all three are affine in the object scale, so
  // the same two-probe solve works for each — the only thing that changes is
  // which number is read back.
  targetAxis: "w",
  targetH: 0,
  targetZ: 0,
  // One glyph per side, each independently empty. The four sides used to be
  // four POSITIONS for a single glyph, which meant "a cat on the left and a
  // moon above" was not expressible. Now a side holds whatever is in it, and an
  // empty string means no icon there. `ICON_SIDES` is the display order, so the
  // picker, the model and the fit calculation iterate one list instead of each
  // having its own idea of what the sides are.
  icons: { left: "heart", right: "", top: "", bottom: "" },
  iconSize: 11,
  iconColor: "#FFFFFF",
  iconGap: 1.2,
  iconHeight: 0,
  ring: true,
  ringStyle: "tab",
  ringSide: "left",
  ringHole: 4.0,
  ringWall: 2.4,
  ringSlot: 7.0,
  magnet: false,
  magnetDiameter: 6,
  magnetDepth: 2,
  magnetCount: 1,
  magnetSpacing: 20,
};

/**
 * Every cfg field measured in millimetres.
 *
 * Uniform scaling is expressed as a scale of the INPUTS rather than a scale of
 * the output polygons. Both work, but scaling the inputs keeps every derived
 * quantity consistent for free — the lug's outer radius, the fit-to-width
 * reserve, the overlap between parts, the closing pass radius — none of which a
 * post-hoc polygon scale would recompute.
 *
 * `ringHole` and `ringSlot` are deliberately absent: they are what `scaleHole`
 * toggles, and `makeEar` derives the wall around them, so a fixed hole with a
 * scaled wall still produces a correctly proportioned lug.
 */
const LENGTH_KEYS = [
  "sizeLine1", "sizeLine2", "letterSpacing", "lineGap", "outline",
  "baseHeight", "raiseHeight", "iconSize", "iconGap", "iconHeight",
  "ringWall", "magnetDiameter", "magnetDepth", "magnetSpacing",
];

function scaleCfgLengths(c, k) {
  const out = { ...c };
  for (const key of LENGTH_KEYS) out[key] = c[key] * k;
  if (c.scaleHole) {
    out.ringHole = c.ringHole * k;
    out.ringSlot = c.ringSlot * k;
  }
  return out;
}

/** Build all parts of the keychain. `font` is a parsed opentype.js Font. */
/**
 * Build once. `opts._fitBias` is a private correction factor used by
 * buildModel() below to land exactly on `maxWidth`: estimating the final plate
 * width from the text bbox is always a little off (the closing pass rounds the
 * outline outwards, and the ear/icon contribute asymmetrically), so the width
 * limit is enforced by measuring instead of predicting.
 */
function buildOnce(cfg, font, opts = {}) {
  // `fast` skips the export-only hygiene passes (they cost several Clipper
  // offset rounds per part) so the live preview can keep up with a slider drag.
  const fast = !!opts.fast;
  const fitBias = opts._fitBias || 1;
  const warn = [];
  // Notes describe what the build DID (a pocket was cut, the text was scaled to
  // fit). They are not problems, and mixing them into the same list as
  // "this will not print" made every magnet keychain look broken.
  const notes = [];
  let c = { ...DEFAULTS, ...cfg };
  // Whole-object scale, applied by multiplying the millimetre inputs.
  // `_objBias` is the solver's probe channel, exactly parallel to `_fitBias`
  // for the type-only path.
  const objK = c.scaleMode === "object"
    ? Math.max(0.02, (c.scale || 1) * (opts._objBias || 1))
    : 1;
  if (objK !== 1) c = scaleCfgLengths(c, objK);
  const text = (c.text ?? "").replace(/\s+$/, "");
  if (!text.trim()) throw new Error("text is empty");
  // A word in an icon slot is not an icon: it would be shaped as its own
  // letters and printed beside the name. Warn rather than refuse, because the
  // field legitimately takes any text and a user may be mid-edit.
  if (!fast) {
    for (const side of ICON_SIDES) {
      const v = iconSlots(c)[side];
      if (iconIsWord(v)) {
        warn.push(`icon ${JSON.stringify(v)} on the ${side} is not a known icon or emoji — the letters will be printed`);
      }
    }
  }

  const sizes = [c.sizeLine1, c.sizeLine2];
  // The union inside shapeText is the first big cost; let it run on simplified
  // rings. Export keeps the raw outlines for the raised text and only the plate
  // (an envelope of the text, grown 4.6 mm) is derived from the simpler shape.
  const emSizeNow = Array.isArray(sizes) ? Math.max(...sizes) : sizes;
  const shaped = shapeText(font, text, {
    sizeMm: sizes,
    letterSpacing: c.letterSpacing,
    lineGap: c.lineGap,
    align: c.align,
    uppercase: c.uppercase,
    curveDeg: c.curveDeg,
    emojiFont: opts.emojiFont || null,
    simplifyTol: Math.max(0.012, emSizeNow * 0.0016),
  });
  let textPolys = shaped.polys;
  if (!textPolys.length) throw new Error("text produced no geometry (empty glyphs?)");

  // Drop redundant flattened-curve vertices before any boolean work: the
  // offset step is superlinear in vertex count. The tolerance is relative to
  // the text size, because the error a given tolerance produces is a fraction
  // of the glyph, not a fixed amount: 0.008 mm on 6 mm text costs 0.40% of the
  // area, the same 0.008 mm on 26 mm text costs 0.08%. Scaling keeps the
  // quality constant while letting big text simplify much harder — a 26 mm
  // emoji line drops from 199 ms to 87 ms of offset time for a 0.3% area
  // change, which is 1/100th of a nozzle width and invisible in print.
  const emSize = Array.isArray(sizes) ? Math.max(...sizes) : sizes;
  const tol = fast
    ? Math.max(0.02, emSize * 0.004)
    : Math.min(0.035, Math.max(0.006, emSize * 0.0012));
  // The weld (a +eps/-eps round trip per group) exists so that rings touching
  // at a single point do not break edge pairing in the exported mesh. The live
  // preview draws a raster, not a mesh, and the plate pass below re-unions
  // everything anyway, so `fast` skips it: 12 emoji drop from 301 ms to 190 ms
  // of build time with no visible difference (the export path still welds).
  textPolys = fast
    ? simplifyPolys(textPolys, tol)
    : weldContours(simplifyPolys(textPolys, tol));

  // ---- fit to max width (leave room for margins and the keyring tab)
  const mode = c.mode;
  if (!["raised", "engraved"].includes(mode)) throw new Error(`bad mode ${mode}`);
  // The plate margin is always there now: every mode makes a plate.
  let reserve = 2 * c.outline;
  if (c.ring && (c.ringSide === "left" || c.ringSide === "right")) {
    // The ear overlaps the plate by 1.2 mm (see _make_ear), so it adds less
    // than its full diameter — but the closing pass rounds the outline
    // outwards, which eats that saving back and then some. Measured: the
    // estimate was 1.0 mm short and a max_width=60 design exported 61.0 mm.
    // A max width has to be an upper bound, so leave the margin in.
    reserve += 2 * (c.ringHole / 2 + c.ringWall);
  }
  // 0. The icon is part of the footprint when it sits beside the text, and it
  // scales with the same factor, so it belongs in the fit equation — leaving it
  // out let a max_width=60 design come out 61 mm wide. Each occupied side adds
  // its own band, because two side icons are two bands. Top and bottom deepen
  // the plate, which this width equation does not care about.
  let iconBand = 0;
  for (const side of ICON_SIDES) {
    const v = iconSlots(c)[side];
    if (!iconText(v)) continue;
    if (side === "left" || side === "right") iconBand += c.iconSize + c.iconGap;
  }
  let fit = 1;
  if (c.maxWidth > 0) {
    const tw = bounds(textPolys).w;
    const scaled = tw + iconBand;
    if (scaled + reserve > c.maxWidth) {
      fit = Math.max(0.05, (c.maxWidth - reserve) / scaled);
    }
  }
  if (fit < 1) warn.push(`text scaled by ${fit.toFixed(3)} to fit max_width=${c.maxWidth} mm`);
  // In object mode `c.scale` was already spent on the length inputs above;
  // applying it again here would scale the type by its square.
  const f = fit * (c.scaleMode === "object" ? 1 : c.scale) * fitBias;
  if (Math.abs(f - 1) > 1e-9) textPolys = scalePolys(textPolys, f);

  // ---- icons
  // Every occupied side is shaped and placed by the same routine the fit
  // estimate above uses, so the reserve and the geometry cannot disagree. The
  // flat bounds and the arc come from the shaped text: an icon has to be placed
  // beside the words as drawn, not beside the bounding box of the arch.
  const iconMap = placeIcons(
    c, scaleBounds(shaped.flat, f), f, opts.emojiFont || null, scaleArc(shaped.arc, f),
  );
  const iconPolys = unionPolys(Object.values(iconMap).filter(Boolean));

  let relief = iconPolys ? boolOp(textPolys, iconPolys, "union") : textPolys;

  // ---- keyring ear
  let ear = null, hole = null;
  if (c.ring) {
    const rOut = c.ringHole / 2 + c.ringWall;
    const off = c.outline + rOut - 1.2;
    const b = bounds(relief);
    const tb = bounds(textPolys);
    let cx, cy;
    // The lug sits against the TEXT, not against the whole relief. `relief`
    // includes the icons, so centring on it let an icon on one side drag the lug
    // off centre in the other direction: a heart on the left moved a top lug
    // 6.9 mm left of the words, and a sparkle on top lifted a side lug 6 mm.
    // Only the outward offset comes from `b`, which is what makes the lug clear
    // an icon band on its own side.
    if (c.ringSide === "left") { cx = b.x0 - off; cy = (tb.y0 + tb.y1) / 2; }
    else if (c.ringSide === "right") { cx = b.x1 + off; cy = (tb.y0 + tb.y1) / 2; }
    else if (c.ringSide === "top") { cx = (tb.x0 + tb.x1) / 2; cy = b.y1 + off; }
    else throw new Error(`bad ringSide ${c.ringSide}`);
    [ear, hole] = makeEar(c, cx, cy, rOut, c.ringSide);
    // Two shapes fighting for one edge is a design mistake, not a geometry
    // error: the plate still builds, it just looks crowded. Only the top and
    // bottom count, because side lugs sit BESIDE the icon band (their centre is
    // pushed outside it) while a top lug has nowhere to go but above the icon,
    // so the two stack up the middle of the piece.
    if (c.ringSide === "top" || c.ringSide === "bottom") {
      const beside = iconText(iconSlots(c)[c.ringSide]);
      if (beside) warn.push(`the keyring and the ${beside} icon share the ${c.ringSide} edge — move one of them`);
    }
  }

  // ---- plate
  // Closing (grow by `smooth`, shrink back) fills the narrow notches that an
  // outline offset leaves between separate text lines, giving one smooth blob.
  const smooth = Math.min(1.6, Math.max(0.8, c.outline * 0.9));
  const total = c.outline + smooth;
  // Grown in two stages on purpose. ClipperOffset's cost is dominated by how
  // many ring pairs the union has to resolve: with ~100 rings (one text line of
  // emoji easily reaches that) a single +4.6 mm offset takes ~815 ms, while a
  // small +0.8 mm pass first merges all the strokes that are already touching
  // and the remaining +3.8 mm then costs a fraction of that — measured 815 ms
  // -> 375 ms for 12 emoji, with IoU 0.9995 against the single-shot result.
  // Staging is only worth it for a big grow; below ~1.6 mm the bookkeeping of a
  // second pass outweighs the saving.
  // The plate is only an ENVELOPE of the relief: it is grown by `total` mm, so
  // any error the relief simplification makes is buried inside that margin. In
  // `fast` mode the plate is therefore derived from a coarser relief than the
  // raised text (which keeps the exact outline) — measured IoU of the plate
  // against the unsimplified one stays above 0.99 while the point count, and
  // with it every Clipper pass, drops by ~40%.
  const plateRelief = fast ? simplifyPolys(relief, tol * 3) : relief;
  const reliefForPlate = plateRelief.length ? plateRelief : relief;

  const first = total > 1.6 ? Math.min(total, 0.8) : total;
  let base;
  if (first < total) {
    // Per-group for the first, small pass: ClipperOffset's inner loop compares
    // every input ring against all the others, so one call with 100 rings costs
    // 194 ms while 46 calls of 1-3 rings each cost 23 ms and produce the same
    // shape (verified: identical 11 groups / 29 rings after the merge).
    const grownFirst = [];
    for (const g of reliefForPlate) grownFirst.push(...offset([g], first));
    // Merging the parts with a plain boolean union before the big grow is worth
    // an extra pass: it collapses 46 groups / 63 rings down to 11 / 29 without
    // the offset machinery, and the following +2.8 mm then costs 38 ms instead
    // of 121 ms (measured). Overall the plate drops from 889 ms to 160 ms.
    const merged = boolOp(grownFirst, [], "union");
    base = offset(offset(merged.length ? merged : grownFirst, total - first), -smooth);
  } else {
    base = offset(offset(reliefForPlate, total), -smooth);
  }
  if (!base.length) throw new Error("base plate came out empty (outline too small?)");
  // The lug is unioned after the closing pass above, so the corner where its
  // skirt leaves the plate stays a concave step. Filleting it by growing and
  // shrinking the base by the same radius was tried and reverted: a shrink that
  // deep drops any feature narrower than twice the radius, and 19 of 25 shapes
  // in `_test.mjs` came out with unpaired edges.
  if (ear) base = boolOp(base, ear, "union");
  if (hole) {
    const before = base.length;
    base = boolOp(base, [hole], "diff");
    if (c.ringStyle === "hole" && base.length > before) {
      warn.push("ring hole split the plate — increase ring_wall / outline");
    }
  }

  // ---- parts
  const parts = [];
  const h = c.baseHeight;
  if (mode === "engraved" && c.raiseHeight >= h - 0.4) {
    c.raiseHeight = Math.max(0.2, h - 0.4);
    warn.push(`engrave depth clamped to ${c.raiseHeight.toFixed(2)} mm (keep a 0.4 mm floor)`);
  }

  if (mode === "engraved") {
    const depth = c.raiseHeight;
    const floorZ = h - depth;
    parts.push({ name: "base", polys: base, z0: 0, z1: floorZ + OV, color: c.baseColor });
    const top = boolOp(base, relief, "diff");
    if (!top.length) {
      warn.push("engraved text covers the whole plate — using raised mode");
      parts.length = 0;
      parts.push({ name: "base", polys: base, z0: 0, z1: h, color: c.baseColor });
    } else {
      parts.push({ name: "plate_top", polys: top, z0: floorZ - OV, z1: h, color: c.baseColor });
      if (c.inlay) {
        if (iconPolys) {
          parts.push({ name: "text_inlay", polys: textPolys, z0: floorZ - OV, z1: floorZ + 0.2, color: c.textColor });
          parts.push({ name: "icon_inlay", polys: iconPolys, z0: floorZ - OV, z1: floorZ + 0.2, color: c.iconColor });
        } else {
          parts.push({ name: "inlay", polys: relief, z0: floorZ - OV, z1: floorZ + 0.2, color: c.textColor });
        }
      }
    }
  } else {
    parts.push({ name: "base", polys: base, z0: 0, z1: h, color: c.baseColor });
    parts.push({ name: "text", polys: textPolys, z0: h - OV, z1: h + c.raiseHeight, color: c.textColor });
    if (iconPolys) {
      const ih = c.iconHeight > 0 ? c.iconHeight : c.raiseHeight;
      parts.push({ name: "icon", polys: iconPolys, z0: h - OV, z1: h + ih, color: c.iconColor });
    }
  }

  // ---- magnet pockets
  if (c.magnet) {
    const r = c.magnetDiameter / 2;
    const b = bounds(base);
    const cy = (b.y0 + b.y1) / 2;
    const n = Math.max(1, Math.round(c.magnetCount));
    const wanted = [];
    for (let i = 0; i < n; i++) {
      wanted.push(circleRing((b.x0 + b.x1) / 2 + (i - (n - 1) / 2) * c.magnetSpacing, cy, r, 96));
    }
    // A pocket has to be surrounded by material, or it is not a pocket: the
    // drilled wall would meet nothing and the plate would come out with a bite
    // out of its edge instead of a recess. Refuse the ones that do not fit
    // rather than cutting a notch nobody asked for. Same rule and same wording
    // as `build()` in textplate/model.py, because a saved config means one
    // thing and both ends have to honour it.
    const holes = wanted.filter((h) => boolOp([[h]], base, "diff").length === 0);
    // One line for the count, not one per pocket: the row is symmetric, so
    // naming the index of each refusal says nothing the number does not.
    const refused = wanted.length - holes.length;
    if (refused && holes.length) {
      warn.push(
        `${refused} of ${n} magnet pockets do not fit inside the plate — skipped ` +
        `(lower magnet_spacing or raise max_width)`,
      );
    }
    if (!holes.length) {
      warn.push(`no magnet pocket fits: Ø${c.magnetDiameter} mm does not fit this plate ` +
        `(lower magnet_spacing or raise max_width)`);
    }
    const depth = Math.min(c.magnetDepth, h - 0.4);
    if (depth < c.magnetDepth) warn.push(`magnet_depth clamped to ${depth.toFixed(2)} mm (plate too thin)`);
    // Drill the pockets by splitting the plate at the pocket floor: the lower
    // slab gets real holes (watertight, no blind-pocket special cases) and the
    // upper slab bridges over them.
    const plateParts = holes.length ? parts.filter((p) => SHELLS.has(p.name)) : [];
    const rebuilt = [];
    for (const p of plateParts) {
      const zTop = Math.min(p.z1, depth);
      if (zTop > p.z0 + 0.05) {
        const lower = { ...p, name: p.name, polys: clean(boolOp(p.polys, [holes], "diff")), z0: p.z0, z1: zTop };
        rebuilt.push(lower);
      }
      if (p.z1 > zTop + 0.05) {
        // the bridging slab starts at the pocket floor (minus overlap), so it
        // never fills the pocket back in
        rebuilt.push({ ...p, z0: Math.max(p.z0, zTop) - OV, z1: p.z1 });
      } else {
        rebuilt[rebuilt.length - 1].z1 = p.z1;
      }
    }
    if (plateParts.length) parts.splice(0, parts.length, ...rebuilt, ...parts.filter((p) => !SHELLS.has(p.name)));
    if (holes.length) notes.push(`${holes.length}× magnet pocket Ø${c.magnetDiameter} × ${depth.toFixed(2)} mm (underside)`);
  }

  // Final hygiene pass: every part must extrude to a watertight shell, with no
  // pinholes left over from offsetting thin glyph joins. Skipped while dragging.
  if (!fast) {
    // `clean` with a 0.02 mm round trip is what BREAKS coincident outlines
    // (measured: 0 -> 151 unpaired edges), so the weld at 0.003 mm has to be
    // the last geometric operation, not the first.
    for (const p of parts) p.polys = dropPinholes(weldContours(p.polys), 0.06);
  }

  const solid = bounds(parts.flatMap((p) => p.polys));
  const maxZ = Math.max(...parts.map((p) => p.z1));
  // The hole does not scale, so the wall around it thins as the piece shrinks.
  // It is the lug's OUTER radius that is derived from hole + wall, so a fixed
  // hole in a scaled-down design eats the plate. Say so rather than shipping a
  // lug a split ring tears through.
  // Scaling the hole protects the WALL but can still push the hole below what a
  // split ring needs; pinning it protects the HOLE but thins the wall. Warn on
  // whichever is actually marginal rather than only on the pinned case.
  if (!fast && c.ring) {
    // `c` is ALREADY scaled by objK at this point (scaleCfgLengths ran above),
    // so multiplying again applied the scale twice: at a 40 mm target a 4 mm
    // hole was reported as 1.9 mm instead of 2.7 mm.
    if (c.scaleHole && objK < 0.95 && c.ringHole < 3.2) {
      warn.push(`keyring hole is ${c.ringHole.toFixed(1)} mm at this size — most split rings need 3.2 mm or more`);
    } else if (!c.scaleHole && objK < 0.95 && c.ringWall < 1.6) {
      warn.push(`keyring wall is ${c.ringWall.toFixed(2)} mm at this size — enable "scale the hole" or make the piece bigger`);
    }
  }

  // The keyring hole, in world space, when there is one. Two uses: the overlay
  // draws its diameter as a reference, and the split ring a user actually owns
  // is the one measurement in this whole design that is fixed by something
  // outside the print.
  let holeInfo = null;
  if (hole && c.ring) {
    const hb = bounds([hole]);
    holeInfo = {
      cx: round((hb.x0 + hb.x1) / 2),
      cy: round((hb.y0 + hb.y1) / 2),
      dia: round(Math.min(hb.w, hb.h)),
    };
  }

  const info = {
    text, mode, plateW: round(solid.w), plateH: round(solid.h), maxZ: round(maxZ),
    hole: holeInfo,
    // The object scale actually applied, and the resulting type size. The
    // panel has to display these rather than the unscaled inputs: at 40 mm the
    // size slider still read "8.00 mm" while the type was 5.5 mm.
    objScale: round(objK),
    effSize1: round(c.sizeLine1),
    effSize2: round(c.sizeLine2),
    parts: parts.map((p) => ({ name: p.name, color: p.color, z0: round(p.z0), z1: round(p.z1) })),
  };
  // thin-feature warning via erosion probe (several offset rounds — not for fast mode)
  if (!fast) {
    const thin = minFeature(textPolys);
    if (thin > 0 && thin < THIN_STROKE_MM) warn.push(`thinnest text feature ≈ ${thin.toFixed(2)} mm — risky with a 0.4 mm nozzle`);
    // Emoji are line-art, so icons hit this limit sooner than text does: at
    // 11 mm, ❤️ has a 0.62 mm stroke but ⭐ only 0.44 mm.
    if (iconPolys) {
      const thinIcon = minFeature(iconPolys);
      if (thinIcon > 0 && thinIcon < THIN_STROKE_MM) {
        warn.push(`thinnest icon stroke ≈ ${thinIcon.toFixed(2)} mm — enlarge the icon or pick a chunkier one`);
      }
    }
  }
  return { cfg: c, parts, info, warnings: warn, notes, fitted: f };
}

/**
 * Build, then enforce `maxWidth` by measurement.
 *
 * A single pass would be enough when the estimate were exact, but it is not:
 * the plate is the text grown by `outline`, closing-smoothed, unioned with the
 * ear — so its width is not a linear function of the text bbox. Measuring the
 * result and rescaling is both simpler and strictly correct, and costs one
 * extra build only in the case where the user asked for a hard limit.
 */
export function buildModel(cfg, font, opts = {}) {
  let out = buildOnce(cfg, font, opts);
  // Exact target width, in both directions.
  //
  // The plate is the text grown by `outline`, closing-smoothed and unioned with
  // the lug, so plateW is AFFINE in the text scale but not proportional to it:
  // w(s) = k*s + c. One ratio step therefore overshoots, and a couple of
  // Newton-ish passes converge without needing to know k and c. Overshoot is
  // corrected by ratio rather than by halving, because the fixed part (outline,
  // lug) is what makes the first step land short.
  const axis = out.cfg.targetAxis === "h" ? "h" : out.cfg.targetAxis === "z" ? "z" : "w";
  const target = axis === "w" ? (out.cfg.targetWidth || 0)
    : axis === "h" ? (out.cfg.targetH || 0)
    : (out.cfg.targetZ || 0);
  // Which number the solve is aiming at. Thickness and depth are affine in the
  // object scale for the same reason width is, so nothing else changes.
  const measure = axis === "h" ? (o) => o.info.plateH
    : axis === "z" ? (o) => o.info.maxZ
    : (o) => o.info.plateW;
  if (target > 0 && Math.abs(measure(out) - target) > 0.01) {
    // SOLVE, do not iterate.
    //
    // w(b) is affine in the bias: w = k·b + c, where c is everything that does
    // not scale with the type (the outline margin and the lug). Plain ratio
    // steps converge only geometrically — measured, a 30 mm target took 8
    // passes and was still 0.03 mm out, because each step fixes the
    // proportional part and leaves the constant part short. Two probes give k
    // and c exactly, so one more build lands on the target.
    // Probe along whichever channel the current mode scales through. In object
    // mode every millimetre input moves together, so plateW is much closer to
    // PROPORTIONAL than in type mode (where the outline margin is constant) —
    // but "closer" is not "equal": the closing pass and the lug reserve still
    // move a little, so the same affine solve is used for both, just with one
    // corrective pass fewer in object mode.
    const objectMode = out.cfg.scaleMode === "object";
    const chan = objectMode ? "_objBias" : "_fitBias";
    let bias = (objectMode ? opts._objBias : opts._fitBias) || 1;
    const b0 = bias;   // capture BEFORE build() moves it: reading it after made
                       // the denominator zero and the solve produce NaN
    const build = (b) => { bias = b; return buildOnce(cfg, font, { ...opts, [chan]: b }); };
    const w0 = measure(out);
    const b1 = b0 * 1.5;
    const w1 = measure(build(b1));
    const k = (w1 - w0) / (b1 - b0);
    if (k > 1e-9) {
      const c0 = w0 - k * b0;
      out = build(Math.max(0.01, (target - c0) / k));
    }
    // One corrective pass: `k` is measured at one point of a function that is
    // affine only to first order (the closing pass and the lug reserve move a
    // little with scale), so this catches the residual without a loop.
    // The corrective pass must multiply the bias that was actually APPLIED.
    // Reading it back out of `opts` reset the scale to 1 whenever the solve had
    // landed close, so a 120 mm request silently produced the 58 mm default.
    if (Math.abs(measure(out) - target) > 0.01) {
      out = build(Math.max(0.01, bias * (target / measure(out))));
    }
    if (Math.abs(measure(out) - target) > 0.05) {
      const name = axis === "h" ? "depth" : axis === "z" ? "thickness" : "width";
      out.warnings.push(`could not reach ${target} mm ${name} (got ${measure(out).toFixed(1)} mm)`);
    }
  }
  const max = (out.cfg.maxWidth || 0);
  if (max > 0) {
    for (let i = 0; i < 2; i++) {
      const w = out.info.plateW;
      if (w <= max + 0.02) break;
      const bias = (opts._fitBias || 1) * (max / w) * 0.997;
      opts = { ...opts, _fitBias: bias };
      out = buildOnce(cfg, font, opts);
    }
    // `fitted` is the factor actually applied to the text, for the warning text
    const w = out.info.plateW;
    if (w > max + 0.02) out.warnings.push(`could not fit within max_width=${max} mm (got ${w.toFixed(1)} mm)`);
  }
  return out;
}

const round = (v) => Math.round(v * 100) / 100;

/**
 * The keyring ear, drawn for a lug centred at (cx, cy).
 *
 * `dir` points from the lug TOWARD the plate. Every connector below used to be
 * written as "+X from the lug", which is right only for a lug on the left: on
 * the right the paddle pointed away from the plate and read as a prong, and on
 * top it hung in the air above the plate with no connection at all. Passing the
 * direction in is what makes the three sides the same part rotated.
 */
function makeEar(c, cx, cy, rOut, dir) {
  const rIn = c.ringHole / 2;
  let ear, hole;
  if (c.ringStyle === "slot") {
    const halfW = Math.max(c.ringSlot, c.ringHole) / 2;
    const halfH = Math.min(c.ringHole / 2 + c.ringWall, 3.0);
    const x0 = cx - halfW - c.ringWall, x1 = cx + halfW + c.ringWall;
    const rr = Math.min(halfH + c.ringWall, (x1 - x0) / 2);
    ear = [[roundRectPath(x0, cy - halfH - c.ringWall, x1, cy + halfH + c.ringWall, rr, 10)]];
    hole = [roundRectPath(cx - halfW, cy - halfH, cx + halfW, cy + halfH, Math.min(halfH, 1.5), 8)];
    // connect to the plate with a stub
    ear = boolOp(ear, [[[[cx, cy - 1.2], [cx + halfW + c.ringWall + 2, cy - 1.2],
                        [cx + halfW + c.ringWall + 2, cy + 1.2], [cx, cy + 1.2]]]], "union");
  } else if (c.ringStyle === "hole") {
    ear = [[circleRing(cx, cy, rOut, 96)]];
    hole = [circleRing(cx, cy, rIn, 96)];
    ear = boolOp(ear, [[[[cx, cy - 1.4], [cx + rOut + 2, cy - 1.4],
                        [cx + rOut + 2, cy + 1.4], [cx, cy + 1.4]]]], "union");
  } else {
    ear = [[circleRing(cx, cy, rOut, 96)]];
    hole = [circleRing(cx, cy, rIn, 96)];
    // paddle connecting the lug to the plate
    const padW = rOut * 2.2;
    ear = boolOp(ear, [[[[cx, cy - rOut], [cx + padW, cy - rOut * 0.72],
                        [cx + padW, cy + rOut * 0.72], [cx, cy + rOut]]]], "union");
  }
  // Rotate the whole lug so its connector faces the plate. Done as a rotation
  // (rather than three hand-written variants) so the shapes cannot drift apart,
  // and the paddle's rounded corners stay exactly where they were.
  //
  // The connectors above are built along +X with their width in Y, so rotating
  // by 180 deg for a right-hand lug is exact; for a top lug the plate is BELOW
  // the lug (-Y), which is +X rotated by -90 deg.
  if (dir === "left") return [ear, hole];                 // connector already +X
  const deg = dir === "right" ? 180 : dir === "top" ? -90 : 0;
  if (!deg) throw new Error(`bad ear direction ${dir}`);
  const rad = (deg * Math.PI) / 180, co = Math.cos(rad), si = Math.sin(rad);
  // `ear` is a polygon list (groups of rings) but `hole` is a bare group — the
  // two shapes are built at different depths above, so normalise rather than
  // assuming one.
  const rotPolys = (polys) => mapRings(polys, ([x, y]) => {
    const dx = x - cx, dy = y - cy;
    return [cx + dx * co - dy * si, cy + dx * si + dy * co];
  });
  return [rotPolys(ear), rotPolys([hole])[0]];
}

/**
 * Thinnest stroke in the shape, in mm: the largest buffer distance the shape
 * survives, times two. (Erosion by `d` kills anything thinner than `2d`.)
 */
function minFeature(polys) {
  // Fast path: survives the threshold erosion -> nothing to warn about.
  //
  // Returning the threshold itself (0.45) rather than the true thinness (1.18
  // mm for AlfaSlabOne at 4 mm) is deliberate and visible only here: callers
  // use the number for one `<` comparison against THIN_STROKE_MM and nothing
  // displays it, so the answer is the same and the six erosion rounds stay off
  // the drag path. `min_feature` in textplate/model.py searches for the real
  // value instead, because that number goes into the CLI's warning text. Do not
  // "fix" this into a match without moving that cost somewhere it can be
  // afforded.
  if (offset(polys, -THIN_STROKE_MM / 2).length) return THIN_STROKE_MM;
  let lo = 0.0, hi = THIN_STROKE_MM / 2;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    if (offset(polys, -mid).length) lo = mid; else hi = mid;
  }
  return 2 * lo;
}

/* -------------------------------------------------------------- 5. meshing */

/** Group clipper output (outer + hole rings) back into (outer, holes) pairs. */
const nesting = (v) => {
  let d = 0, x = v;
  while (Array.isArray(x)) { d++; x = x[0]; }
  return d;
};

const signedArea = (r) => {
  // Shoelace over the implicit closing edge (rings are not required to repeat
  // their first point).
  const n = r.length;
  if (n < 3) return 0;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

export function groupRings(polys) {
  // Return [[outer, hole...], ...] with every outer ring CCW and every hole CW,
  // so wall winding and cap winding can rely on orientation alone.
  const trim = (r) => {
    // Clipper paths are implicitly closed and glyph contours can self-touch.
    // Drop repeated points (first == last, and consecutive duplicates) so walls
    // and caps use the exact same vertex list and no zero-length edges survive.
    //
    // EPS is 2e-3 mm on purpose: buffering by a fraction of that (the weld pass)
    // leaves neighbours this close together, and earcut silently skips such
    // points, which is how a cap ends up missing an edge the wall still has.
    const EPS = 2e-3;
    const same = (a, b) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
    const out = [];
    for (const p of r) if (!out.length || !same(out[out.length - 1], p)) out.push(p);
    while (out.length > 1 && same(out[0], out[out.length - 1])) out.pop();
    return out;
  };
  // A glyph contour can pass through the same point twice (a "pinch"), which
  // makes two loops share a vertex and breaks edge pairing in the mesh. Split
  // such rings into independent loops.
  const splitRing = (r) => {
    const seen = new Map();
    const loops = [];
    let cur = [];
    for (const p of r) {
      const k = p[0].toFixed(4) + ',' + p[1].toFixed(4);
      if (seen.has(k)) {
        const start = seen.get(k);
        const loop = cur.slice(start);
        if (loop.length >= 3) loops.push(loop);
        cur = cur.slice(0, start);
        for (const q of loop) seen.delete(q[0].toFixed(4) + ',' + q[1].toFixed(4));
      }
      seen.set(k, cur.length);
      cur.push(p);
    }
    if (cur.length >= 3) loops.push(cur);
    return loops.length ? loops : [r];
  };
  // earcut skips degenerate (collinear) ears, and a skipped vertex leaves its
  // two ring edges without a cap partner -> the mesh is no longer watertight.
  // Removing collinear points from the ring itself is geometrically identical
  // and keeps walls and caps on exactly the same vertex list.
  const dropCollinear = (r) => {
    if (r.length < 4) return r;
    const out = [];
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[(i - 1 + n) % n], b = r[i], c = r[(i + 1) % n];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      // 2e-6 mm of perpendicular deviation: far below print resolution
      if (len > 1e-9 && Math.abs(cross) / len < 2e-6) continue;
      out.push(b);
    }
    return out.length >= 3 ? out : r;
  };
  const orientOne = (r0, ccw) => {
    const r = dropCollinear(trim(r0));
    const isCcw = signedArea(r) > 0;
    if (isCcw === ccw) return r;
    return r.slice().reverse();
  };
  const depth = nesting(polys);
  const groups = depth >= 4
    ? polys.map((g) => {
        const ext = g.findIndex((r) => signedArea(r) > 0);
        const oi = ext < 0 ? 0 : ext;
        return [g[oi], ...g.filter((_, i) => i !== oi)];
      })
    : (() => {
        const outers = polys.filter((r) => signedArea(r) > 0);
        const holes = polys.filter((r) => signedArea(r) <= 0);
        if (!holes.length) return outers.map((r) => [r]);
        return outers.map((o) => [o, ...holes.filter((h) => pointInRing(h[0], o))]);
      })();

  const MIN_AREA = 0.06;  // mm² — drop sliver holes that only produce pinholes
  const out = [];
  for (const g of groups) {
    const outerLoops = splitRing(trim(g[0])).map((r) => orientOne(r, true));
    const holeLoops = g.slice(1)
      .flatMap((h) => splitRing(trim(h)))
      .map((r) => orientOne(r, false))
      .filter((r) => Math.abs(signedArea(r)) >= MIN_AREA);
    outerLoops.forEach((o, i) => {
      out.push(i === 0 ? [o, ...holeLoops] : [o]);
    });
  }
  return out;
}

/** Remove sub-0.06 mm² holes (pinholes from offsetting glyph joins). */
export function dropPinholes(polys, minArea = 0.06) {
  const depth = nesting(polys);
  if (depth < 4) return polys;
  return polys.map((g) => {
    const kept = g.filter((r, i) => i === 0 || Math.abs(signedArea(r)) >= minArea);
    return kept.length ? kept : g.slice(0, 1);
  });
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Earcut with holes for each polygon group. */
export function triangulateGrouped(polys) {
  const groups = groupRings(polys);
  const out = [];
  for (const group of groups) {
    const [outer, ...holes] = group;
    const flat = [];
    for (const [x, y] of outer) flat.push(x, y);
    const holeIdx = [];
    for (const h of holes) {
      holeIdx.push(flat.length / 2);
      for (const [x, y] of h) flat.push(x, y);
    }
    const tris = earcutFn()(flat, holeIdx, 2);
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i] * 2, b = tris[i + 1] * 2, c = tris[i + 2] * 2;
      out.push([
        [flat[a], flat[a + 1]],
        [flat[b], flat[b + 1]],
        [flat[c], flat[c + 1]],
      ]);
    }
  }
  return out;
}

/** Extrude one part to a mesh {verts: Float32Array-ish arrays, tris}. */
export function extrudePart(part) {
  const verts = [];
  const tris = [];
  const groups = groupRings(part.polys);
  const z0 = part.z0, z1 = part.z1;

  for (const [outer, ...holes] of groups) {
    // Normalise each ring exactly once, then use ONE vertex list for the walls
    // and both caps. Calling triangulateGrouped() for the caps re-runs
    // groupRings() on already-normalised rings, and that second pass (trim +
    // splitRing + MIN_AREA) picks different boundary points than the walls did,
    // so the caps stop sharing edges with the walls and the mesh is not
    // watertight. That was the source of every stray "unpaired edge".
    const rings = [outer, ...holes].map((ring) => (
      ring.length > 1
        && ring[ring.length - 1][0] === ring[0][0]
        && ring[ring.length - 1][1] === ring[0][1]
        ? ring.slice(0, ring.length - 1)
        : ring
    ));

    // ---- walls
    // Every ring contributes its vertices once at z0 and once at z1; the caps
    // below reference THESE indices. Sharing indices (instead of re-pushing the
    // coordinates and merging by position afterwards) is what keeps the mesh
    // manifold: two rings that merely touch at a point stay topologically
    // distinct, whereas a positional merge fuses their vertical edges and a
    // slicer then sees edges used four times.
    const ringBase = [];
    for (const pts of rings) {
      const n = pts.length;
      ringBase.push([verts.length, n]);
      for (const [x, y] of pts) verts.push([x, y, z0]);
      for (const [x, y] of pts) verts.push([x, y, z1]);
    }
    for (const [base, n] of ringBase) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        // Rings arrive with the outer boundary CCW and holes CW (see
        // groupRings), so this single winding already faces out of the solid:
        // for a CCW outer edge p_i->p_j it yields the outward normal, and for a
        // CW hole edge it yields the normal pointing into the hole.
        tris.push(
          [base + i, base + j, base + n + i],
          [base + j, base + n + j, base + n + i],
        );
      }
    }

    // ---- caps, triangulated from the very same point lists
    const flat = [];
    for (const pts of rings) for (const [x, y] of pts) flat.push(x, y);
    const holeIdx = [];
    let acc = rings[0].length;
    for (let i = 1; i < rings.length; i++) {
      holeIdx.push(acc);
      acc += rings[i].length;
    }
    const idx = earcutFn()(flat, holeIdx, 2);
    // Map a flat (earcut) index back to the wall vertex indices. Each ring
    // stores its z0 copy at base..base+n-1 and its z1 copy at base+n..base+2n-1.
    const flatToBottom = [], flatToTop = [];
    for (const [base, n] of ringBase) {
      for (let i = 0; i < n; i++) { flatToBottom.push(base + i); flatToTop.push(base + n + i); }
    }
    for (const up of [false, true]) {
      const map = up ? flatToTop : flatToBottom;
      for (let i = 0; i < idx.length; i += 3) {
        const t = [map[idx[i]], map[idx[i + 1]], map[idx[i + 2]]];
        tris.push(up ? t : [t[0], t[2], t[1]]);
      }
    }
  }

  // No positional welding here, on purpose. The walls and caps already share
  // indices, so any remaining merge could only fuse two rings that touch at a
  // point — which turns a clean pair of vertical edges into one edge used four
  // times, and that is exactly the "reversed faces / non-manifold" state a
  // slicer complains about.
  return dropDegenerate(verts, tris);
}

/** Remove triangles that collapsed to a line (repeated index or zero area). */
function dropDegenerate(verts, tris) {
  const out = [];
  for (const t of tris) {
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
    out.push(t);
  }
  return { verts, tris: out };
}

function weld(verts, tris) {
  const map = new Map();
  const outVerts = [];
  const outTris = [];
  for (const t of tris) {
    const idx = t.map((i) => {
      const v = verts[i];
      const key = `${v[0].toFixed(4)},${v[1].toFixed(4)},${v[2].toFixed(4)}`;
      let k = map.get(key);
      if (k === undefined) {
        k = outVerts.length;
        map.set(key, k);
        outVerts.push(v);
      }
      return k;
    });
    if (idx[0] !== idx[1] && idx[1] !== idx[2] && idx[0] !== idx[2]) outTris.push(idx);
  }
  return { verts: outVerts, tris: outTris };
}

export function mergeMeshes(meshes) {
  const verts = [], tris = [];
  for (const m of meshes) {
    const off = verts.length;
    for (const v of m.verts) verts.push(v);
    for (const t of m.tris) tris.push([t[0] + off, t[1] + off, t[2] + off]);
  }
  return { verts, tris };
}

/* --------------------------------------------------------------- 6. writers */

export function toBinarySTL(mesh) {
  const n = mesh.tris.length;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  const { verts, tris } = mesh;
  for (const t of tris) {
    const a = verts[t[0]], b = verts[t[1]], c = verts[t[2]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (const v of [a, b, c]) {
      dv.setFloat32(o, v[0], true); dv.setFloat32(o + 4, v[1], true); dv.setFloat32(o + 8, v[2], true);
      o += 12;
    }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

export function toOBJ(parts) {
  const lines = ["# textplate export\n"];
  let off = 1;
  for (const p of parts) {
    lines.push(`g ${p.name}\nusemtl ${p.name}\n`);
    for (const v of p.mesh.verts) lines.push(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}\n`);
    for (const t of p.mesh.tris) lines.push(`f ${t[0] + off} ${t[1] + off} ${t[2] + off}\n`);
    off += p.mesh.verts.length;
  }
  return lines.join("");
}

export function toMTL(parts) {
  const lines = ["# textplate materials\n"];
  // One material per name. The base is emitted as two parts in engraved mode
  // (the slab and the embossed top), so a naive loop declares `newmtl base`
  // twice; OBJ readers keep the last one, which happens to be identical here,
  // but duplicate material names are invalid and some importers warn.
  const seen = new Set();
  for (const p of parts) {
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    const [r, g, b] = hexRgb(p.color);
    lines.push(`newmtl ${p.name}\nKd ${(r / 255).toFixed(4)} ${(g / 255).toFixed(4)} ${(b / 255).toFixed(4)}\n`);
  }
  return lines.join("");
}

export function hexRgb(hex) {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/**
 * 3MF Core with Bambu/Orca's project metadata alongside it.
 *
 * One `.model` part, no extensions required, so any reader that follows the core
 * spec opens it: lib3mf (the Consortium's reference reader, the criterion Bambu
 * Studio's compatibility page uses), Microsoft 3D Viewer, Cura.
 *
 * The shape is one object made of one component per colour part, both in the
 * same file. That is Bambu's own structure — meshes on separate volumes of a
 * single object — and it is load-bearing, not cosmetic: separate top-level
 * objects that overlap by the 0.15 mm used to fuse the parts make the slicer
 * stop with `gcode path conflicts found between text and base`. Volumes of one
 * object are unioned before slicing, so the overlap is fine there. Bambu Studio
 * itself splits those volumes into a second file and needs the Production
 * Extension to do it; keeping them in the root model is the only difference, and
 * it is what makes the file readable without the extension.
 *
 * Resources share a single id space, so basematerials takes id 1, the volumes
 * start at 2, and the wrapper comes after them (3 parts -> ids 2,3,4, wrapper 5).
 * Numbering objects from 1 collides with the material group and lib3mf rejects
 * the file with "Duplicate Resource ID".
 *
 * Filaments: Metadata/model_settings.config lists one <part> per volume with its
 * extruder, and Metadata/project_settings.config carries the palette. Each
 * <part id> MUST equal the id of the volume object it describes — that is how
 * Bambu Studio pairs a part with a volume. Parts numbered 1..n while the volumes
 * were 2..n+1 made it slice to 80% and then fail the whole plate with
 * `found slicing or export error for partplate 1` (return_code -100) and no
 * other message. Measured with Bambu Studio 02.09.02.62 --slice on macOS: with
 * parts 1..n the plate fails, with parts == volume ids the gcode uses both
 * filaments (241.58 mm and 44.18 mm for a two-colour plate).
 *
 * The Application string is Bambu Studio's own because the slicer reads project
 * settings only from files it believes it wrote; Title and Description say what
 * this actually is. No `printable="1"` on the item: that attribute is Bambu's,
 * not the spec's, and lib3mf warns once per item about it.
 */
export function to3MF(parts, title = "textplate") {
  // One filament per DISTINCT colour; parts of the same colour share a slot.
  const palette = [];
  const slot = parts.map((p) => {
    const hex = normHex(p.color).toLowerCase();
    let i = palette.indexOf(hex);
    if (i < 0) { palette.push(hex); i = palette.length - 1; }
    return i + 1;
  });

  const FIRST = 2;                      // 1 is the basematerials group
  const WRAP = FIRST + parts.length;    // the object the build item places

  // Keep placement and the project profile on the same A1 mini bed.
  const bedSize = 180;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;

  const volumes = parts.map((p, i) => {
    const verts = p.mesh.verts.map(([x, y, z]) => {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      return `     <vertex x="${f3(x)}" y="${f3(y)}" z="${f3(z)}"/>`;
    }).join("\n");
    const tris = p.mesh.tris.map((t) =>
      `     <triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("\n");
    return `  <object id="${FIRST + i}" type="model" name="${escapeXml(p.name)}"`
      + ` pid="1" pindex="${i}">\n`
      + `   <mesh>\n    <vertices>\n${verts}\n    </vertices>\n`
      + `    <triangles>\n${tris}\n    </triangles>\n   </mesh>\n  </object>`;
  });
  const mats = parts.map((p) =>
    `  <base name="${escapeXml(p.name)}" displaycolor="${rgbToHex8(p.color)}"/>`);
  const components = parts.map((_, i) =>
    `    <component objectid="${FIRST + i}"/>`);

  const placement = minX === Infinity
    ? "0 0 0"
    : `${f3((bedSize - minX - maxX) / 2)} ${f3((bedSize - minY - maxY) / 2)} 0`;
  const transform = `1 0 0 0 1 0 0 0 1 ${placement}`;

  const mainModel = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
 <metadata name="Application">BambuStudio-02.00.00.00</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${escapeXml(title)}</metadata>
 <metadata name="Description">Generated by textplate</metadata>
 <resources>
  <basematerials id="1">
${mats.join("\n")}
  </basematerials>
${volumes.join("\n")}
  <object id="${WRAP}" type="model" name="${escapeXml(title)}">
   <components>
${components.join("\n")}
   </components>
  </object>
 </resources>
 <build>
  <item objectid="${WRAP}" transform="${transform}"/>
 </build>
</model>
`;

  /* ---- Metadata/model_settings.config: volume -> extruder ---------------- */
  const partEntries = parts.map((p, i) =>
    `    <part id="${FIRST + i}" subtype="normal_part">\n`
    + `      <metadata key="name" value="${escapeXml(p.name)}"/>\n`
    + `      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n`
    + `      <metadata key="extruder" value="${slot[i]}"/>\n`
    + `      <metadata key="source_object_id" value="${i}"/>\n`
    + `      <metadata key="source_volume_id" value="0"/>\n`
    + `      <mesh_stat face_count="${p.mesh.tris.length}" edges_fixed="0" degenerate_facets="0"`
    + ` facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n`
    + `    </part>`).join("\n");
  const faceTotal = parts.reduce((a, p) => a + p.mesh.tris.length, 0);
  const modelSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="${WRAP}">
    <metadata key="name" value="${escapeXml(title)}"/>
    <metadata key="extruder" value="${slot[0]}"/>
    <metadata face_count="${faceTotal}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
${partEntries}
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
    <metadata key="filament_map_mode" value="Auto For Flush"/>
    <model_instance>
      <metadata key="object_id" value="${WRAP}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="1"/>
    </model_instance>
  </plate>
</config>
`;

  /* ---- Metadata/project_settings.config: the palette -------------------- */
  const colours = palette.map((c) => c.toUpperCase());
  const per = (v) => colours.map(() => v).join(", ");
  const projectSettings = `{
  "printer_model": "Bambu Lab A1 mini",
  "printer_settings_id": "Bambu Lab A1 mini 0.4 nozzle",
  "printer_variant": "0.4",
  "nozzle_diameter": ["0.4"],
  "print_settings_id": "0.20mm Standard @BBL A1M",
  "printable_area": ["0x0", "${bedSize}x0", "${bedSize}x${bedSize}", "0x${bedSize}"],
  "printable_height": "180",
  "bed_exclude_area": [],
  "layer_height": "0.2",
  "wall_loops": "2",
  "sparse_infill_density": "15%",
  "enable_support": "0",
  "support_type": "normal(auto)",
  "filament_colour": [${colours.map((c) => `"${c}"`).join(", ")}],
  "filament_settings_id": [${per('"Bambu PLA Basic @BBL A1M"')}],
  "filament_type": [${per('"PLA"')}],
  "filament_ids": [${per('"GFA00"')}],
  "filament_diameter": [${per('"1.75"')}],
  "filament_is_support": [${per('"0"')}],
  "filament_map": [${per('"1"')}],
  "filament_map_mode": "Auto For Flush"
}`;

  /* ---- package plumbing ------------------------------------------------- */
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const files = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rels),
    "3D/3dmodel.model": strToU8(mainModel),
    "Metadata/model_settings.config": strToU8(modelSettings),
    "Metadata/project_settings.config": strToU8(projectSettings),
  };
  return globalThis.fflate.zipSync(files, { level: 6 });
}

/** "#D6202A" / "D6202A" / "#D6202AFF" -> "#D6202A" */
const normHex = (c) => {
  const h = String(c || "#CCCCCC").replace("#", "").toUpperCase();
  return "#" + h.slice(0, 6).padEnd(6, "0");
};

/** "#D6202A" -> "#D6202AFF" (3MF wants an alpha channel) */
const rgbToHex8 = (c) => normHex(c) + "FF";

const f3 = (v) => (Object.is(v, -0) ? 0 : v).toFixed(3);

const escapeXml = (s) =>
  String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

const strToU8 = (s) => new TextEncoder().encode(s);

/* --------------------------------------------------------------- 7. preview */

/**
 * Raytraced-ish preview rendered to an ImageData/Canvas.
 * Simple painter: project triangles, z-buffer, flat shade. Fast enough for the
 * ~30k triangle meshes this tool makes (a few ms per frame at 900px).
 */
/**
 * Draw parts with a z-buffered painter's rasteriser.
 * `parts` is [{ name, color, mesh }] (a bare mesh is also accepted).
 */
/**
 * Z-buffered, flat-shaded preview. `parts` is [{ name, color, mesh }] (a bare
 * mesh is accepted too). Screen y points down; the camera orbits the origin.
 */
/**
 * Flatten parts into a single scene once, so the renderer doesn't re-copy every
 * vertex and triangle on every frame. Call this when the geometry changes, then
 * pass the result to renderPreview instead of `parts`.
 */
export function prepareScene(parts) {
  const meshes = parts.map((p) => (p.mesh ? p : { color: "#cccccc", mesh: p }));
  const all = mergeMeshes(meshes.map((m) => m.mesh));
  const triColor = new Uint8Array(all.tris.length * 3);
  let ti = 0;
  for (const m of meshes) {
    const [r, g, b] = hexRgb(m.color);
    for (let i = 0; i < m.mesh.tris.length; i++, ti++) {
      triColor[ti * 3] = r;
      triColor[ti * 3 + 1] = g;
      triColor[ti * 3 + 2] = b;
    }
  }
  // Per-triangle unit normals and the model bounding box never change unless
  // the geometry does, so compute them once here instead of every frame. The
  // normal loop was a cross product plus a sqrt per triangle per frame — at
  // 8 000 triangles that is real work for a value that cannot change.
  const nrm = new Float32Array(all.tris.length * 3);
  for (let ti = 0; ti < all.tris.length; ti++) {
    const t = all.tris[ti];
    const va = all.verts[t[0]], vb = all.verts[t[1]], vc = all.verts[t[2]];
    const ux = vb[0] - va[0], uy = vb[1] - va[1], uz = vb[2] - va[2];
    const vx = vc[0] - va[0], vy = vc[1] - va[1], vz = vc[2] - va[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nrm[ti * 3] = nx / nl; nrm[ti * 3 + 1] = ny / nl; nrm[ti * 3 + 2] = nz / nl;
  }
  let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
  for (const v of all.verts) {
    if (v[0] < lo0) lo0 = v[0]; if (v[0] > hi0) hi0 = v[0];
    if (v[1] < lo1) lo1 = v[1]; if (v[1] > hi1) hi1 = v[1];
    if (v[2] < lo2) lo2 = v[2]; if (v[2] > hi2) hi2 = v[2];
  }
  // Framing extents, per elevation, maximised over azimuth.
  //
  // The auto-fit used to measure THIS FRAME's projected bounding box, so the
  // scale depended on the silhouette: a 49 mm keychain seen end-on projects only
  // 14 mm wide, and fit-to-box magnified by 66% mid-turn. Spinning the turntable
  // therefore looked like zooming in and out.
  //
  // Fix: pre-sample the projection over every azimuth (0..170 in 10 deg steps)
  // for each elevation on a fixed grid, keep the widest extent per elevation, and
  // interpolate at render time. The value then cannot depend on azimuth at all,
  // so a spin keeps the scale EXACTLY constant, while tilting re-frames smoothly
  // — which is what you want, since the piece genuinely needs a different frame
  // when you look at it from above. Framing on the global maximum instead would
  // be rotation-proof too, but a rod sweeps a square across all orientations, so
  // the default view would shrink ~25% for nothing.
  const cx = (lo0 + hi0) / 2, cy = (lo1 + hi1) / 2, cz = (lo2 + hi2) / 2;
  const ELEV_LO = -30, ELEV_HI = 90, ELEV_STEP = 10;
  const nEl = Math.round((ELEV_HI - ELEV_LO) / ELEV_STEP) + 1;
  const extX = new Float64Array(nEl), extY = new Float64Array(nEl);
  for (let ei = 0; ei < nEl; ei++) {
    const el = ((ELEV_LO + ei * ELEV_STEP) * Math.PI) / 180;
    const ce = Math.cos(el), se = Math.sin(el);
    let mx = 0, my = 0;
    for (let azDeg = 0; azDeg < 180; azDeg += 10) {
      const az = (azDeg * Math.PI) / 180;
      const ca = Math.cos(az), sa = Math.sin(az);
      // same basis as the renderer: right = [ca, sa, 0], up = [-se*sa, se*ca, ce]
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const v of all.verts) {
        const x = v[0] - cx, y = v[1] - cy, z = v[2] - cz;
        const px = ca * x + sa * y;
        const py = -se * sa * x + se * ca * y + ce * z;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
      }
      if (x1 - x0 > mx) mx = x1 - x0;
      if (y1 - y0 > my) my = y1 - y0;
    }
    extX[ei] = Math.max(mx, 1e-6);
    extY[ei] = Math.max(my, 1e-6);
  }
  return {
    verts: all.verts, tris: all.tris, triColor, normals: nrm, count: all.tris.length,
    bounds: { lo0, lo1, lo2, hi0, hi1, hi2 },
    extent: { lo: ELEV_LO, step: ELEV_STEP, n: nEl, x: extX, y: extY },
  };
}

/* scratch buffers, reused across frames (the renderer is called every frame) */
const scratch = { W: 0, H: 0, rgb: null, zbuf: null, P: null, img: null };

/**
 * Project points to canvas device pixels with EXACTLY the camera the renderer
 * uses, so an overlay drawn on top can be dragged against the model.
 *
 * This is exported rather than re-derived in the app because the mapping is the
 * one thing that must not drift: `renderPreview` fits on the widest silhouette
 * over all azimuths at the current elevation (see `extent`), centres on the
 * model's own centre, and flips screen Y. An overlay that recomputes that with
 * a plausible-looking formula is off by a few pixels at some angles and by a
 * lot at others, and the bug looks like "the handle is not where I grabbed it".
 *
 * Returns { pts: [{x,y}], fit, extent: {x,y}, ok }.
 */
export function screenGuide(scene, points, opts = {}) {
  const {
    width = 800, height = 600, azimuth = -90, elevation = 25,
    zoom = 1, panX = 0, panY = 0, fitUnits = 1,
  } = opts;
  const sc = scene && scene.tris ? scene : prepareScene(scene || []);
  if (!sc.tris.length || !sc.bounds) return { pts: [], fit: 0, extent: null, ok: false };
  const b = sc.bounds;
  const c0 = (b.lo0 + b.hi0) / 2, c1 = (b.lo1 + b.hi1) / 2, c2 = (b.lo2 + b.hi2) / 2;

  const az = (azimuth * Math.PI) / 180;
  const el = (Math.min(89.9, Math.max(-89.9, elevation)) * Math.PI) / 180;
  const ca = Math.cos(az), sa = Math.sin(az);
  const ce = Math.cos(el), se = Math.sin(el);
  const right = [ca, sa, 0];
  const up = [-se * sa, se * ca, ce];

  // The fit needs the same silhouette extent the renderer frames on. Deriving it
  // from the passed points would frame the HANDLE, not the model, so the whole
  // vertex set is projected for the bounds — the same work the renderer does.
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < sc.verts.length; i++) {
    const v = sc.verts[i];
    const x = v[0] - c0, y = v[1] - c1, z = v[2] - c2;
    const px = right[0] * x + right[1] * y + right[2] * z;
    const py = up[0] * x + up[1] * y + up[2] * z;
    if (px < x0) x0 = px; if (px > x1) x1 = px;
    if (py < y0) y0 = py; if (py > y1) y1 = py;
  }
  const spanX = Math.max(x1 - x0, 1e-6), spanY = Math.max(y1 - y0, 1e-6);
  let ext = null;
  if (sc.extent) {
    const g = sc.extent;
    const t = Math.min(g.n - 1, Math.max(0, (elevation - g.lo) / g.step));
    const i0 = Math.floor(t), i1 = Math.min(g.n - 1, i0 + 1), f = t - i0;
    ext = {
      x: (g.x[i0] + (g.x[i1] - g.x[i0]) * f) * 1.02,
      y: (g.y[i0] + (g.y[i1] - g.y[i0]) * f) * 1.02,
    };
  }
  const fit = (sc.extent ? 0.9 * Math.min(width / ext.x, height / ext.y)
                         : 0.9 * Math.min(width / spanX, height / spanY)) * zoom * fitUnits;
  const mx = -(panX * width) / fit;
  const my = -(panY * height) / fit;
  const ox = width / 2, oy = height / 2;

  const project = (p) => {
    const x = p[0] - c0, y = p[1] - c1, z = p[2] - c2;
    const px = right[0] * x + right[1] * y + right[2] * z;
    const py = up[0] * x + up[1] * y + up[2] * z;
    return { x: (px - mx) * fit + ox, y: (my - py) * fit + oy };
  };
  const pts = points.map(project);
  // Every vertex, projected. Callers that need to place something OUTSIDE the
  // piece must clear the real silhouette, and the silhouette is the text's
  // bumps and the lug — not the four footprint corners, which sit inside it.
  const hull = sc.verts.map(project);
  return { pts, hull, fit, extent: ext, fitUnits, ok: true };
}

/**
 * The auto-fit factor for a scene in a given viewport, i.e. px-per-mm BEFORE
 * `zoom`. Exported so the app can pin a scale (see `fitUnits`) without copying
 * the extent interpolation — the same reason `screenGuide` exists.
 */
export function autoFit(scene, width, height, elevation) {
  const sc = scene && scene.tris ? scene : prepareScene(scene || []);
  if (!sc.tris.length || !sc.bounds) return 1;
  const b = sc.bounds;
  const c0 = (b.lo0 + b.hi0) / 2, c1 = (b.lo1 + b.hi1) / 2, c2 = (b.lo2 + b.hi2) / 2;
  const el = (Math.min(89.9, Math.max(-89.9, elevation)) * Math.PI) / 180;
  const ce = Math.cos(el), se = Math.sin(el);
  // the widest span over all azimuths is stored per-elevation, so no azimuth
  // loop is needed here — that is the whole point of `extent`
  let ext = null;
  if (sc.extent) {
    const g = sc.extent;
    const t = Math.min(g.n - 1, Math.max(0, (elevation - g.lo) / g.step));
    const i0 = Math.floor(t), i1 = Math.min(g.n - 1, i0 + 1), f = t - i0;
    ext = {
      x: (g.x[i0] + (g.x[i1] - g.x[i0]) * f) * 1.02,
      y: (g.y[i0] + (g.y[i1] - g.y[i0]) * f) * 1.02,
    };
  }
  if (!ext) {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < sc.verts.length; i++) {
      const v = sc.verts[i];
      const x = v[0] - c0, y = v[1] - c1, z = v[2] - c2;
      const py = se * (x * 0 + y) + ce * z;
      if (py < y0) y0 = py; if (py > y1) y1 = py;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
    }
    ext = { x: Math.max(x1 - x0, 1e-6) * 1.02, y: Math.max(y1 - y0, 1e-6) * 1.02 };
  }
  return 0.9 * Math.min(width / ext.x, height / ext.y);
}

/**
 * Draw the scene with a z-buffered rasteriser.
 * `scene` is the output of prepareScene (or a plain [{name, color, mesh}] list,
 * which is flattened here — fine for one-off renders).
 */
export function renderPreview(ctx, scene, opts = {}) {
  const {
    width = ctx.canvas.width,
    height = ctx.canvas.height,
    azimuth = -90,
    elevation = 25,
    bg = "#0f1116",
    zoom = 1,
    // 1 = frame the model to the viewport (normal camera). Anything else is a
    // pinned scale: the caller multiplies the auto-fit by this so that changing
    // the model's size changes the pixels it occupies.
    fitUnits = 1,
    supersample = 1,
    shadow = 0.45,
    cull = true,
    panX = 0,
    panY = 0,
  } = opts;

  const sc = scene && scene.tris ? scene : prepareScene(scene || []);
  if (!sc.tris.length) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    return;
  }

  const ss = Math.min(3, Math.max(1, supersample));
  const W = Math.max(1, Math.round(width * ss));
  const H = Math.max(1, Math.round(height * ss));

  // ---- fit (bounds are cached by prepareScene)
  let b = sc.bounds;
  if (!b) {
    let a0 = Infinity, a1 = Infinity, a2 = Infinity, d0 = -Infinity, d1 = -Infinity, d2 = -Infinity;
    for (const v of sc.verts) {
      if (v[0] < a0) a0 = v[0]; if (v[0] > d0) d0 = v[0];
      if (v[1] < a1) a1 = v[1]; if (v[1] > d1) d1 = v[1];
      if (v[2] < a2) a2 = v[2]; if (v[2] > d2) d2 = v[2];
    }
    b = { lo0: a0, lo1: a1, lo2: a2, hi0: d0, hi1: d1, hi2: d2 };
  }
  const c0 = (b.lo0 + b.hi0) / 2, c1 = (b.lo1 + b.hi1) / 2, c2 = (b.lo2 + b.hi2) / 2;

  // ---- camera basis (rows: screen X, screen Y up, depth toward the camera)
  const az = (azimuth * Math.PI) / 180;
  const el = (Math.min(89.9, Math.max(-89.9, elevation)) * Math.PI) / 180;
  const ca = Math.cos(az), sa = Math.sin(az);
  const ce = Math.cos(el), se = Math.sin(el);
  const right = [ca, sa, 0];
  const up = [-se * sa, se * ca, ce];
  const fwd = [sa * ce, -ca * ce, se];

  // ---- project
  const nv = sc.verts.length;
  if (!scratch.P || scratch.P.length < nv * 3) scratch.P = new Float32Array(nv * 3);
  const P = scratch.P;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < nv; i++) {
    const v = sc.verts[i];
    const x = v[0] - c0, y = v[1] - c1, z = v[2] - c2;
    const px = right[0] * x + right[1] * y + right[2] * z;
    const py = up[0] * x + up[1] * y + up[2] * z;
    const pz = fwd[0] * x + fwd[1] * y + fwd[2] * z;
    P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = pz;
    if (px < x0) x0 = px; if (px > x1) x1 = px;
    if (py < y0) y0 = py; if (py > y1) y1 = py;
  }
  const spanX = Math.max(x1 - x0, 1e-6), spanY = Math.max(y1 - y0, 1e-6);
  // Frame on the widest extent the model presents at THIS elevation over all
  // azimuths (see `extent` in prepareScene), never on this frame's silhouette.
  // Measured before the change: fit went 21.9 -> 36.4 px/mm across half a turn,
  // a 66% breathing that read as a zoom while only the turntable was turning.
  let ext = null;
  if (sc.extent) {
    const g = sc.extent;
    const t = Math.min(g.n - 1, Math.max(0, (elevation - g.lo) / g.step));
    const i0 = Math.floor(t), i1 = Math.min(g.n - 1, i0 + 1), f = t - i0;
    // interpolate, then pad slightly so a sample landing between grid points
    // cannot crop
    ext = {
      x: (g.x[i0] + (g.x[i1] - g.x[i0]) * f) * 1.02,
      y: (g.y[i0] + (g.y[i1] - g.y[i0]) * f) * 1.02,
    };
  }
  // `fitUnits` decouples the scale from the framing: "px per world mm" is
  // `fit * fitUnits`. The renderer normally re-fits every frame, which is what
  // makes the view stable while orbiting — but it also means RESIZING the model
  // cancels itself out, because a bigger piece gets a smaller `fit` and occupies
  // exactly the same pixels. Pinning `fitUnits` (see `renderPreview`'s caller)
  // is what lets a size change be visible as a size change.
  const fit = (sc.extent ? 0.9 * Math.min(W / ext.x, H / ext.y)
                         : 0.9 * Math.min(W / spanX, H / spanY)) * zoom * fitUnits;
  // Pan is expressed as a fraction of the viewport, so it is independent of
  // canvas size (the canvas is resized by the quality scaler at any moment) and
  // of the supersample factor. Screen Y is flipped in the projection (`my - py`),
  // so panY is subtracted from `my` below: positive panY slides the model up.
  //
  // Centre on the projection of the model's own centre (the origin, since every
  // vertex is pre-translated by -c above), NOT on the projected bounding box.
  // The box centre wanders as the piece turns, which made the model wobble
  // across the canvas even with the scale held still.
  const mx = -(panX * W) / fit;
  const my = -(panY * H) / fit;
  const ox = W / 2, oy = H / 2;

  // ---- buffers
  // Reuse them across frames. At 1794x1347 these two are 7.2 MB and 9.7 MB, so
  // allocating per frame handed the collector ~17 MB of garbage on every orbit
  // step — that alone showed up as a 90 ms frame.
  const bufKey = W + "x" + H;
  if (!ctx.__kgBufs || ctx.__kgBufKey !== bufKey) {
    ctx.__kgBufs = { zbuf: new Float32Array(W * H) };
    ctx.__kgBufKey = bufKey;
  }
  const { zbuf } = ctx.__kgBufs;
  // RGBA throughout. When there is no supersampling the raster target IS the
  // ImageData that goes to the canvas, so the old third pass (reading `rgb`,
  // writing `img.data` a byte at a time, ~2.4 M iterations) disappears.
  const imgKey = W + "x" + H;
  if (!ctx.__kgImg || ctx.__kgImgKey !== imgKey) {
    ctx.__kgImg = new ImageData(W, H);
    ctx.__kgImgKey = imgKey;
  }
  const rgb = ctx.__kgImg.data;
  const [br, bgc, bb] = hexRgb(bg);
  for (let i = 0, n = W * H; i < n; i++) {
    const o = i * 4;
    rgb[o] = br; rgb[o + 1] = bgc; rgb[o + 2] = bb; rgb[o + 3] = 255;
  }
  zbuf.fill(-Infinity);

  const light = [-0.30, 0.42, 0.86];
  const ln = Math.sqrt(light[0] * light[0] + light[1] * light[1] + light[2] * light[2]);
  light[0] /= ln; light[1] /= ln; light[2] /= ln;

  const verts = sc.verts, tris = sc.tris, tc = sc.triColor;
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    const ia = t[0] * 3, ib = t[1] * 3, ic = t[2] * 3;
    const ax = (P[ia] - mx) * fit + ox, ay = (my - P[ia + 1]) * fit + oy;
    const bx = (P[ib] - mx) * fit + ox, by = (my - P[ib + 1]) * fit + oy;
    const cx = (P[ic] - mx) * fit + ox, cy = (my - P[ic + 1]) * fit + oy;

    const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxx = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const miny = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxy = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minx > maxx || miny > maxy) continue;

    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (area === 0) continue;
    const inv = 1 / area;

    // Edge functions e(p) = A*px + B*py + C. All three are >= 0 for a point
    // inside the triangle only after normalising by the winding sign `sg`;
    // forgetting that flips the coverage test for half of the triangles.
    const A0 = (ay - by), B0 = (bx - ax), C0 = ax * by - bx * ay;
    const A1 = (by - cy), B1 = (cx - bx), C1 = bx * cy - cx * by;
    const A2 = (cy - ay), B2 = (ax - cx), C2 = cx * ay - ax * cy;
    const sg = area > 0 ? 1 : -1;
    // Barycentric weights are SHIFTED relative to the edge indices: e0 vanishes
    // on the edge opposite `c`, so w_c = e0/|area|, w_a = e1/|area|,
    // w_b = e2/|area|. Depth is a plane in screen space, so it can be evaluated
    // incrementally — but only with the weights paired to the right vertices.
    const za = P[ia + 2], zb = P[ib + 2], zc = P[ic + 2];
    const absA = sg * area;                       // |area|
    const dzdx = (sg * (za * A1 + zb * A2 + zc * A0)) / absA;
    const dzdy = (sg * (za * B1 + zb * B2 + zc * B0)) / absA;
    const px0 = minx + 0.5, py0 = miny + 0.5;
    const z00 = (sg * (za * (A1 * px0 + B1 * py0 + C1)
      + zb * (A2 * px0 + B2 * py0 + C2)
      + zc * (A0 * px0 + B0 * py0 + C0))) / absA;

    // flat shading from the precomputed world-space face normal
    const nrm = sc.normals;
    let nx, ny, nz;
    if (nrm) { nx = nrm[ti * 3]; ny = nrm[ti * 3 + 1]; nz = nrm[ti * 3 + 2]; }
    else {
      const va = verts[t[0]], vb = verts[t[1]], vc = verts[t[2]];
      const ux = vb[0] - va[0], uy = vb[1] - va[1], uz = vb[2] - va[2];
      const vx = vc[0] - va[0], vy = vc[1] - va[1], vz = vc[2] - va[2];
      nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
    }
    const sx = right[0] * nx + right[1] * ny + right[2] * nz;
    const sy = up[0] * nx + up[1] * ny + up[2] * nz;
    const sz = fwd[0] * nx + fwd[1] * ny + fwd[2] * nz;
    // Back-face culling, in WORLD space. `fwd` points toward the camera and
    // `n` is the mesh's outward normal, so a triangle with sz <= 0 faces away
    // and can never win the depth test. Doing this on the projected area sign
    // instead is a trap: screen Y is flipped here, which reverses the
    // convention and culls the front faces.
    if (cull && sz <= 0) continue;
    const lam = Math.abs(sx * light[0] + sy * light[1] + sz * light[2]);
    const sh = shadow + (1 - shadow) * lam;
    const cr = tc[ti * 3] * sh, cg = tc[ti * 3 + 1] * sh, cb = tc[ti * 3 + 2] * sh;

    // Scanline with per-row span clipping. Walking the whole bounding box and
    // testing three edge functions per pixel wastes most of the work: a
    // triangle covers about half its box, and slivers far less. Solving the
    // three edge equations for the row gives the covered x-range directly.
    const d0 = sg * A0, d1 = sg * A1, d2 = sg * A2;
    const kmax = maxx - minx;
    for (let y = miny; y <= maxy; y++) {
      const py = y + 0.5;
      // Edge values at the CENTRE of the leftmost pixel of the bounding box.
      // Everything below works in pixel offsets `k` from there, so the three
      // constraints stay in one coordinate system.
      const b0 = sg * (A0 * px0 + B0 * py + C0);
      const b1 = sg * (A1 * px0 + B1 * py + C1);
      const b2 = sg * (A2 * px0 + B2 * py + C2);

      // [kLo, kHi] = the run of pixels where all three edges are non-negative.
      let kLo = 0, kHi = kmax;
      if (d0 === 0) { if (b0 < 0) continue; }
      else if (d0 > 0) { const k = Math.ceil(-b0 / d0); if (k > kLo) kLo = k; }
      else { const k = Math.floor(-b0 / d0); if (k < kHi) kHi = k; }
      if (d1 === 0) { if (b1 < 0) continue; }
      else if (d1 > 0) { const k = Math.ceil(-b1 / d1); if (k > kLo) kLo = k; }
      else { const k = Math.floor(-b1 / d1); if (k < kHi) kHi = k; }
      if (d2 === 0) { if (b2 < 0) continue; }
      else if (d2 > 0) { const k = Math.ceil(-b2 / d2); if (k > kLo) kLo = k; }
      else { const k = Math.floor(-b2 / d2); if (k < kHi) kHi = k; }
      if (kLo > kHi) continue;

      // Inside that run the coverage test is guaranteed, so the loop does the
      // depth test only.
      let z = z00 + dzdy * (y - miny) + dzdx * kLo;
      let idx = y * W + minx + kLo;
      let o = idx * 4;
      for (let k = kLo; k <= kHi; k++, idx++, o += 4, z += dzdx) {
        if (z > zbuf[idx]) {
          zbuf[idx] = z;
          rgb[o] = cr; rgb[o + 1] = cg; rgb[o + 2] = cb; rgb[o + 3] = 255;
        }
      }
    }
  }

  // ---- hand the raster to the canvas
  if (ss === 1) {
    ctx.putImageData(ctx.__kgImg, 0, 0);
    return;
  }
  // Supersampled: box-filter down into a second, display-sized ImageData.
  const cacheKey = width + "x" + height;
  if (!ctx.__textplateImg || ctx.__textplateImgKey !== cacheKey) {
    ctx.__textplateImg = ctx.createImageData(width, height);
    ctx.__textplateImgKey = cacheKey;
  }
  const dimg = ctx.__textplateImg.data;
  const n = ss * ss;
  for (let y = 0; y < height; y++) {
    const sy0 = y * ss;
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      const sx0 = x * ss;
      for (let dy = 0; dy < ss; dy++) {
        let o = ((sy0 + dy) * W + sx0) * 4;
        for (let dx = 0; dx < ss; dx++, o += 4) {
          r += rgb[o]; g += rgb[o + 1]; b += rgb[o + 2];
        }
      }
      const o = (y * width + x) * 4;
      dimg[o] = r / n; dimg[o + 1] = g / n; dimg[o + 2] = b / n; dimg[o + 3] = 255;
    }
  }
  ctx.putImageData(ctx.__textplateImg, 0, 0);
}
