/* engine/model.js — the keychain itself: fit the type, place the icons, draw
 * the plate and lug, cut magnet pockets, and assemble the coloured parts. */
import { DEFAULTS } from "./config.js";
import {
  boolOp, bounds, clean, circleRing, mapRings, offset, roundRectPath, scalePolys,
  simplifyPolys, weldContours,
} from "./geometry.js";
import { ICON_SIDES, iconIsWord, iconSlots, iconText, placeIcons, unionPolys } from "./icons.js";
import { dropPinholes } from "./meshing.js";
import { scaleArc, scaleBounds, shapeText } from "./typography.js";

/* Thinnest stroke worth printing, in mm. A 0.4 mm nozzle struggles below it.
 * textplate/model.py names the same number, and tests/test_cli.py fails when
 * the two drift apart. */
const THIN_STROKE_MM = 0.45;
/** Parts that make up the plate shell; magnet drilling splits these. */
const SHELLS = new Set(["base", "plate_top"]);
const OV = 0.15;         // mm of overlap between stacked parts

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
    c, scaleBounds(shaped.flat, f), f, opts.emojiFont || null, scaleArc(shaped.arc, f), font,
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
  const thin = {};
  // thin-feature warning via erosion probe (several offset rounds — not for fast mode)
  if (!fast) {
    const thinText = minFeature(textPolys);
    if (thinText > 0 && thinText < THIN_STROKE_MM) {
      thin.text = `thinnest text feature ≈ ${thinText.toFixed(2)} mm — risky with a 0.4 mm nozzle`;
      warn.push(thin.text);
    }
    // Emoji are line-art, so icons hit this limit sooner than text does: at
    // 11 mm, ❤️ has a 0.62 mm stroke but ⭐ only 0.44 mm.
    if (iconPolys) {
      const thinIcon = minFeature(iconPolys);
      if (thinIcon > 0 && thinIcon < THIN_STROKE_MM) {
        thin.icon = `thinnest icon stroke ≈ ${thinIcon.toFixed(2)} mm — enlarge the icon or pick a chunkier one`;
        warn.push(thin.icon);
      }
    }
  }
  return { cfg: c, parts, info, warnings: warn, notes, thin, fitted: f };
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
