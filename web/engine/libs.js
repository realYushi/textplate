/* engine/libs.js — the vendored browser libraries the engine calls into.
 *
 * Both arrive as plain <script> tags on the page: ClipperLib for polygon
 * booleans and offsets, earcut for triangulating caps. Reached through
 * `globalThis` so the same modules run under Node with the globals installed by
 * `_test.mjs` and `_presets.mjs`.
 */

/** Call into the global ClipperLib loaded by a plain <script> tag. */
export const CL = () => globalThis.ClipperLib;

/** earcut ships as UMD: the browser build exposes the fn as `.default`. */
export const earcutFn = () =>
  typeof globalThis.earcut === "function" ? globalThis.earcut : globalThis.earcut.default;
