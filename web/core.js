/* core.js — the public entry of the textplate engine.
 *
 * The implementation lives in ./engine/, split by domain so the browser app and
 * other front ends (a shared Svelte designer, the CLI's helpers) can import just
 * the slice they need:
 *
 *   libs.js       global ClipperLib / earcut bridges
 *   geometry.js   polygon booleans, offsets, cleaning, bounds, transforms
 *   typography.js text shaping: glyph runs, ligatures, emoji, arc bending
 *   icons.js      the icon/emoji table and slot placement
 *   config.js     config schema, defaults, Python <-> web conversion
 *   model.js      build the 2D layers from a config
 *   meshing.js    ring grouping, triangulation, extrusion, merging
 *   color.js      hex colour helpers
 *   exporters.js  STL / OBJ+MTL / 3MF writers
 *   renderer.js   canvas preview
 *
 * Everything below is re-exported unchanged so existing importers of
 * ./core.js keep working.
 */

export { boolOp, bounds, clean, evenOdd, flattenGroups, offset, scalePolys, simplifyPolys, translate, weldContours } from "./engine/geometry.js";

export { applyLigatures, bendToArc, glyphRuns, hasEmoji, pathToContours, segmentEmoji, shapeText } from "./engine/typography.js";

export { cleanIcons, foldLegacyIcon, hasIcons, ICONS, iconIsWord, iconSlots, iconText, ICON_SIDES, LEGACY_SIDES, makeIcon } from "./engine/icons.js";

export { DEFAULTS, fromPython, looksLikePython, migrateMode, migrateSizeAuto, PLACEHOLDER_TEXT, PY_ONLY, toPython, WEB_ONLY } from "./engine/config.js";

export { buildModel } from "./engine/model.js";

export { dropPinholes, extrudePart, groupRings, mergeMeshes, triangulateGrouped } from "./engine/meshing.js";

export { hexRgb } from "./engine/color.js";

export { printBounds, to3MF, toBinarySTL, toMTL, toOBJ } from "./engine/exporters.js";

export { autoFit, prepareScene, renderPreview, screenGuide } from "./engine/renderer.js";
