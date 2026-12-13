import { buildModel, prepareScene, printBounds, hasEmoji, hasIcons, iconSlots, PLACEHOLDER_TEXT } from "../core.js";
import { writable } from 'svelte/store';
import { meshParts } from "../designer/model.ts";
import { persistCfg } from "../config.js";
import { emojiFont, loadEmoji, loadFont, resizeFonts } from "./fonts.js";
import { createDetailAdvice } from './detailAdvice.js';
import { loadNozzle } from './print.js';
import { setExport, reportError } from "./files.js";
import { cfg, picker } from "./panel.svelte.js";
const $ = (id) => document.getElementById(id);

export const detailNotice = writable(null);
export const printModel = writable({ status: 'building' });

export function syncSizeControls() {
  $("scaleholerow")?.classList.toggle("off", !(cfg.targetWidth > 0 || cfg.targetH > 0 || cfg.targetZ > 0 || Math.abs(cfg.scale - 1) > 1e-6));
}

function updateLegend(parts3d, emptyModel) {
  const wrap = $("legend");
  if (!wrap) return;
  // An empty text field builds a PLACEHOLDER model, so the parts still exist
  // and the legend used to keep advertising filaments for something the bar
  // simultaneously called "no text yet". Hide the whole chip when there is
  // nothing to describe: the plate behind it is empty.
  if (!parts3d.length || emptyModel) { wrap.style.display = "none"; wrap.innerHTML = ""; return; }
  wrap.style.display = "";
  // Group by colour rather than by part: in engraved mode the plate is split
  // into base + rim, and both are the same filament. One legend entry per
  // filament — the same rule the 3MF use for its extruder slots.
  const roles = {
    base: "plate", plate_top: "plate", text: "text", text_inlay: "text",
    inlay: "text", icon: "icon", icon_inlay: "icon",
  };
  const seen = new Map();
  for (const p of parts3d) {
    const role = roles[p.name];
    if (!role) continue;
    const key = role + p.color;
    if (!seen.has(key)) seen.set(key, { role, color: p.color });
  }
  wrap.innerHTML = [...seen.values()]
    .map((e) => `<span><i style="background:${e.color}"></i>${e.role}</span>`)
    .join("");
}

function updateWarnings(model, affected = []) {
  // Keep the legacy stroke probe for other parts, without warning twice for
  // one extrusion once its area-based estimate is available.
  const warn = model.warnings.filter(w => !affected.some(role => model.thin[role] === w));
  const nWarn = warn.length;
  const wb = $("warnbox");
  const notes = model.notes || [];
  if (nWarn || notes.length) {
    wb.style.display = "block";
    // Neutral when everything in the box is just information; amber only when
    // something will actually print wrong.
    wb.classList.toggle("calm", !nWarn);
    wb.replaceChildren();
    for (const [index, message] of [...warn, ...notes].entries()) {
      const line = document.createElement("div");
      const note = index >= nWarn;
      if (note) line.className = "note";
      line.textContent = note ? message : "⚠️ " + message;
      wb.append(line);
    }
  } else {
    wb.style.display = "none";
  }
}

export function createPreview(view, setDimensions) {
  const cv = view.canvas;
  let lastShapeKey = "";
  let revision = 0;
  let width;
  let buildTimer = null;
  let lastBuildAt = 0;
  let lastBuildMs = 200;       // measured, used to size the drag interval
  const DRAG_INTERVAL_MIN = 130;
  let lastModel, affected;
  const details = createDetailAdvice(cfg, () => {
    picker.size = null;
    view.releaseFit();
    scheduleBuild(false, 0);
  }, notice => {
    affected = notice?.affected;
    if (affected && lastModel) updateWarnings(lastModel, affected);
    detailNotice.set(notice);
  }, loadNozzle, resizeFonts);

  function scheduleBuild(during = false, delay = null, resize = false) {
    const id = ++revision;
    details.invalidate();
    setExport(null);
    printModel.set({ status: 'building' });
    clearTimeout(buildTimer);
    const dragGap = Math.max(DRAG_INTERVAL_MIN, Math.round(lastBuildMs * 1.4));
    const gap = delay ?? (during ? dragGap : 40);
    const wait = Math.max(0, gap - (performance.now() - lastBuildAt));
    buildTimer = setTimeout(() => doBuild(id, during, resize), wait);
  }

  async function doBuild(id, fast, resize) {
    lastBuildAt = performance.now();
    cv.classList.add("busy");
    const t0 = performance.now();
    // A change of TEXT or FONT changes the silhouette, and a pinned scale would
    // then crop the new text or leave it tiny in the middle. Only resizing keeps
    // the pin (dragging a grip re-pins it anyway).
    const shapeKey = JSON.stringify([cfg.text, cfg.font, iconSlots(cfg), cfg.mode,
      cfg.ring, cfg.ringStyle, cfg.ringSide, cfg.magnet]);
    if (!fast && shapeKey !== lastShapeKey) {
      lastShapeKey = shapeKey;
      if (!resize) view.releaseFit();
    }
    try {
      const font = await loadFont(cfg.font);
      if (id !== revision) return;
      if (!emojiFont && (hasEmoji(cfg.text) || hasIcons(cfg))) await loadEmoji();
      if (id !== revision) return;
      // An empty text field is a normal state while the user is retyping, not an
      // error. Freezing the previous model was worse than useless: "Generate 3MF"
      // would then export geometry that is not what the panel describes.
      const hasText = !!(cfg.text ?? "").trim();
      const model = hasText
        ? buildModel(cfg, font, { fast, emojiFont })
        : buildModel({ ...cfg, text: PLACEHOLDER_TEXT }, font, { fast, emojiFont });
      const emptyModel = !hasText;
      const parts3d = meshParts(model);
      const scene = prepareScene(parts3d);
      view.setScene(scene);
      // test hooks: let a harness re-render the live scene at arbitrary angles
      window.__kgScene = scene;
      window.__kgParts = parts3d;
      window.__kgFonts = { font, emojiFont };
      width = hasText ? model.info.plateW : undefined;
      setDimensions(hasText ? model.info : null);
      const ms = Math.round(performance.now() - t0);
      lastBuildMs = ms;
      syncSizeControls();
      const scaled = Math.abs((model.info.objScale ?? 1) - 1) > 1e-6;
      if (!fast || document.activeElement !== $("sizeLine1")) {
        picker.size = model.info.effSize1 ?? cfg.sizeLine1;
      }
      const out = $("sizeLine1v");
      if (out) {
        out.title = scaled
          ? `type is ${cfg.sizeLine1.toFixed(2)} mm x ${model.info.objScale} object scale`
          : "";
      }
      // A placeholder build still produces a real keychain, so the canvas shows
      // one. Fading it is what makes it read as a ghost of a design to aim at
      // rather than as the user's piece.
      document.querySelector(".viewwrap")?.classList.toggle("empty", emptyModel);
      lastModel = model;
      updateWarnings(model, affected);
      updateLegend(parts3d, emptyModel);
      if (fast) {
        // A pause in typing may never fire change. Finish with printable geometry.
        buildTimer = setTimeout(() => doBuild(id, false, resize), 180);
      } else {
        if (hasText) printBounds(parts3d);
        setExport(hasText ? parts3d : null);
        if (hasText) details.assess(model);
        printModel.set(hasText ? { status: 'ready', parts: model.parts } : { status: 'empty' });
      }
      persistCfg(cfg);
      view.invalidate();
    } catch (err) {
      if (id !== revision) return;
      // Keep an oversized model adjustable with the dimension handles.
      if (!(err instanceof RangeError)) {
        width = undefined;
        view.setScene(null);
        setDimensions(null);
        updateLegend([], true);
      }
      printModel.set({ status: 'error' });
      reportError(err);
    } finally {
      if (id === revision) cv.classList.remove("busy");
    }
  }
  return { scheduleBuild, get width() { return width; } };
}
