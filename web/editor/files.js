import { mergeMeshes, toBinarySTL, toOBJ, toMTL, to3MF, toPython } from "../core.js";
import { parseCfg, persistCfg } from "../config.js";
import { readShareHash, shareUrl } from "../share.js";
import qrcode from "../libs/qrcode.mjs";
import { cfg } from "./panel.svelte.js";
const $ = (id) => document.getElementById(id);

/**
 * Say on the canvas that a build failed.
 *
 * The status line that used to report parts, triangles and milliseconds is
 * gone: it was a build log sitting on top of the thing you are looking at, and
 * the numbers change nothing about what you do next. The one line from it that
 * mattered — "this did not build" — goes to the warning box, which is already
 * where the canvas explains itself. Text is set with textContent because a
 * message can quote what the user typed (a bad icon, a font name).
 */
export function reportError(err) {
  const wb = $("warnbox");
  if (!wb) { console.error(err); return; }
  const line = document.createElement("div");
  line.textContent = "⚠️ " + (err && err.message ? err.message : String(err));
  wb.classList.remove("calm");
  wb.replaceChildren(line);
  wb.style.display = "block";
}

const EXPORT_BTN = { "3mf": "btn3mf", stl: "btnStl", obj: "btnObj" };
let snapshot;

export function setExport(parts) {
  snapshot = parts ? { parts, title: cfg.text, stem: fileStem() } : null;
  for (const id of Object.values(EXPORT_BTN)) {
    const button = $(id);
    button.disabled = !snapshot || button.classList.contains("busy");
  }
}

function download(kind) {
  if (!snapshot) return;
  const { parts: parts3d, title, stem } = snapshot;
  const btn = $(EXPORT_BTN[kind]);
  const label = btn.textContent;
  btn.disabled = true;
  btn.classList.add("busy");
  // Say what is happening, not just that something is. The 3MF is a zip of the
  // whole model and takes long enough to notice on a big design.
  btn.textContent = kind === "3mf" ? "Generating…" : "…";
  // let the button repaint before the (synchronous) encoder runs
  setTimeout(() => {
    try {
      if (kind === "3mf") saveBlob(new Blob([to3MF(parts3d, title)], { type: "model/3mf" }), `${stem}.3mf`);
      if (kind === "stl") saveBlob(new Blob([toBinarySTL(mergeMeshes(parts3d.map((p) => p.mesh)))], { type: "model/stl" }), `${stem}.stl`);
      if (kind === "obj") {
        saveBlob(new Blob([toOBJ(parts3d)], { type: "text/plain" }), `${stem}.obj`);
        saveBlob(new Blob([toMTL(parts3d)], { type: "text/plain" }), `${stem}.mtl`);
      }
    } finally {
      btn.disabled = !snapshot;
      btn.classList.remove("busy");
      btn.textContent = label;
    }
    // A blocked download throws nothing and reports nothing, so the offer has
    // to be unconditional in the browsers that block it: if the file did
    // arrive, the sheet is one tap from gone; if it did not, this is the way.
    if (WEBVIEW.test(navigator.userAgent)) openShare();
  }, 16);
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}

/* ------------------------------------------------------------------- share */

/**
 * In-app browsers, which block the download above and say nothing about it.
 *
 * Facebook, Messenger and Instagram ship their own WebView and put their name
 * in the user agent; the link is what those webviews still hand on, so a QR of
 * one is the only form of "my design" that leaves the phone as a screenshot.
 * Detection is a hint here, never a decision: the download is still attempted.
 */
const WEBVIEW = /FBAN|FBAV|FB_IAB|FBIOS|Instagram/i;

/**
 * Draw a byte-mode QR of `text`, one whole device pixel per module.
 *
 * No CSS scaling and no fractional module: a module edge that lands between
 * pixels is what makes a screenshot fail to scan, and this code is meant to be
 * photographed off a screen. Black on white in both themes for the same reason.
 */
function drawQr(cv, text) {
  // L, not M: the code is shown on a screen or screenshot, not printed and
  // scuffed, and L saves one version. The library keeps only the low byte of each
  // UTF-16 unit, so the link goes in as a UTF-8 byte string, or an emoji breaks.
  const code = qrcode(0, "L");
  code.addData(unescape(encodeURIComponent(text)), "Byte");
  code.make();
  const count = code.getModuleCount();
  const quiet = 4;                      // the spec's four, in modules
  const span = count + quiet * 2;
  const room = Math.min(window.innerWidth * 0.8, window.innerHeight * 0.52, 320);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const px = Math.max(2, Math.floor((room * dpr) / span));
  cv.width = cv.height = span * px;
  cv.style.width = cv.style.height = `${(span * px) / dpr}px`;
  const g = cv.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = "#000000";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (code.isDark(r, c)) g.fillRect((c + quiet) * px, (r + quiet) * px, px, px);
    }
  }
}

/**
 * The design as a link, and the same link as a code to photograph.
 *
 * The fragment is built from the live config every time the sheet opens, so the
 * code cannot describe a design the user has moved on from.
 */
function openShare() {
  const url = shareUrl(cfg);
  const cv = $("shareQr");
  const note = $("shareFail");
  $("shareLink").value = url;
  $("shareSend").hidden = !navigator.share;
  note.hidden = true;
  cv.hidden = false;
  try {
    drawQr(cv, url);
  } catch {
    // One code holds about 2.9 kB at this error-correction level and the text
    // box has no limit, so the library refuses rather than truncating. The link
    // still works; only the picture cannot, and the sheet says so.
    cv.hidden = true;
    note.hidden = false;
    note.textContent = "This design has more text than one QR code can hold. "
      + "Copy the link instead, or save a config file.";
  }
  $("shareDlg").showModal();
}

async function copyShareLink() {
  const link = $("shareLink");
  let copied = false;
  try {
    await navigator.clipboard.writeText(link.value);
    copied = true;
  } catch { /* refused, or no secure context */ }
  if (!copied) {
    // The clipboard API is refused in plenty of webviews; selecting the text is
    // the fallback all of them still honour, and it is also what the user can
    // then copy by hand.
    link.focus();
    link.select();
    try { copied = document.execCommand("copy"); } catch { copied = false; }
  }
  const btn = $("shareCopy");
  btn.textContent = copied ? "Copied" : "Select and copy";
  setTimeout(() => { btn.textContent = "Copy link"; }, 1400);
}

/* ------------------------------------------------------------ config file */

/** Write the current design as the snake_case JSON the CLI reads. */
function saveCfg() {
  const stem = fileStem();
  const json = JSON.stringify(toPython(cfg), null, 2);
  saveBlob(new Blob([json], { type: "application/json" }), `${stem}.json`);
}

/**
 * Open a config and adopt it wholesale.
 *
 * Every control binds its value from `cfg` exactly once, at init, and there is
 * no repaint-all to call afterwards. Rather than add one and keep it in step
 * with forty controls forever, the imported config is written to the same
 * localStorage slot a session already restores from and the page reloads. That
 * reuses the boot path that is exercised on every single load, so a control
 * that forgets to repaint cannot exist. The cost is a page reload, which on a
 * local file is one paint.
 *
 * A malformed file never reaches the write, so it leaves the current design
 * untouched instead of replacing it with defaults.
 */
function loadCfg(file) {
  if (!file) return;
  const sel = $("cfgFile");
  file.text().then((text) => {
    const notes = [];
    const next = parseCfg(text, notes);
    // The boot path validates the font when it restores the imported design.
    persistCfg(next);
    if (notes.length) console.info("config import:", notes);
    location.reload();
  }).catch((err) => {
    reportError(err);
  }).finally(() => { sel.value = ""; });
}

const slug = (s) =>
  s.normalize("NFKD").replace(/[^\w\- ]/g, "").trim().replace(/\s+/g, "-").slice(0, 40).toLowerCase();

function fileStem() {
  return slug((cfg.name || cfg.text.split("\n")[0] || "plate")) || "plate";
}

export function bindFiles() {
  setExport(null);
  $("btn3mf").onclick = () => download("3mf");
  $("btnStl").onclick = () => download("stl");
  $("btnObj").onclick = () => download("obj");
  $("btnCfgSave").onclick = saveCfg;
  $("btnCfgLoad").onclick = () => $("cfgFile").click();
  $("cfgFile").addEventListener("change", (e) => loadCfg(e.target.files && e.target.files[0]));
  $("btnShare").onclick = openShare;
  $("shareCopy").onclick = copyShareLink;
  $("shareDone").onclick = () => $("shareDlg").close();
  $("shareSend").onclick = () => {
    navigator.share({ title: "TextPlate", url: $("shareLink").value }).catch(() => {});
  };
  $("sharePng").onclick = () => {
    const cv = $("shareQr");
    if (!cv.width) return;
    cv.toBlob((blob) => { if (blob) saveBlob(blob, "textplate-share.png"); }, "image/png");
  };
  $("shareLink").addEventListener("focus", (e) => e.target.select());
  // Clicking the dimmed area closes the sheet. Comparing against the dialog
  // itself would also fire on its own padding, so the box decides.
  $("shareDlg").addEventListener("click", (e) => {
    const dlg = e.currentTarget;
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
  });
  // A share link opened in a tab that already runs the app only changes the
  // fragment, so the page does not reload and the boot path never reads it.
  // Reloading hands it to restoreCfg, the same path a fresh load takes.
  window.addEventListener("hashchange", () => {
    if (readShareHash()) location.reload();
  });
}
