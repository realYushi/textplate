/* engine/geometry.js — polygon sets: the Clipper bridge, booleans, offsets,
 * welding, simplification, bounds and the primitives built from them.
 *
 * A "polys" value is an array of groups; a group is [outerRing, ...holeRings],
 * and a ring is a closed list of [x, y] millimetres. That is the engine's
 * common currency: shaping produces it, the model transforms it, meshing
 * consumes it.
 */
import { CL } from "./libs.js";

const CLIP_SCALE = 1000; // clipper works in integers: 1/1000 mm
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

export const mapRings = (polys, fn) => polys.map((g) => g.map((ring) => ring.map(fn)));

export const translate = (polys, dx, dy) => mapRings(polys, ([x, y]) => [x + dx, y + dy]);
export const scalePolys = (polys, k) => mapRings(polys, ([x, y]) => [x * k, y * k]);

export const circleRing = (cx, cy, r, n = 64) => {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return close(pts);
};
const circle = (cx, cy, r, n = 64) => [circleRing(cx, cy, r, n)];

export const roundRectPath = (x0, y0, x1, y1, r, n = 8) => {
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
