/* viewport.js — the stage, its camera and the gestures that move it.
 *
 * One controller per canvas. It owns the camera, the gesture state, the
 * resolution policy and the render loop. It does NOT know what the stage is
 * for: the host hands it a prepared scene and, when it has one, an overlay
 * painter. That is what lets the editor and a plain designer share the same
 * orbit, pan, pinch, wheel and reset without either carrying the other's UI.
 *
 * Camera state lives here for the same reason: the editor's dimension overlay
 * reads the same angles the renderer used, so there is one source of truth.
 *
 *   const view = createViewport({ canvas });   // or <Viewport /> in Svelte
 *   view.setScene(prepareScene(parts));
 *   view.camera();                             // { azimuth, elevation, zoom, panX, panY }
 *   view.resetCamera();                        // double-click does this too
 *
 * Performance model, unchanged from the editor it came from:
 *   • rendering is idle-driven — requestAnimationFrame only paints when
 *     something actually changed, and during drags it drops the backing store
 *     to a measured pixel budget.
 *   • one paint per settled move, then a sharp repaint after the gesture ends.
 */
import { autoFit, renderPreview, screenGuide } from "../core.js";

/** The view a double-click returns to, and the one a reset restores. */
export const HOME = Object.freeze({ azimuth: 20, elevation: 26, zoom: 1, panX: 0, panY: 0 });

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 6;
const ORBIT_X = 0.4;      // degrees per CSS px, measured against the renderer
const ORBIT_Y = 0.3;
const PIN_BACKOFF = 1.0;

const REST_PIXELS = 2.6e6;
const MAX_DPR = 1.5;
const MIN_MOVE_PIXELS = 240e3;
const MAX_MOVE_PIXELS = 1.6e6;

/** One controller per canvas, so a host that boots after Svelte can find it. */
const views = new WeakMap();
export const viewportFor = (canvas) => (canvas ? views.get(canvas) || null : null);

export function createViewport({
  canvas,
  overlay = null,
  scene = null,
  hooks = {},
} = {}) {
  if (!canvas) throw new Error("createViewport: a canvas is required");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  let current = hooks;
  let prepared = scene;

  let azimuth = HOME.azimuth;
  let elevation = HOME.elevation;
  let zoom = HOME.zoom;
  let panX = HOME.panX;
  let panY = HOME.panY;

  /* ---- scale pinning ---------------------------------------------------
   *
   * The renderer re-fits the model to the viewport every frame. That is right
   * for orbiting, but it also CANCELS a resize: make the piece 30% wider and
   * the auto-fit shrinks by 30%, so the model looks identical. Pinning the
   * scale makes a resize look like a resize.
   *
   * `fitRef` is the auto-fit at the moment the pin was taken; the renderer gets
   * `fitUnits = fitRef / autoFitNow`, which multiplies out to a constant
   * px-per-mm. It is released whenever the framing should re-fit: a preset, a
   * reset, or a change of TEXT/FONT that is not a resize.
   */
  let fitRef = 1;
  let fitPinned = false;

  /** The auto-fit the renderer would use right now, in CSS pixels. */
  function autoFitNow() {
    if (!prepared) return 1;
    const r = canvas.getBoundingClientRect();
    return autoFit(prepared, Math.max(1, r.width), Math.max(1, r.height), elevation) * zoom;
  }

  /**
   * Take the camera's scale reference, so size changes are visible as size
   * changes. Pinned ONCE per run of size edits, not on every edit: re-pinning
   * each time compares a size to the one immediately before it, which holds the
   * pixel size constant across a whole drag.
   */
  function pinFit(force = false) {
    if (fitPinned && !force) return;
    fitRef = autoFitNow() * PIN_BACKOFF;
    fitPinned = true;
  }

  /**
   * How much the scale may be multiplied before the piece leaves the canvas.
   * Measured from the real projected hull, recomputed for the CURRENT scene
   * every time: a cap measured at the size a gesture started from goes stale as
   * the piece grows.
   */
  function measureFitCap() {
    if (!prepared) return 1.2;
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    const g = screenGuide(prepared, [], {
      width: w, height: h, azimuth, elevation, zoom, panX, panY, fitUnits: 1,
    });
    if (!g.ok || !g.hull.length) return 1.2;
    let ax = 0, ay = 0;
    for (const q of g.hull) {
      const dx = Math.abs(q.x - w / 2), dy = Math.abs(q.y - h / 2);
      if (dx > ax) ax = dx;
      if (dy > ay) ay = dy;
    }
    const frac = Math.max(ax / (w / 2), ay / (h / 2));
    return frac > 0.02 ? Math.max(1, 0.985 / frac) : 1.2;
  }

  /**
   * The multiplier that turns the renderer's auto-fit into a pinned scale.
   * `fit = autoFit * zoom * fitUnits`, so `fitRef / autoFit` is exactly "how
   * much bigger than its framed size should this appear".
   */
  function fitUnitsFor(w, h) {
    if (!fitPinned || !prepared) return 1;
    const auto = autoFit(prepared, w, h, elevation);
    if (!(auto > 0)) return 1;
    // `fitRef` is CSS px per mm; the renderer works in canvas (backing-store)
    // pixels, so the ratio has to cross spaces here.
    const r = canvas.getBoundingClientRect();
    const pxRatio = Math.max(1, r.width) > 0 ? w / Math.max(1, r.width) : 1;
    return Math.min((fitRef * pxRatio) / auto, measureFitCap());
  }

  function releaseFit() {
    fitPinned = false;
    fitRef = 1;
  }

  /* ---- backdrop --------------------------------------------------------
   *
   * The stage is painted by our own rasteriser, so it cannot inherit CSS
   * colours. The theme keeps them in `--stage` / `--shadow` on the document,
   * which is the one place both apps already agree on.
   */
  let bg = "#0f1116";
  let shadow = 0.45;

  function readThemeTokens() {
    if (typeof getComputedStyle !== "function") return;
    try {
      const cs = getComputedStyle(document.documentElement);
      bg = (cs.getPropertyValue("--stage") || "#0f1116").trim();
      const sh = parseFloat(cs.getPropertyValue("--shadow"));
      shadow = Number.isFinite(sh) ? sh : 0.45;
    } catch { /* no document (SSR, tests) */ }
    invalidate();
  }

  function setBackdrop({ bg: nextBg, shadow: nextShadow } = {}) {
    if (nextBg != null) bg = nextBg;
    if (Number.isFinite(nextShadow)) shadow = nextShadow;
    invalidate();
  }

  /* ---- camera ---------------------------------------------------------- */

  const camera = () => ({ azimuth, elevation, zoom, panX, panY });

  function setCamera(next = {}, { notify = true } = {}) {
    if (Number.isFinite(next.azimuth)) azimuth = next.azimuth;
    if (Number.isFinite(next.elevation)) elevation = Math.max(-30, Math.min(90, next.elevation));
    if (Number.isFinite(next.zoom)) zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next.zoom));
    if (Number.isFinite(next.panX)) panX = next.panX;
    if (Number.isFinite(next.panY)) panY = next.panY;
    invalidate();
    if (notify) current.onCameraChange?.(camera());
  }

  /** Double-click, a reset button, or a view preset: back to the shipped angle. */
  function resetCamera() {
    azimuth = HOME.azimuth; elevation = HOME.elevation; zoom = HOME.zoom;
    panX = HOME.panX; panY = HOME.panY;
    releaseFit();
    invalidate();
    current.onCameraChange?.(camera());
  }

  /* ---- dirty + resolution policy ---------------------------------------
   *
   * Cost is proportional to pixels, and every frame is a software rasteriser.
   * While the camera is moving the backing store drops to a pixel budget; the
   * CSS stretches it, so the model still tracks the pointer exactly, just
   * slightly soft. ~250 ms after the last movement it repaints once at full
   * resolution.
   */
  let dirty = true;
  let quality = 1;
  let movePixels = 520e3;
  let workEma = 8;
  let settleTimer = null;

  function invalidate() {
    dirty = true;
  }

  function adaptMoveBudget(workMs) {
    if (quality >= 1) return;                 // only while moving
    workEma += (workMs - workEma) * 0.3;
    // Aim the raster at ~12 ms of a 16.7 ms frame; the plate is fill-bound, so
    // the pixel budget is the only dial that matters.
    if (workEma > 13.5) movePixels = Math.max(MIN_MOVE_PIXELS, movePixels * 0.9);
    else if (workEma < 11) movePixels = Math.min(MAX_MOVE_PIXELS, movePixels * 1.06);
  }

  function noteMovement() {
    // ALWAYS mark the frame dirty: the caller just changed the camera or the
    // model, so this is the only place that knows a repaint is owed.
    quality = 0.5;   // any value < 1 selects the MOVE_PIXELS budget
    dirty = true;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, 250);
  }

  function settle() {
    // Never sharpen while the interaction is still live: a stall in the middle
    // of a drag is precisely what reads as "lagging".
    if (dragging) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(settle, 250);
      return;
    }
    if (quality !== 1) { quality = 1; dirty = true; }
  }

  function resizeCanvas() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    // `quality` only SELECTS a budget — it must not also scale the cap, or the
    // two multiply and the drag path lands at a quarter of the intended pixels.
    const cap = Math.min(devicePixelRatio || 1, MAX_DPR);
    const budget = quality < 1 ? movePixels : REST_PIXELS;
    const byBudget = Math.sqrt(budget / (r.width * r.height));
    const scale = Math.min(cap, Math.max(0.25, byBudget));
    const w = Math.max(240, Math.round(r.width * scale));
    const h = Math.max(180, Math.round(r.height * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      dirty = true;
    }
  }

  /* ---- gestures -------------------------------------------------------- */

  let dragging = false, panning = false, lastX = 0, lastY = 0;
  let sharpeningTimer = null;
  const touchPts = new Map();
  let pinch = null;   // { dist, cx, cy } from the previous frame of the gesture

  const interact = () => current.onInteract?.();
  const changed = () => {
    noteMovement();
    current.onCameraChange?.(camera());
  };

  function pinchState() {
    const [a, b] = [...touchPts.values()];
    return {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2,
    };
  }

  function beginPinch() {
    // Cancel whatever the first finger had already started; the two-finger
    // gesture owns the camera from here.
    dragging = false; panning = false;
    canvas.classList.remove("drag", "pan");
    pinch = pinchState();
    workEma = 8;
  }

  function movePinch() {
    const now = pinchState();
    if (!pinch) { pinch = now; return; }
    // Zoom by the ratio of finger separation, pan by the midpoint travel. Both
    // at once: a pinch almost always drifts, and zoom alone makes the model
    // slide out from under the fingers doing it.
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (now.dist / pinch.dist)));
    panX += (now.cx - pinch.cx) / Math.max(1, canvas.clientWidth);
    panY -= (now.cy - pinch.cy) / Math.max(1, canvas.clientHeight);
    pinch = now;
    changed();
  }

  function onPointerDown(e) {
    // A grip or other overlay control wins over the camera when the host says
    // so: it is a small target the user aimed at deliberately, and orbiting when
    // you meant to resize is the worse mistake.
    if (current.onPointerDown?.(e, { touches: touchPts.size })) return;
    // Touch: a second finger turns the gesture into pan + pinch. Tracked here so
    // the first finger's orbit can be cancelled before it moves anything.
    if (e.pointerType === "touch") {
      touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPts.size === 2) {
        beginPinch();
        interact();
        return;
      }
    }
    // Right button (2) or middle (1) pans. Left (0) orbits — the behaviour
    // people already have in their fingers.
    panning = e.button === 2 || e.button === 1;
    dragging = !panning;
    lastX = e.clientX; lastY = e.clientY;
    canvas.classList.add(panning ? "pan" : "drag");
    canvas.setPointerCapture(e.pointerId);
    workEma = 8;              // a fresh drag starts from a neutral estimate
    interact();
  }

  function onPointerUp(e) {
    if (e.pointerType === "touch") {
      touchPts.delete(e.pointerId);
      // Lifting one finger ends the pinch. The finger still down does NOT start
      // orbiting: the model would jump by however far that finger travelled
      // during the pinch, which reads as a glitch rather than a gesture.
      if (pinch && touchPts.size < 2) { pinch = null; dragging = false; canvas.classList.remove("drag"); }
    }
    if (current.onPointerUp?.(e)) return;
    dragging = false; panning = false;
    canvas.classList.remove("drag", "pan");
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    sharpeningTimer = setTimeout(() => { if (quality !== 1) { quality = 1; dirty = true; } }, 90);
  }

  function onPointerCancel(e) {
    if (e && e.pointerType === "touch") { touchPts.delete(e.pointerId); pinch = null; }
    if (current.onPointerCancel?.(e)) return;
    dragging = false; panning = false;
    canvas.classList.remove("drag", "pan", "pinch");
  }

  function onPointerMove(e) {
    if (e.pointerType === "touch" && touchPts.has(e.pointerId)) {
      touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touchPts.size >= 2) { movePinch(); return; }
    }
    if (current.onPointerMove?.(e)) return;
    if (!dragging && !panning) {
      // hover feedback on overlay grips, so they are discoverable before a click
      canvas.classList.toggle("pinch", !!current.onHover?.(e));
    }
    if (panning) {
      // The model follows the pointer. Signs were measured, not assumed: +panX
      // moves the piece RIGHT, +panY moves it UP.
      panX += (e.clientX - lastX) / Math.max(1, canvas.clientWidth);
      panY -= (e.clientY - lastY) / Math.max(1, canvas.clientHeight);
      lastX = e.clientX; lastY = e.clientY;
      changed();
      return;
    }
    if (!dragging) return;
    // Both axes are subtractive: the model follows the pointer. `right =
    // [cos az, sin az, 0]`, so increasing azimuth swings world +X toward the
    // camera axis and a point on the right of the model slides left on screen —
    // the opposite of the drag. Vertical reads correctly because the renderer
    // flips Y. Signs measured against the projection, not guessed.
    azimuth -= (e.clientX - lastX) * ORBIT_X;
    elevation = Math.max(-30, Math.min(90, elevation + (e.clientY - lastY) * ORBIT_Y));
    lastX = e.clientX; lastY = e.clientY;
    changed();
  }

  function onWheel(e) {
    e.preventDefault();
    interact();
    // Shift+wheel pans for trackpad users, who have no right button; the deltaY
    // also carries the horizontal axis on a trackpad's two-finger scroll.
    if (e.shiftKey) {
      // Scrolling is not dragging: wheel-down moves the CONTENT up, so these
      // signs are the opposite of the pointer-drag ones.
      const dX = e.deltaX || e.deltaZ || 0;
      panX -= dX / Math.max(1, canvas.clientWidth);
      panY += e.deltaY / Math.max(1, canvas.clientHeight);
    } else {
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
    }
    changed();
  }

  function onDoubleClick(e) {
    // A host may claim the double-click (the editor opens a dimension chip);
    // empty stage resets the view.
    if (current.onDoubleClick?.(e)) return;
    resetCamera();
  }

  const preventMenu = (e) => e.preventDefault();

  canvas.addEventListener("contextmenu", preventMenu);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("dblclick", onDoubleClick);

  /* ---- render loop ----------------------------------------------------- */

  let rafId = 0;

  function frame() {
    rafId = requestAnimationFrame(frame);
    resizeCanvas();
    if (!dirty || !prepared) return;
    dirty = false;
    const t0 = performance.now();
    renderPreview(ctx, prepared, {
      width: canvas.width, height: canvas.height,
      azimuth, elevation, zoom, panX, panY,
      // Pinned scale: divide the reference by the auto-fit the renderer will
      // apply, so `fit * fitUnits` is the reference px-per-mm.
      fitUnits: fitUnitsFor(canvas.width, canvas.height),
      bg, shadow,
    });
    adaptMoveBudget(performance.now() - t0);
    current.onRender?.(controller);
  }
  readThemeTokens();
  rafId = requestAnimationFrame(frame);

  const controller = {
    canvas,
    overlay,
    /** Swap the prepared scene; the host prepares it once per build. */
    setScene(next) {
      prepared = next || null;
      if (!prepared) ctx.clearRect(0, 0, canvas.width, canvas.height);
      invalidate();
    },
    getScene: () => prepared,
    /** Replace (or extend) the host hooks after construction. */
    setHooks(next = {}) {
      current = { ...current, ...next };
      return controller;
    },
    camera,
    setCamera,
    resetCamera,
    pinFit,
    releaseFit,
    autoFitNow,
    fitUnitsFor,
    invalidate,
    noteMovement,
    readThemeTokens,
    setBackdrop,
    resize: resizeCanvas,
    get fitPinned() { return fitPinned; },
    get touchCount() { return touchPts.size; },
    destroy() {
      cancelAnimationFrame(rafId);
      clearTimeout(settleTimer);
      clearTimeout(sharpeningTimer);
      canvas.removeEventListener("contextmenu", preventMenu);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.classList.remove("drag", "pan", "pinch");
      if (views.get(canvas) === controller) views.delete(canvas);
    },
  };
  views.set(canvas, controller);
  return controller;
}
