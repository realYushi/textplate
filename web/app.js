import { DEFAULTS } from "./core.js";
import { mountEditor } from './editor/mount.ts';
import { cfg, picker, FILAMENTS } from './editor/panel.svelte.js';
import { viewportFor } from './designer/viewport.js';
import { bindDimensions } from "./editor/dimensions.js";
import { bindLayout } from "./editor/layout.js";
import { bindFiles } from "./editor/files.js";
import { createPreview, syncSizeControls } from "./editor/preview.js";
import { createIcons } from "./editor/icons.js";
import { installFontFaces } from "./editor/fonts.js";

const $ = (id) => document.getElementById(id);

const icons = createIcons(() => scheduleBuild(false, 0));
mountEditor({ setFont, setColor, setIconText: icons.setIconText, resize });
const cv = $("cv");
const view = viewportFor(cv);
if (!view) {
  throw new Error("textplate: stage not mounted — <Viewport> must render #cv before app.js boots");
}
const preview = createPreview(view, bindDimensions(view, setTarget));
const { scheduleBuild } = preview;

function resize(id, value, dragging) {
  cfg[id] = value;
  if (id === 'sizeLine1' || id === 'sizeLine2') {
    picker.size = null;
    clearTargetOnManualSize();
  }
  if (dragging) {
    scheduleBuild(true);
    view.noteMovement();
  } else scheduleBuild(false, 0);
}

const bindCheck = (id, key) => {
  const el = $(id), wrap = $(id + "wrap");
  el.checked = !!cfg[key];
  wrap?.classList.toggle("on", !!cfg[key]);
  el.addEventListener("change", () => {
    cfg[key] = el.checked;
    wrap?.classList.toggle("on", el.checked);
    scheduleBuild(false, 0);
  });
};

const bindSelect = (id, key) => {
  const el = $(id);
  el.value = cfg[key];
  el.addEventListener("change", () => {
    cfg[key] = el.value;
    scheduleBuild(false, 0);
  });
};

/** Snap an arbitrary colour onto the nearest filament, so an old config or a
 *  Python-made JSON cannot leave a role pointing at a spool that is not there. */
function nearestFilament(hex) {
  const rgb = (h) => {
    const n = parseInt(h.replace("#", "").slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r, g, b] = rgb(hex || "#FFFFFF");
  let best = FILAMENTS[0], bestD = Infinity;
  for (const f of FILAMENTS) {
    const [fr, fg, fb] = rgb(f.hex);
    const d = (r - fr) ** 2 + (g - fg) ** 2 + (b - fb) ** 2;
    if (d < bestD) { bestD = d; best = f; }
  }
  return best.hex;
}

function setColor(key, hex) {
  if (cfg[key] === hex) return;
  cfg[key] = hex;
  scheduleBuild(false, 0);   // the 3MF slot table changes with the colours
}

const bindSeg = (id, key) => {
  const wrap = $(id);
  const set = (v, rebuild = true) => {
    cfg[key] = v;
    [...wrap.children].forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    if (rebuild) scheduleBuild(false, 0);
  };
  [...wrap.children].forEach((b) => (b.onclick = () => set(b.dataset.v)));
  set(cfg[key], false);
};

const bindText = (id, key) => {
  const el = $(id);
  el.value = cfg[key];
  el.addEventListener("input", () => {
    cfg[key] = el.value;
    scheduleBuild(true);
    view.noteMovement();
  });
  el.addEventListener("change", () => {
    scheduleBuild(false, 0);
  });
  // Enter inside the textarea is a line break (wanted); ⌘/Ctrl+Enter forces a build now.
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      scheduleBuild(false, 0);
    }
  });
};

/**
 * Set an exact width in mm.
 *
 * 0 means "natural size" — the target is cleared, so the type size slider goes
 * back to being the thing that decides the footprint.
 */
function clearTargetOnManualSize() {
  if (cfg.targetWidth) { cfg.targetWidth = 0; }
}

/**
 * Pin one dimension to an exact value.
 *
 * All three dimensions are measures of the same uniformly scaled piece, so
 * setting ANY of them fixes the object scale and therefore the other two — the
 * aspect ratio is preserved by construction rather than by recomputing it. Which
 * one is being enforced is kept in `cfg.targetAxis`, because after a build the
 * panel has to know which number it may overwrite and which ones it must report
 * as results.
 */
function setTarget(axis, mm) {
  const v = Math.max(0, Math.min(300, Number(mm) || 0));
  const r = v > 0 ? Math.round(v * 10) / 10 : 0;
  cfg.targetAxis = axis;
  cfg.targetWidth = axis === "w" ? r : 0;
  cfg.targetH = axis === "h" ? r : 0;
  cfg.targetZ = axis === "z" ? r : 0;
  view.pinFit();     // a size change is exactly what must stay visible
  scheduleBuild(false, 0, true);
}

/** Rows that the current mode makes meaningless are dimmed, not silently ignored. */
function syncDependentRows() {
  const mOn = !!cfg.magnet;
  ["magnetDiameter", "magnetDepth", "magnetSpacing", "magnetCount"].forEach((id) => {
    $(id)?.closest(".row")?.classList.toggle("off", !mOn);
  });
}

function updateModeHint() {
  const hints = {
    raised: "Raised text on a coloured plate — 2 filaments, no supports.",
    engraved: "Text carved into the plate and filled flush with the text colour — 2 filaments.",
  };
  $("modehint").textContent = hints[cfg.mode] || "";

  // Only dim a row when the value genuinely has no effect in this mode — an
  // enabled-but-ignored control is worse than no control at all.
  //   raised   → relief height is the text height above the plate
  //   engraved → the same field is the carve depth
  const engraved = cfg.mode === "engraved";
  const dim = (el, off) => {
    if (!el) return;
    el.classList.toggle("off", !!off);
    el.style.opacity = "";
    el.style.pointerEvents = "";
  };
  dim($("inlaywrap"), !engraved);
}

function setFont(name) {
  cfg.font = name;
  scheduleBuild(false, 0);
}

const initUI = () => {
  bindText("text", "text");
  // Offer the example only once it is gone: a permanent "reset" reads as a
  // destructive button when nothing has been changed.
  const syncTextReset = () => {
    const el = $("textreset");
    if (el) el.hidden = $("text").value === DEFAULTS.text;
  };
  $("text").addEventListener("input", syncTextReset);
  syncTextReset();
  $("textreset").addEventListener("click", () => {
    const ta = $("text");
    ta.value = DEFAULTS.text;
    cfg.text = ta.value;
    ta.focus();
    syncTextReset();
    scheduleBuild(false, 0);
  });
  requestAnimationFrame(() => requestAnimationFrame(installFontFaces));
  // "Scale the hole too" only means something when the piece can be scaled.
  $("scaleHole").checked = !!cfg.scaleHole;
  $("scaleHole").addEventListener("change", (e) => {
    cfg.scaleHole = e.target.checked;
    scheduleBuild(false, 0);
    syncSizeControls();
  });
  syncSizeControls();

  // ⌥← / ⌥→ anywhere outside a text field: whole-millimetre tuning of the
  // print width. This outlived the − / + buttons it used to mirror, because it
  // is the one way to hit an exact round size without aiming at a 6 px grip.
  addEventListener("keydown", (e) => {
    if (!preview.width || !e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    e.preventDefault();
    setTarget("w", Math.round(preview.width) + (e.key === "ArrowLeft" ? -1 : 1));
  });

  bindSeg("align", "align");
  bindCheck("uppercase", "uppercase");

  icons.bind();
  bindSeg("mode", "mode");
  bindCheck("inlay", "inlay");
  // snap any non-filament colour (old config, imported JSON) onto the rack
  for (const key of ["baseColor", "textColor", "iconColor"]) {
    cfg[key] = nearestFilament(cfg[key]);
  }

  bindCheck("ring", "ring");
  bindSelect("ringStyle", "ringStyle");
  bindSelect("ringSide", "ringSide");
  bindCheck("magnet", "magnet");
  $("magnet").addEventListener("change", syncDependentRows);
  const mc = $("magnetCount");
  mc.value = cfg.magnetCount;
  mc.addEventListener("input", () => { cfg.magnetCount = parseInt(mc.value || "1", 10); scheduleBuild(true); });
  mc.addEventListener("change", () => scheduleBuild(false, 0));

  updateModeHint();
  $("mode").addEventListener("click", updateModeHint);
  syncDependentRows();
};

bindLayout(view);
bindFiles();
initUI();
scheduleBuild(false, 0);
