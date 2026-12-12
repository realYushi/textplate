import { iconText, iconIsWord, iconSlots, cleanIcons, ICON_SIDES, makeIcon, offset, simplifyPolys, flattenGroups, bounds } from "../core.js";
import { ICON_GROUPS } from "../icons.js";
import { emojiFont, loadEmoji } from "./fonts.js";
import { cfg, picker } from "./panel.svelte.js";
const $ = (id) => document.getElementById(id);

export function createIcons(rebuild) {
  /* ----------------------------------------------------------- emoji picker */

  // Keep outlines for occupied slots even after a shuffle replaces the grid.
  const tileArt = new Map(ICON_GROUPS.flatMap(group => group.items.map(item => [item.icon, item.d])));

  /**
   * Two emoji spellings the font draws as the same glyph.
   *
   * `☀` and `☀️` differ only by U+FE0F (emoji presentation) and build byte-identical
   * outlines — verified: both are 870 points in 10 rings at 11 mm. Matching on the
   * raw string left the sun tile dark while the sun printed, so the tile is matched
   * on what it DRAWS, which is the whole promise of the grid.
   */
  const sameGlyph = (a, b) =>
    a.replace(/[\uFE0E\uFE0F]/g, "") === b.replace(/[\uFE0E\uFE0F]/g, "");

  /**
   * Which side the grid is currently writing to.
   *
   * The grid is one set of 40 tiles with four possible destinations, so the
   * destination has to live somewhere. Module-level rather than in `cfg` because
   * it is not part of the design — two configs with the same icons are the same
   * keychain whichever side the picker happened to be aimed at.
   */
  let iconAim = "left";

  /** The glyph on one side, or "" where the side is empty. */
  const slotOf = (side) => iconSlots(cfg)[side] || "";

  /** Write one side and rebuild. */
  function setSlot(side, value) {
    cfg.icons = cleanIcons({ ...iconSlots(cfg), [side]: value });
    syncIconPick();
    rebuild();
  }

  /**
   * Roll 40 different shapes into the palette.
   *
   * The grid ships with 40 hand-picked, named tiles, and this is the answer to
   * "show me something else": instead of a curated second list to maintain, it
   * draws from the emoji font the model already prints from. Each candidate is
   * shaped, probed and turned into a tile path here, so a rolled tile is the same
   * geometry as a baked one — the only difference is that the initial 40 can be
   * painted before the 0.9 MB face is inflated and these cannot.
   *
   * Filtered three ways: single pictographic codepoints (a roll must not land on a
   * skin-tone modifier or half a ZWJ family), shapes the font can actually draw,
   * and shapes that clear the same 0.45 mm thin-feature probe the baked grid was
   * generated with. The last one is what keeps every tile printable at the
   * default icon size, which is the grid's whole promise.
   */
  async function rollPalette() {
    await loadEmoji();
    const pool = emojiPool();
    if (!pool.length) return;
    const picked = [];
    const seen = new Set();
    // A bounded number of attempts: the pool is ~1400 and most candidates pass,
    // so this only runs to the end if something is badly wrong. A roll that
    // silently returns 12 tiles would look like a bug, so the loop stops at 40.
    for (let tries = 0; tries < pool.length * 2 && picked.length < 40; tries++) {
      const ch = pool[(Math.random() * pool.length) | 0];
      if (seen.has(ch)) continue;
      seen.add(ch);
      let tile;
      try {
        // Simplified first, then probed: the tile only ever appears at 16 px, and
        // the probe is the expensive half of this loop (Clipper, not shaping). At
        // 0.044 mm the tolerance can only make a marginal shape look thinner than
        // it is, so this rejects a few tiles it could have kept — the direction
        // that keeps the promise that nothing in the grid warns when clicked.
        tile = simplifyPolys(makeIcon(ch, 11, emojiFont), 0.044);
      } catch { continue; }
      if (!offset(tile, -0.225).length) continue;   // would warn the moment it is clicked
      picked.push({ icon: ch, label: ch, d: tilePath(tile) });
    }
    if (picked.length < 8) return;                 // keep the old grid rather than a stub
    for (const item of picked) tileArt.set(item.icon, item.d);
    picker.groups = [{ name: "Shapes", items: picked }];
    syncIconPick();
  }

  /** The pool a roll draws from, enumerated from the emoji font once. */
  let poolCache = null;
  function emojiPool() {
    if (poolCache) return poolCache;
    const out = [];
    if (emojiFont) {
      for (let i = 0; i < emojiFont.glyphs.length; i++) {
        const g = emojiFont.glyphs.get(i);
        if (g.unicode === undefined || g.unicode < 0x2000) continue;
        const ch = String.fromCodePoint(g.unicode);
        // One pictographic character, nothing else: a combining sequence would
        // draw its parts individually in a tile.
        if (!SINGLE_PICTOGRAPH.test(ch)) continue;
        // Regional indicators (🇦..🇿) are halves of a flag, skin-tone modifiers
        // tint whatever follows them, and the keycap bases (0-9, #, *) are only
        // shapes with a combining mark on top: on their own all three draw as a
        // stray letter or an empty swatch in a tile.
        if (g.unicode >= 0x1f1e6 && g.unicode <= 0x1f1ff) continue;
        if (g.unicode >= 0x1f3fb && g.unicode <= 0x1f3ff) continue;   // skin tones
        if (/^[0-9#*]$/.test(ch)) continue;
        out.push(ch);
      }
    }
    poolCache = out;
    return out;
  }
  const SINGLE_PICTOGRAPH = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]$/u;

  /** Normalised path data for one tile, in the same 0..100 box the baked grid uses. */
  function tilePath(polys) {
    const bb = bounds(polys);
    const s = 100 / Math.max(bb.w, bb.h, 1e-9);
    const r1 = (v) => Math.round(v * 10) / 10;
    return flattenGroups(polys)
      .map((ring) => "M" + ring.map(([x, y]) => `${r1((x - bb.x0) * s)} ${r1((bb.y1 - y) * s)}`).join("L") + "Z")
      .join("");
  }

  /** Draw one side's slot box: glyph or placeholder, name, and the clear button. */
  function syncIconSlots() {
    const wrap = $("iconslots");
    if (!wrap) return;
    const slots = iconSlots(cfg);
    // Rebuilding the boxes throws away the node the keyboard was on, so a
    // keyboard user aiming a side would lose their place on every arrow press.
    // Note which box had focus and put it back on the matching one afterwards.
    const hadFocus = wrap.contains(document.activeElement)
      ? document.activeElement.closest(".iconslot")?.dataset.side
      : null;
    wrap.innerHTML = "";
    for (const side of ICON_SIDES) {
      const glyph = iconText(slots[side]);
      const box = document.createElement("div");
      box.className = "iconslot";
      box.dataset.side = side;
      // One tab stop for the row, same roving pattern as the tile grid: the
      // aimed box is where Tab lands and where it lands again on the way back.
      // Four always-tabbable boxes cost four presses to cross on the way to the
      // build buttons, which is how the 40 tiles were a problem before.
      box.tabIndex = side === iconAim ? 0 : -1;
      box.setAttribute("role", "button");
      box.setAttribute("aria-label", `${side} icon${glyph ? `: ${glyph}` : " (empty)"}`
        + (glyph ? ", press Delete to remove" : ""));
      box.classList.toggle("on", !!glyph);
      box.classList.toggle("aim", side === iconAim);
      box.setAttribute("aria-pressed", side === iconAim ? "true" : "false");
      // The tile art for this side, when the picker knows it. A pasted emoji has
      // no baked path, so it is drawn as the character — which is honest about
      // what it is, and the emoji is what the model shapes either way.
      const svg = iconPath(slots[side]);
      const g = document.createElement("div");
      g.className = "glyph";
      if (svg) g.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${svg}"/></svg>`;
      else g.textContent = glyph || "+";
      const nm = document.createElement("div");
      nm.className = "name";
      nm.textContent = side;
      const x = document.createElement("button");
      x.type = "button";
      x.className = "x";
      x.textContent = "×";
      x.title = `Remove the ${side} icon`;
      x.hidden = !glyph;
      x.tabIndex = -1;
      x.onclick = (e) => { e.stopPropagation(); setSlot(side, ""); };
      box.append(g, nm, x);
      const aim = () => { iconAim = side; syncIconSlots(); syncIconPick(); };
      box.onclick = aim;
      // A mouse click must not leave focus on the box it just aimed away from,
      // or the next Tab starts from the old side. Click already focuses in most
      // browsers; this makes that true everywhere.
      box.onmousedown = () => { box.focus(); };
      box.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); aim(); }
        // Delete clears the aimed side. Without it the × in the corner was the
        // only way to remove an icon and it is deliberately out of the tab order
        // (four extra stops to cross), which left a keyboard-only user able to
        // set an icon but never take it off again.
        else if (e.key === "Delete" || e.key === "Backspace") {
          if (!glyph) return;
          e.preventDefault();
          setSlot(side, "");
        }
        else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const step = e.key === "ArrowRight" ? 1 : -1;
          const from = ICON_SIDES.indexOf(iconAim);
          iconAim = ICON_SIDES[(from + step + ICON_SIDES.length) % ICON_SIDES.length];
          syncIconSlots();
          syncIconPick();
          wrap.querySelector(`[data-side="${iconAim}"]`)?.focus();
        }
      };
      wrap.append(box);
    }
    if (hadFocus) wrap.querySelector(`.iconslot[data-side="${hadFocus}"]`)?.focus();
  }

  /**
   * The baked path for a glyph, when there is one.
   *
   * The picker's tiles are the authoritative artwork, so the slot boxes reuse them
   * rather than drawing the emoji in the platform font: two shapes for one icon
   * is how a picker starts lying about what will print.
   */
  function iconPath(icon) {
    const glyph = iconText(icon);
    if (!glyph) return "";
    for (const [art, d] of tileArt) {
      if (sameGlyph(art, glyph)) return d;
    }
    return "";
  }

  /**
   * Set the icon from an emoji (a tile, a paste, or the system picker) and keep
   * the field, the clear button and the pressed tile in step with it.
   *
   * The field is the single source of truth: it is what gets typed into, so every
   * other surface paints from it rather than storing the icon twice.
   */
  function setIconText(emoji) {
    const field = $("icontext");
    const v = (emoji || "").trim();
    if (field) field.value = v;
    setSlot(iconAim, v);      // writes the aimed side and repaints every surface
  }

  /** Paint which tile is current, which are used elsewhere, and name the aim. */
  function syncIconPick() {
    const slots = iconSlots(cfg);
    const aimed = iconText(slots[iconAim]);
    const tiles = picker.groups.flatMap(group => group.items);
    const selected = tiles.find(item => sameGlyph(item.icon, aimed));
    picker.selected = selected?.icon ?? '';
    picker.label = selected?.label || aimed || '— ' + iconAim + ' empty';
    picker.used = tiles.filter(item => ICON_SIDES.some(side => side !== iconAim &&
      sameGlyph(item.icon, iconText(slots[side])))).map(item => item.icon);
    // The custom-emoji field follows the aim, so pasting replaces what is on the
    // side being aimed at rather than a hidden "current" icon. The label names
    // that side, because a field with no visible destination is a field nobody
    // trusts to put the emoji where they meant.
    const field = $("icontext");
    if (field && document.activeElement !== field) field.value = slots[iconAim] ? iconText(slots[iconAim]) : "";
    const label = $("icontextlabel");
    if (label) {
      const side = iconAim.charAt(0).toUpperCase() + iconAim.slice(1);
      label.textContent = `Custom emoji (${side})`;
    }
    syncIconSlots();
  }

  /** Set the icon from a pasted emoji.
   *
   * Any emoji the bundled font resolves is accepted — the grid is a shortcut, not
   * a whitelist. The value is deliberately not normalised: an unsupported
   * sequence builds nothing and the model says so, which is more honest than
   * silently dropping part of what was typed.
   */
  function setIcon(v) {
    setSlot(iconAim, (v || "").trim());
  }

  function bind() {
    const iconText_ = $("icontext");
    // Start aimed at the first side that holds something, so the grid opens on
    // the shape the keychain actually prints. A legacy save with its icon on top
    // would otherwise open aimed at an empty left side, with no tile lit.
    iconAim = ICON_SIDES.find((s) => iconSlots(cfg)[s]) || "left";
    const shuffleButton = $("btnShuffle");
    if (shuffleButton) {
      shuffleButton.onclick = () => {
        // Synchronous work behind an explicit press: the grid repaints when it is
        // done, and the busy flag is what tells a screen reader it happened.
        if (shuffleButton.dataset.busy) return;
        shuffleButton.dataset.busy = "1";
        rollPalette().finally(() => { delete shuffleButton.dataset.busy; });
      };
    }
    if (iconText_) {
      // The field edits whichever side is aimed at, so it is repainted by
      // syncIconPick rather than seeded once here.
      iconText_.addEventListener("input", () => {
        setIcon(iconText_.value);
      });
      // `change` is what runs the full build with the thin-stroke probes.
      iconText_.addEventListener("change", () => { rebuild(); });
    }
    syncIconPick();
  }
  return { bind, setIconText };
}
