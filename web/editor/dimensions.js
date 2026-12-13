import { screenGuide } from "../core.js";
import { cfg } from "./panel.svelte.js";
const $ = (id) => document.getElementById(id);

export function bindDimensions(view, setTarget) {
  const cv = view.canvas;
  const reveal = () => $("hint")?.classList.add("gone");
  /**
   * Open the inline editor for one dimension, positioned over its chip.
   *
   * Double-clicking a dimension is the direct way to say "make it exactly this",
   * and it is the same gesture as double-clicking to reset the view — so the reset
   * moved to the empty part of the stage. Priority goes to the number, because a
   * chip is a label you are aiming at and empty space is not.
   */
  function openDimEditor(axis, at) {
    const box = $("dimedit"), input = $("diminput");
    if (!box || !input) return;
    const r = cv.getBoundingClientRect();
    const px = at ? at.x : lastGuide ? lastGuide.w / 2 : r.width / 2;
    const py = at ? at.y : lastGuide ? lastGuide.h / 2 : r.height / 2;
    const cur = axis === "h" ? info.plateH
      : axis === "z" ? info.maxZ
      : info.plateW;
    editingAxis = axis;
    input.value = cur.toFixed(1);
    box.hidden = false;
    // measure after unhiding: the element has no width while hidden
    const bw = box.offsetWidth || 100;
    box.style.left = Math.min(Math.max(px - bw / 2, 4), r.width - bw - 4) + "px";
    box.style.top = Math.min(Math.max(py - 32, 4), r.height - 30) + "px";
    input.focus();
    input.select();
  }
  let editingAxis = null;

  function closeDimEditor(commit) {
    const box = $("dimedit"), input = $("diminput");
    if (!box || box.hidden) return;
    box.hidden = true;
    const axis = editingAxis;
    editingAxis = null;
    if (!commit || !axis) return;
    const v = Number(input.value);
    if (!(v > 0)) return;
    setTarget(axis, v);
  }

  // The <form> that used to wrap the dimension input is gone: a lone text-ish
  // input inside a form is what password managers read as a username field, so
  // the strip they draw landed on top of the number on iPhone. There is nothing
  // to submit, so Enter is handled directly instead of via a submit event.
  $("diminput").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeDimEditor(false); }
    else if (e.key === "Enter") { e.preventDefault(); closeDimEditor(true); }
  });
  $("diminput").addEventListener("blur", () => closeDimEditor(true));

  /** A double-click ON a dimension number edits it; the stage resets otherwise. */
  function onStageDoubleClick(e) {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bestD = 16;
    for (const d of dimHit) {
      const dd = Math.hypot(Math.max(0, Math.abs(d.x - x) - d.halfWidth), d.y - y);
      if (dd < bestD) { bestD = dd; best = d; }
    }
    if (!best) return false;   // the viewport resets the camera
    openDimEditor(best.axis, best);
    return true;
  }

  /* ---------------------------------------------------- viewport hooks
   *
   * The stage owns the camera and the gestures. The editor only has to say what
   * sits on top of it: the dimension overlay, the grips that take a drag before
   * the camera does, and the hint that fades on the first interaction.
   */
  view.setHooks({
    onRender: () => drawOverlay(),
    onInteract: () => reveal(),
    onDoubleClick: onStageDoubleClick,
    onHover: (e) => !!gripAt(e.clientX, e.clientY),
    onPointerDown: (e, { touches }) => {
      if (sizeDragging) return true;
      // A grip wins over the camera: it is a small target the user aimed at
      // deliberately, and orbiting when you meant to resize is the worse mistake.
      const direction = e.button === 0 && !touches && gripAt(e.clientX, e.clientY);
      if (!direction) return false;
      beginSizeDrag(e, direction);
      reveal();
      return true;
    },
    onPointerMove: (e) => {
      if (!sizeDragging) return false;
      moveSizeDrag(e);
      return true;
    },
    onPointerUp: (e) => {
      if (!sizeDragging) return false;
      endSizeDrag(e);
      return true;
    },
    onPointerCancel: (e) => {
      if (!sizeDragging) return false;
      endSizeDrag(e);
      return true;
    },
  });
  /* -------------------------------------------------------- size overlay
   *
   * The model is printed at a physical size, so the canvas says what that size is
   * in millimetres and lets it be dragged. Three decisions worth recording:
   *
   *  • The guide is drawn from the SAME camera projection the renderer uses
   *    (`screenGuide` in core.js), not re-derived here. A second, plausible
   *    projection agrees at the default angle and disagrees elsewhere, and the
   *    symptom is a handle that does not sit where it was grabbed.
   *
   *  • The overlay is its own canvas. The model canvas is deliberately redrawn at
   *    a reduced resolution while dragging (that is the lag fix), and the
   *    dimension text would go soft with it — plus this way a pointer move
   *    updates the number without re-rasterising geometry.
   *
   *  • Dragging maps pointer travel onto the projected WIDTH EDGE, so the handles
   *    follow the pointer at any orientation: drag along the line the number is
   *    printed beside, and the plate grows along that line.
   */
  const ov = $("ov");
  const octx = ov.getContext("2d");
  let ovW = 0, ovH = 0;
  // Where each dimension chip ended up, so a double-click can open the editor for
  // the number the pointer is actually on.
  const dimHit = [];
  const DIMENSIONS = {
    w: { column: -1, label: "Width" },
    h: { column: 0, label: "Depth" },
    z: { column: 1, label: "Height" },
  };

  function resizeOverlay() {
    // Backing store at device resolution, but ALL geometry below is in CSS
    // pixels with a `dpr` transform. Mixing the two spaces is how the guide first
    // came out twice its intended distance from the origin and ran off the
    // canvas: `screenGuide` was asked for device dimensions and the results were
    // then drawn through the dpr transform.
    // Measure the VIEW canvas, not the overlay. Sizing the overlay from its own
    // bounding box is a feedback loop: once an explicit pixel width is set it
    // overrides `inset: 0`, so a narrower window never shrinks it — measured, the
    // overlay stayed 1196 px wide on a 420 px stage and drew the guide below the
    // visible area.
    const r = cv.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (w !== ovW || h !== ovH) {
      ovW = w; ovH = h; ov.width = w; ov.height = h;
    }
    ov.style.width = r.width + "px";
    ov.style.height = r.height + "px";
    return { w, h, dpr, cssW: Math.max(1, r.width), cssH: Math.max(1, r.height) };
  }

  /** The footprint corners of the model, at the top face, in world space. */
  /**
   * The eight corners of the model's bounding box.
   *
   * Both top and bottom faces are sampled, because the silhouette that has to be
   * cleared is the projection of ALL of them: the plate is extruded upward and
   * the camera looks down, so the near bottom edge projects LOWER on screen than
   * the top edge it sits under. A guide placed outside the top face alone ran
   * straight through the plate — measured at the default view, the bottom edge
   * was 30 px below where the top-face corners put it.
   */
  function guidePoints() {
    const scene = view.getScene();
    if (!scene || !scene.bounds) return null;
    const b = scene.bounds;
    const out = [];
    for (const z of [b.lo2, b.hi2]) {
      out.push([b.lo0, b.lo1, z], [b.hi0, b.lo1, z], [b.lo0, b.hi1, z], [b.hi0, b.hi1, z]);
    }
    return out;
  }

  /**
   * Project the guide points and remember the result, because the pointer
   * handlers need the same numbers the overlay drew.
   */
  function guideScreen(cssW, cssH) {
    const scene = view.getScene();
    const gp = guidePoints();
    if (!gp) return null;
    const { azimuth, elevation, zoom, panX, panY } = view.camera();
    const res = screenGuide(scene, gp, {
      width: cssW, height: cssH,
      azimuth, elevation, zoom, panX, panY,
      fitUnits: view.fitUnitsFor(cssW, cssH),
    });
    if (!res.ok) return null;
    // pts = [lo: bl br tl tr, hi: bl br tl tr]
    const lo = res.pts.slice(0, 4), hi = res.pts.slice(4);
    const all = res.pts;
    // `hull` is every projected vertex: the dimension lines have to clear the
    // actual silhouette (text bumps, the lug), which the eight bbox corners do
    // not describe — that is why a corner-based offset still crossed the plate.
    //
    // The anchors are the BOTTOM face, not the top. The camera looks down, so the
    // near bottom edge projects BELOW the top edge directly above it — measured,
    // (hi2 - lo2) * up.z * fit, about 44 px at the default view and 13 px/mm. A
    // line offset from the top face by 18 px therefore still ran across the
    // plate. Anchoring on the bottom face puts it outside the silhouette, and the
    // hull-based push then only has to add the clearance.
    // The width line rides the BOTTOM near edge (the silhouette's lowest edge,
    // so a line offset below it clears the piece). The depth line rides the TOP
    // left edge. Both ends of a line must come from the SAME face: an earlier
    // version measured depth from `bl` (bottom) to `tl` (top), which drew a
    // diagonal across the model rather than a dimension.
    // The footprint itself, as a closed quad on the bottom face: bl, br, tr, tl.
    // Dragging scales this outline, which is how BOTH dimensions announce
    // themselves — a stretched width line alone says nothing about depth.
    return {
      bl: lo[0], br: lo[1], tl: hi[2], tr: hi[3],
      dl: hi[0], dtl: hi[2],
      // TOP face, not bottom: the bottom quad's far edge projects ABOVE the
      // piece (the camera looks down), so a footprint rectangle drawn there puts
      // a dashed line across the top of the model. The top quad hugs the plate.
      quad: [hi[0], hi[1], hi[3], hi[2]],
      all: res.hull,
      // The WORLD corners too. The thickness bar needs one of them to project a
      // second point (the same corner at z = 0), and passing the already-projected
      // screen position back in as a world coordinate is how it ended up drawing a
      // line from (3246, -7529).
      world: gp,
      fit: res.fit, w: cssW, h: cssH, fitUnits: res.fitUnits,
    };
  }

  function dimLine({ bl: p1, br: p2, all, w, h }, off) {
    let dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    let nx = -dy, ny = dx;
    // Which normal points away from the silhouette? Test the midpoint against the
    // extremes of ALL corners along n and flip if the bulk is on the positive side.
    let nmin = Infinity, nmax = -Infinity;
    for (const q of all) {
      const t = q.x * nx + q.y * ny;
      if (t < nmin) nmin = t;
      if (t > nmax) nmax = t;
    }
    const midT = ((p1.x + p2.x) / 2) * nx + ((p1.y + p2.y) / 2) * ny;
    const offset = midT - nmin < nmax - midT ? nmin - midT - off : nmax - midT + off;
    const a = { x: p1.x + nx * offset, y: p1.y + ny * offset };
    const c = { x: p2.x + nx * offset, y: p2.y + ny * offset };
    // Keep the grips in reach without changing the angle of the width line.
    const margin = 8;
    const scale = Math.min(1,
      Math.max(0, w - 2 * margin) / Math.max(1, Math.abs(c.x - a.x)),
      Math.max(0, h - 2 * margin) / Math.max(1, Math.abs(c.y - a.y)));
    const hx = (c.x - a.x) * scale / 2, hy = (c.y - a.y) * scale / 2;
    const centre = (mid, size, inset) => Math.max(inset, Math.min(size - inset, mid));
    const mx = centre((a.x + c.x) / 2, w, margin + Math.abs(hx));
    const my = centre((a.y + c.y) / 2, h, margin + Math.abs(hy));
    return { a: { x: mx - hx, y: my - hy }, c: { x: mx + hx, y: my + hy } };
  }

  let lastGuide = null;

  function drawOverlay() {
    const scene = view.getScene();
    const { azimuth, elevation, zoom, panX, panY } = view.camera();
    const { dpr, cssW, cssH } = resizeOverlay();
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ov.width, ov.height);
    lastGuide = guideScreen(cssW, cssH);
    dimHit.length = 0;   // rebuilt every frame; it is only read on a click
    if (!lastGuide || !info) return;
    const { bl, br, tl } = lastGuide;
    // Two ends of the width edge. Drawn as an L of dimension lines outside the
    // silhouette so the reading never covers the piece.
    // Ink has to read on both themes. On the light stage the mid-grey that works
    // on the dark one is a 2.5:1 whisper, so pick a darker grey there.
    const theme = document.documentElement.dataset.theme;
    const ink = theme === "light" ? "rgba(96,102,112,.98)" : "rgba(150,156,166,.95)";
    const halo = theme === "light" ? "rgba(255,255,255,.75)" : "rgba(15,17,22,.55)";
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.lineWidth = 1.25;
    octx.strokeStyle = ink;
    octx.fillStyle = ink;
    octx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    octx.textBaseline = "middle";

    const compact = cssW < 540;
    ov.parentElement.classList.toggle("compact-dimensions", compact);
    if (compact) octx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    function dimension(axis, value, x, y) {
      let text = value.toFixed(1) + " mm";
      if (compact) {
        const { column, label } = DIMENSIONS[axis];
        x = cssW / 2 + column * Math.min(cssW / 3, 112);
        y = 22;
        text = label + " " + text;
      }
      dimHit.push({ axis, ...chip(octx, x, y, text, dpr) });
    }

    const off = 18;   // clearance beyond the projected silhouette
    // ---- width
    const W = dimLine(lastGuide, off);
    lastGuide.widthLine = W;
    // While dragging, the width line ITSELF is the thing being dragged: stretch it
    // about its midpoint to the size the pointer is asking for, and label it with
    // that size. The geometry under it is one build behind on purpose — a rebuild
    // per pointer move costs three solve builds a frame (see moveSizeDrag).
    let wa = W.a, wc = W.c, wLabel = info.plateW;
    if (sizeDragging && sizeDragging.value) {
      const k = sizeDragging.value / sizeDragging.startW;
      const mx2 = (W.a.x + W.c.x) / 2, my2 = (W.a.y + W.c.y) / 2;
      wa = { x: mx2 + (W.a.x - mx2) * k, y: my2 + (W.a.y - my2) * k };
      wc = { x: mx2 + (W.c.x - mx2) * k, y: my2 + (W.c.y - my2) * k };
      wLabel = sizeDragging.value;
    }
    // ---- the footprint outline.
    // Drawn as a closed rectangle on the bottom face, and stretched along with the
    // width line during a drag. The width line shows one axis; without the
    // rectangle you cannot tell whether the depth grew too, which is the whole
    // question when scaling a 2D-ish part uniformly.
    const k = sizeDragging && sizeDragging.value ? sizeDragging.value / sizeDragging.startW : 1;
    const qm = quadMid(lastGuide.quad);
    const quad = lastGuide.quad.map((p) => ({
      x: qm.x + (p.x - qm.x) * k,
      y: qm.y + (p.y - qm.y) * k,
    }));
    octx.save();
    octx.setLineDash([5, 4]);
    octx.strokeStyle = halo; octx.lineWidth = 2.5;
    outlineQuad(octx, quad);
    octx.strokeStyle = ink; octx.lineWidth = 1;
    outlineQuad(octx, quad);
    octx.restore();

    lineDashed(octx, wa, wc, halo, 2.5);
    lineDashed(octx, wa, wc, ink, 1);
    tick(octx, bl, wa, ink); tick(octx, br, wc, ink);
    dimension("w", wLabel, (wa.x + wc.x) / 2, (wa.y + wc.y) / 2);

    // ---- depth (the other footprint axis)
    //
    // Placed by hand instead of through `dimLine`, for the same reason as the
    // thickness bar: `dimLine` aims a full-length line at the far corner of the
    // canvas when it has to clear the whole silhouette, which for this short edge
    // produced a diagonal from (3246, -7529) — off-canvas in both axes.
    const D = (() => {
      const p1 = lastGuide.dl, p2 = lastGuide.dtl;
      const dx = p2.x - p1.x, dy = p2.y - p1.y;
      const L = Math.hypot(dx, dy) || 1;
      let nx = -dy / L, ny = dx / L;
      const cm = quadMid(lastGuide.quad);
      if ((cm.x - p1.x) * nx + (cm.y - p1.y) * ny > 0) { nx = -nx; ny = -ny; }
      // Clear the quad's own extent along the normal, then step out.
      let farD = -Infinity;
      for (const q of lastGuide.quad) {
        const t = q.x * nx + q.y * ny;
        if (t > farD) farD = t;
      }
      const d = farD - Math.max(p1.x * nx + p1.y * ny, p2.x * nx + p2.y * ny) + off;
      return { a: { x: p1.x + nx * d, y: p1.y + ny * d },
               c: { x: p2.x + nx * d, y: p2.y + ny * d } };
    })();
    lineDashed(octx, D.a, D.c, halo, 2.5);
    lineDashed(octx, D.a, D.c, ink, 1);
    tick(octx, lastGuide.dl, D.a, ink); tick(octx, lastGuide.dtl, D.c, ink);
    // Depth follows the same factor as the width: a uniform scale changes both,
    // and showing the old number next to a stretched rectangle would be a lie.
    const hLabel = sizeDragging && sizeDragging.value
      ? info.plateH * k
      : info.plateH;
    dimension("h", hLabel, (D.a.x + D.c.x) / 2, (D.a.y + D.c.y) / 2);

    // ---- the keyring hole: the one dimension the scale does NOT move
    // It is labelled because it is the number that has to match a real object (the
    // split ring), and it is the one thing a proportional drag leaves alone — an
    // unlabelled constant inside a scaling design is the kind of silent exception
    // that produces a keychain no ring fits through.
    if (info.hole) {
      const h = info.hole;
      const cpr = screenGuide(scene, [[h.cx, h.cy, scene.bounds.hi2]], {
        width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
        fitUnits: lastGuide.fitUnits,
      });
      if (cpr.ok) {
        const c0 = cpr.pts[0];
        const edge = screenGuide(scene, [[h.cx + h.dia / 2, h.cy, scene.bounds.hi2]], {
          width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
          fitUnits: lastGuide.fitUnits,
        }).pts[0];
        const rad = Math.hypot(edge.x - c0.x, edge.y - c0.y);
        octx.save();
        octx.setLineDash([3, 3]);
        octx.strokeStyle = ink; octx.lineWidth = 1;
        octx.beginPath(); octx.arc(c0.x, c0.y, rad, 0, Math.PI * 2); octx.stroke();
        octx.restore();
        // label placed just above the hole, so it never collides with the width line

        // Say that the hole stays put, but put it in the chip: a caption below the
        // circle lands on the red plate and is unreadable there.
        // The hole is the one number constrained by something OUTSIDE the print, so
        // say which way it is going: pinned at a fixed diameter, or scaling with
        // everything else.
        const held = !cfg.scaleHole;
        const scaled = Math.abs(info.objScale - 1) > 0.05;
        if (held) chip(octx, c0.x, c0.y - rad - 13, `hole ${h.dia.toFixed(1)} · fixed`, dpr, true);
        else if (scaled) chip(octx, c0.x, c0.y - rad - 13, `hole ${h.dia.toFixed(1)} · scaled`, dpr);
      }
    }

    if (view.fitPinned && !sizeDragging) {
      let ax = 0, ay = 0;
      for (const q of lastGuide.all) {
        const dx = Math.abs(q.x - lastGuide.w / 2), dy = Math.abs(q.y - lastGuide.h / 2);
        if (dx > ax) ax = dx;
        if (dy > ay) ay = dy;
      }
      if (Math.max(ax / (lastGuide.w / 2), ay / (lastGuide.h / 2)) > 0.95) {
        note(octx, cssW / 2, compact ? cssH - 18 : (W.a.y + W.c.y) / 2 - 26,
          "Zoom out to see the full design", dpr);
      }
    }

    // ---- thickness, as a short bar beside the near-left vertical edge.
    //
    // Drawn by hand rather than through `dimLine`: `dimLine` pushes a line clear
    // of the WHOLE silhouette, which for a 3.8 mm edge means landing hundreds of
    // pixels away (measured at x = 3773 for a canvas 1196 px wide). A thickness
    // bar only has to clear its own edge.
    {
      const th = sizeDragging && sizeDragging.value ? info.maxZ * k : info.maxZ;
      const corner = lastGuide.world[0];   // world-space top corner (lo0, lo1, hi2)
      const base = screenGuide(scene, [[corner[0], corner[1], scene.bounds.lo2]], {
        width: lastGuide.w, height: lastGuide.h, azimuth, elevation, zoom, panX, panY,
        fitUnits: lastGuide.fitUnits,
      });
      if (base.ok) {
        const lo = base.pts[0];
        const hi = lastGuide.quad[0];
        const dx = hi.x - lo.x, dy = hi.y - lo.y;
        const L = Math.hypot(dx, dy) || 1;
        if (compact) {
          dimension("z", th);
        } else if (L > 5) {
          // outward = away from the projected centre of the footprint
          const cm = quadMid(lastGuide.quad);
          let nx = -dy / L, ny = dx / L;
          if ((cm.x - lo.x) * nx + (cm.y - lo.y) * ny > 0) { nx = -nx; ny = -ny; }
          const d = 16;
          const a = { x: lo.x + nx * d, y: lo.y + ny * d };
          const c = { x: hi.x + nx * d, y: hi.y + ny * d };
          lineDashed(octx, a, c, halo, 2.5);
          lineDashed(octx, a, c, ink, 1);
          tick(octx, lo, a, ink); tick(octx, hi, c, ink);
          dimension("z", th, c.x + nx * 34, c.y + ny * 34);
        }
      }
    }

    // ---- resize grips at both ends of the width line
    for (const p of [wa, wc]) grip(octx, p, ink, sizeDragging ? 1 : 0.85);

    // Test hook: the chips a double-click can open, in client coordinates. The
    // chips and the click handler can only be verified together if a harness can
    // ask where they ended up.
    window.__kgChips = () => {
      const r = cv.getBoundingClientRect();
      return dimHit.map((d) => ({ axis: d.axis, x: Math.round(r.left + d.x), y: Math.round(r.top + d.y) }));
    };

    // Test hook: the grips and the overlay that draws them can only be verified
    // together if a harness can ask where they ended up.
    window.__kgGrip = () => {
      const r = cv.getBoundingClientRect();
      return [wa, wc].map((p) => ({ x: Math.round(r.left + p.x), y: Math.round(r.top + p.y) }));
    };
  }

  function quadMid(q) {
    return { x: q.reduce((a, p) => a + p.x, 0) / q.length,
             y: q.reduce((a, p) => a + p.y, 0) / q.length };
  }

  function outlineQuad(ctx, q) {
    ctx.beginPath();
    ctx.moveTo(q[0].x, q[0].y);
    for (let i = 1; i < q.length; i++) ctx.lineTo(q[i].x, q[i].y);
    ctx.closePath();
    ctx.stroke();
  }

  function note(ctx, x, y, text, dpr) {
    ctx.save();
    ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
    const w = ctx.measureText(text).width + 14;
    const bx = Math.min(Math.max(x, w / 2 + 4), ctx.canvas.width / dpr - w / 2 - 4);
    const by = Math.min(Math.max(y, 14), ctx.canvas.height / dpr - 14);
    ctx.fillStyle = "rgba(15,17,22,.86)";
    roundRect(ctx, bx - w / 2, by - 11, w, 22, 6); ctx.fill();
    ctx.strokeStyle = "rgba(138,143,152,.45)"; ctx.lineWidth = 1;
    roundRect(ctx, bx - w / 2, by - 11, w, 22, 6); ctx.stroke();
    ctx.fillStyle = "#e8eaee";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, bx, by + 1);
    ctx.restore();
  }

  function lineDashed(ctx, p, q, style, w) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = style; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    ctx.restore();
  }

  function tick(ctx, from, to, ink) {
    // short connector from the silhouette to the dimension line
    ctx.save();
    ctx.strokeStyle = ink; ctx.lineWidth = 1;
    const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy) || 1;
    ctx.beginPath();
    ctx.moveTo(from.x + (dx / L) * 3, from.y + (dy / L) * 3);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

  function chip(ctx, x, y, text, dpr, accent = false) {
    const w = ctx.measureText(text).width + 10;
    const h = 16;
    const margin = w / 2 + 4;
    x = Math.max(margin, Math.min(ctx.canvas.width / dpr - margin, x));
    y = Math.max(12, Math.min(ctx.canvas.height / dpr - 12, y));
    ctx.save();
    ctx.fillStyle = accent ? "rgba(38,52,84,.92)" : "rgba(15,17,22,.82)";
    roundRect(ctx, x - w / 2, y - h / 2, w, h, 4);
    ctx.fill();
    ctx.strokeStyle = accent ? "rgba(120,158,235,.75)" : "rgba(138,143,152,.5)"; ctx.lineWidth = 1;
    roundRect(ctx, x - w / 2, y - h / 2, w, h, 4);
    ctx.stroke();
    ctx.fillStyle = "#e8eaee";
    ctx.textAlign = "center";
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
    return { x, y, halfWidth: w / 2 };
  }

  function grip(ctx, p, ink, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15,17,22,.9)"; ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = 1.5; ctx.stroke();
    // three dots, so the grip reads as "grab and drag" rather than a dot
    ctx.fillStyle = ink;
    for (const d of [-2.4, 0, 2.4]) {
      ctx.beginPath(); ctx.arc(p.x + d, p.y, 0.75, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---- drag the width ------------------------------------------------------ */

  let sizeDragging = null;
  const GRIP_HIT_CSS = 14;

  function gripAt(clientX, clientY) {
    if (!lastGuide || !info) return null;
    const r = cv.getBoundingClientRect();
    const { a, c } = lastGuide.widthLine;
    const distance = p => Math.hypot(p.x + r.left - clientX, p.y + r.top - clientY);
    const left = distance(a), right = distance(c);
    if (Math.min(left, right) > GRIP_HIT_CSS) return null;
    return left < right ? -1 : 1;
  }

  function beginSizeDrag(e, direction) {
    const { a, c } = lastGuide.widthLine;
    const dx = c.x - a.x, dy = c.y - a.y;
    const startW = info.plateW;
    // Both ends move about the centre, so one pixel at a grip changes the span by two.
    const factor = direction * 2 * startW / Math.max(1, dx * dx + dy * dy);
    sizeDragging = {
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      mmX: dx * factor, mmY: dy * factor, startW, value: startW,
    };
    cv.setPointerCapture(e.pointerId);
    cv.classList.add("pinch");
  }

  function moveSizeDrag(e) {
    const d = sizeDragging;
    if (e.pointerId !== d.pointerId) return;
    const value = d.startW + (e.clientX - d.startX) * d.mmX + (e.clientY - d.startY) * d.mmY;
    d.value = Math.max(6, Math.min(300, Math.round(value * 10) / 10));
    drawOverlay();
  }

  function endSizeDrag(e) {
    const d = sizeDragging;
    if (e.pointerId !== d.pointerId) return;
    sizeDragging = null;
    cv.classList.remove("pinch");
    if (e.type === "pointerup" && Math.abs(d.value - d.startW) > 0.05) {
      cfg.scaleMode = "object";
      setTarget("w", d.value);
    } else {
      drawOverlay();
    }
  }
  let info;
  return next => {
    info = next;
    if (!info) drawOverlay();
  };
}
