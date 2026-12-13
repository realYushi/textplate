/* engine/meshing.js — polygon groups to watertight triangle meshes: ring
 * normalisation, earcut caps, walls from the same vertex list, merging. */
import { earcutFn } from "./libs.js";

/** Group clipper output (outer + hole rings) back into (outer, holes) pairs. */
const nesting = (v) => {
  let d = 0, x = v;
  while (Array.isArray(x)) { d++; x = x[0]; }
  return d;
};

export const signedArea = (r) => {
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
