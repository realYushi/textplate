/* engine/typography.js — opentype.js paths to millimetre polygons: curve
 * flattening, emoji sequence shaping (GSUB ligatures), line layout and arc
 * bending. */
import { evenOdd, mapRings, simplifyPolys } from "./geometry.js";

const CURVE_STEPS = 10;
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
 * draw switches to it. Never turn missing lettering into printable .notdef boxes.
 */
export function glyphRuns(font, text, fallback = null) {
  const runs = [];
  for (const cluster of segmentEmoji(text.normalize("NFC"))) {
    let picked = clusterGids(font, cluster);
    if (!picked.length && /^\s+$/u.test(cluster)) picked = clusterGids(font, " ");
    let owner = font;
    if (!picked.length && fallback) {
      const alt = clusterGids(fallback, cluster);
      if (alt.length) { picked = alt; owner = fallback; }
    }
    if (!picked.length) {
      if ([...cluster].every(ch => ZERO_WIDTH.has(ch.codePointAt(0)))) continue;
      throw new Error(`Unsupported character “${cluster}”. Change the text or choose another font before exporting.`);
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
      const glyph = gf.glyphs.get(gid);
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

export function boundsOfContours(contours) {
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
export function scaleBounds(b, k) {
  return { x0: b.x0 * k, y0: b.y0 * k, x1: b.x1 * k, y1: b.y1 * k, w: b.w * k, h: b.h * k };
}

/** Scale an arc frame, so geometry placed in post-fit units rides the same arc. */
export function scaleArc(arc, k) {
  if (!arc) return null;
  return { bbox: scaleBounds(arc.bbox, k), deg: arc.deg, shift: [arc.shift[0] * k, arc.shift[1] * k] };
}

/** Map a polygon set onto the arc the text was bent along. */
export function rideArc(polys, arc) {
  if (!arc) return polys;
  const bend = arcMap(arc.bbox, arc.deg);
  return mapRings(polys, ([x, y]) => {
    const [bx, by] = bend([x, y]);
    return [bx + arc.shift[0], by + arc.shift[1]];
  });
}
