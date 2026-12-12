/* engine/color.js — hex colour helpers shared by the writers and the preview. */

export function hexRgb(hex) {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** "#D6202A" / "D6202A" / "#D6202AFF" -> "#D6202A" */
export const normHex = (c) => {
  const h = String(c || "#CCCCCC").replace("#", "").toUpperCase();
  return "#" + h.slice(0, 6).padEnd(6, "0");
};

/** "#D6202A" -> "#D6202AFF" (3MF wants an alpha channel) */
export const rgbToHex8 = (c) => normHex(c) + "FF";
