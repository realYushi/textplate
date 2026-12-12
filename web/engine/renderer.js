/* engine/renderer.js — canvas preview: project, z-buffer, flat shade, plus the
 * fit/guide helpers the editor uses to frame the plate. */
import { hexRgb } from "./color.js";
import { mergeMeshes } from "./meshing.js";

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
