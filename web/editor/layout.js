const $ = (id) => document.getElementById(id);

export function bindLayout(view) {
  /* ---------------------------------------------------------------- theme */

  /**
   * The 3D stage is painted by our own rasteriser, so it cannot inherit CSS
   * colours — it has to be TOLD the background. Both themes put their stage
   * colour and ambient level in CSS variables (`--stage`, `--shadow`), which
   * keeps the palette in exactly one place and lets the theme be swapped without
   * touching this file again.
   */
  const THEME_KEY = "textplate.theme";
  let theme = "dark";

  /**
   * `explicit` distinguishes "the user picked this" from "we are following the
   * OS". Only an explicit pick is persisted — persisting the OS-derived value
   * would make the app look like the user had chosen, and it would then ignore
   * the OS switching (that is exactly the bug this flag exists to prevent).
   */
  function applyTheme(next, explicit = true) {
    theme = next === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    // the stage paints its own background, so it has to be told the new tokens;
    // the canvas background is baked into the pixels, so this repaints too
    view.readThemeTokens();
    const btn = $("btnTheme");
    if (btn) {
      btn.innerHTML = theme === "dark" ? ICON_SUN : ICON_MOON;
      btn.title = theme === "dark" ? "Switch to light theme (T)" : "Switch to dark theme (T)";
    }
    if (!explicit) return;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* file:// may block */ }
  }

  const ICON_SUN = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6M5.4 5.4l1.8 1.8M16.8 16.8l1.8 1.8M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8"/></svg>`;
  const ICON_MOON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 14.4A8.8 8.8 0 0 1 9.6 3.4a8.8 8.8 0 1 0 11 11Z"/></svg>`;

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
    if (saved === "light" || saved === "dark") {
      applyTheme(saved, false);
    } else {
      // follow the OS on first run — that is what "I want a light theme" means
      applyTheme(matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark", false);
    }
    // Only follow the OS while the user has not made an explicit choice.
    try {
      matchMedia("(prefers-color-scheme: light)").addEventListener("change", (e) => {
        let picked = null;
        try { picked = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
        if (picked !== "light" && picked !== "dark") applyTheme(e.matches ? "light" : "dark", false);
      });
    } catch { /* older Safari */ }
    $("btnTheme").onclick = () => applyTheme(theme === "dark" ? "light" : "dark", true);
    addEventListener("keydown", (e) => {
      if (e.key !== "t" && e.key !== "T") return;
      const t = e.target;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;  // don't hijack typing
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      applyTheme(theme === "dark" ? "light" : "dark", true);
    });
  }

    initTheme();

  /* ------------------------------------------------------------ splitter
   *
   * The panel and the canvas share one screen, and which one deserves more of it
   * depends on what you are doing: turning a number until the piece looks right,
   * or reading it. So the boundary is draggable.
   *
   * Two numbers are stored, not one, because the layout has two orientations and
   * a share of the width is meaningless once the panels are stacked. `sidePx` is
   * the left panel's width and only applies side by side; `stagePct` is the
   * canvas's share of the height and only applies stacked. Both are written on
   * every drag, so crossing the breakpoint never needs a conversion.
   *
   * The drag is pointer-based rather than mouse-based for the same reason the
   * canvas gestures are: one code path serves a cursor and a thumb. Capture is
   * taken so a fast drag that outruns the strip keeps resizing instead of
   * stopping at the edge of it.
   */
  const SPLIT_KEY = "textplate.split";
  const DEFAULT_SPLIT = { sidePx: 316, stagePct: 46 };
  const SIDE_MIN = 240, SIDE_MAX = 560;
  const STAGE_MIN = 20, STAGE_MAX = 80;

  /** The stage's share of the height, as a percentage, clamped. */
  function clampStagePct(pct) {
    return Math.max(STAGE_MIN, Math.min(STAGE_MAX, pct));
  }

  /** The bound the side panel must respect on the CURRENT viewport. Narrowing the
   *  window lowers the ceiling, because a 560 px panel on a 700 px screen leaves
   *  no canvas at all. */
  function sideCeiling() {
    return Math.max(SIDE_MIN, Math.min(SIDE_MAX, window.innerWidth - 320));
  }

  /** Clamp the side panel's width. */
  function clampSidePx(px) {
    return Math.max(SIDE_MIN, Math.min(sideCeiling(), px));
  }

  function readSplit() {
    try {
      const v = JSON.parse(localStorage.getItem(SPLIT_KEY) || "null");
      if (v && typeof v === "object") {
        // Only the absolute floor and ceiling are applied here, never the window's
        // ceiling: visiting on a phone would otherwise re-clamp a 436 px desktop
        // panel down to 240 and SAVE it, quietly losing the desktop preference.
        // The per-viewport bound is applied where it is used, in applySplit.
        const sidePx = Number.isFinite(v.sidePx)
          ? Math.max(SIDE_MIN, Math.min(SIDE_MAX, v.sidePx)) : DEFAULT_SPLIT.sidePx;
        const stagePct = Number.isFinite(v.stagePct) ? clampStagePct(v.stagePct) : DEFAULT_SPLIT.stagePct;
        return { sidePx, stagePct };
      }
    } catch { /* private mode */ }
    return DEFAULT_SPLIT;
  }

  let split = readSplit();

  /** Which way the layout splits right now. Read off the gutter's own shape,
   *  which the media query alone decides: a vertical boundary is a tall thin
   *  strip, a horizontal one is a wide short strip. Deriving it from the element
   *  the CSS has already sized means a JS copy of the breakpoint cannot drift
   *  from the stylesheet, and it is correct on the very first frame. */
  function isStacked() {
    const g = $("gutter");
    if (!g) return false;
    const r = g.getBoundingClientRect();
    return r.width > r.height;
  }

  /** Write both shares to the root element. One function so nothing can set one
   *  without the other, and the only place the custom property names appear. */
  function applySplit(next, save = true) {
    split = { sidePx: next.sidePx, stagePct: next.stagePct };
    const root = document.documentElement;
    // Clamped at the point of use, so a value stored on a wide screen renders at
    // its full width again when the window returns to that size.
    root.style.setProperty("--side-w", `${Math.round(clampSidePx(split.sidePx))}px`);
    root.style.setProperty("--stage-h", `${split.stagePct.toFixed(2)}%`);
    const g = $("gutter");
    if (g) {
      const shownPx = clampSidePx(split.sidePx);
      const stacked = isStacked();
      const percent = px => Math.round(px * 100 / Math.max(1, window.innerWidth));
      const now = stacked ? Math.round(split.stagePct) : percent(shownPx);
      g.setAttribute("aria-valuemin", String(stacked ? STAGE_MIN : percent(SIDE_MIN)));
      g.setAttribute("aria-valuemax", String(stacked ? STAGE_MAX : percent(sideCeiling())));
      g.setAttribute("aria-valuenow", String(now));
      g.setAttribute("aria-orientation", stacked ? "horizontal" : "vertical");
      g.setAttribute("aria-valuetext", stacked ? `${now}% canvas` : `${Math.round(shownPx)} px panel`);
    }
    if (save) {
      try { localStorage.setItem(SPLIT_KEY, JSON.stringify(split)); } catch { /* private mode */ }
    }
  }

  (function bindSplitter() {
    const g = $("gutter");
    if (!g) return;

    let drag = null;

    g.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      // No preventDefault: the browser's own focus-on-mousedown is what makes
      // `:focus-visible` behave, so a grab with a finger leaves no focus ring and
      // a tab to the control still gets one. Nothing else needs suppressing — the
      // track already has `touch-action: none` and `user-select: none`.
      g.setPointerCapture(e.pointerId);
      g.classList.add("on");
      // Deltas from where the drag started, not absolute positions. The gutter is
      // its own grid track, so it MOVES while being dragged — reading the pointer
      // against its live rect would feed the drag its own output and the boundary
      // would run away from the cursor.
      const app = g.parentElement.getBoundingClientRect();
      const handle = g.getBoundingClientRect();
      drag = {
        id: e.pointerId,
        stacked: isStacked(),
        x: e.clientX, y: e.clientY,
        sidePx: handle.left - app.left,
        stagePct: 100 * (handle.top - app.top) / app.height,
      };
    });

    g.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const app = g.parentElement.getBoundingClientRect();
      if (drag.stacked) {
        const dPct = ((e.clientY - drag.y) / Math.max(1, app.height)) * 100;
        applySplit({ sidePx: drag.sidePx, stagePct: clampStagePct(drag.stagePct + dPct) });
      } else {
        applySplit({ sidePx: clampSidePx(drag.sidePx + (e.clientX - drag.x)), stagePct: drag.stagePct });
      }
    });

    function endDrag(e) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      drag = null;
      g.classList.remove("on");
      view.invalidate();
    }
    g.addEventListener("pointerup", endDrag);
    g.addEventListener("pointercancel", endDrag);

    // Keyboard: the same control has to work without a pointer, and a splitter
    // that only responds to a drag is unreachable for anyone using a keyboard.
    g.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 40 : 12;
      const isArrowX = e.key === "ArrowLeft" || e.key === "ArrowRight";
      const isArrowY = e.key === "ArrowUp" || e.key === "ArrowDown";
      if (!isArrowX && !isArrowY) {
        if (e.key === "Home" || e.key === "End") {
          // Home/End move THIS axis to its extreme, the same way a scrollbar does.
          e.preventDefault();
          const far = e.key === "End";
          applySplit(isStacked()
            ? { sidePx: split.sidePx, stagePct: far ? STAGE_MAX : STAGE_MIN }
            : { sidePx: far ? sideCeiling() : SIDE_MIN, stagePct: split.stagePct });
          view.invalidate();
        }
        return;
      }
      // Only the axis this layout actually splits moves; the other arrows are
      // left alone so they can still leave the control.
      if (isStacked() ? isArrowX : isArrowY) return;
      e.preventDefault();
      if (isStacked()) {
        const d = e.key === "ArrowDown" ? step / 8 : -step / 8;
        applySplit({ sidePx: split.sidePx, stagePct: clampStagePct(split.stagePct + d) });
      } else {
        const d = e.key === "ArrowRight" ? step : -step;
        applySplit({ sidePx: clampSidePx(split.sidePx + d), stagePct: split.stagePct });
      }
      view.invalidate();
    });

    // Double-click resets to the shipped proportions, the same gesture the canvas
    // uses for its camera.
    g.addEventListener("dblclick", () => {
      try { localStorage.removeItem(SPLIT_KEY); } catch { /* private mode */ }
      applySplit(DEFAULT_SPLIT, false);
      view.invalidate();
    });

    const generateButton = $("btn3mf");
    const shareButton = $("btnShare");
    const stageBar = generateButton.parentElement;
    const brandActs = $("brandActs");
    const fileRow = $("fileRow");
    const secondary = ["btnStl", "btnObj", "btnCfgSave", "btnCfgLoad"].map((id) => $(id));
    const beerLink = $("bmcLink");

    function positionExportRow() {
      const stacked = isStacked();
      const target = stacked ? brandActs : stageBar;
      if (generateButton.parentElement === target) return;
      const focused = document.activeElement;
      if (stacked) {
        $("licRow").append(beerLink);
        fileRow.append(...secondary);
      } else {
        stageBar.append(...secondary, beerLink);
      }
      target.append(shareButton, generateButton);
      if (focused !== document.activeElement) focused?.focus({ preventScroll: true });
    }

    applySplit(split, false);
    positionExportRow();

    // A window resize can make a stored width impossible (a wide panel on a
    // narrow screen). applySplit already clamps what it renders, so this only
    // needs to re-render — and it must not re-save, because the stored value is
    // the one worth keeping for when the window is wide again.
    let raf = 0;
    window.addEventListener("resize", () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        applySplit(split, false);
        positionExportRow();
        view.invalidate();
      });
    });
  })();
}
