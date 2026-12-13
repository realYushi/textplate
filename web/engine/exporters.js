/* engine/exporters.js — mesh writers: binary STL, OBJ+MTL, and 3MF with the
 * Bambu/Orca project metadata. Colours come from engine/color.js. */
import { hexRgb, normHex, rgbToHex8 } from "./color.js";

const bedSize = 180;

// Measure all finished parts together, after any product-specific shaping.
export function printBounds(parts) {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const { mesh } of parts) {
    for (const [x, y, z] of mesh.verts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  const width = maxX - minX, height = maxY - minY;
  if (!(width > 0 && height > 0 && maxZ > minZ)) throw new Error("No printable mesh.");
  if (width > bedSize || height > bedSize || minZ < 0 || maxZ > bedSize) {
    throw new RangeError(`The finished design does not fit the ${bedSize} mm print bed. Reduce the size or shorten the text.`);
  }
  return { minX, maxX, minY, maxY, width, height };
}

export function toBinarySTL(mesh) {
  printBounds([{ mesh }]);
  const n = mesh.tris.length;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  const { verts, tris } = mesh;
  for (const t of tris) {
    const a = verts[t[0]], b = verts[t[1]], c = verts[t[2]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (const v of [a, b, c]) {
      dv.setFloat32(o, v[0], true); dv.setFloat32(o + 4, v[1], true); dv.setFloat32(o + 8, v[2], true);
      o += 12;
    }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

export function toOBJ(parts) {
  printBounds(parts);
  const lines = ["# textplate export\n"];
  let off = 1;
  for (const p of parts) {
    lines.push(`g ${p.name}\nusemtl ${p.name}\n`);
    for (const v of p.mesh.verts) lines.push(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}\n`);
    for (const t of p.mesh.tris) lines.push(`f ${t[0] + off} ${t[1] + off} ${t[2] + off}\n`);
    off += p.mesh.verts.length;
  }
  return lines.join("");
}

export function toMTL(parts) {
  const lines = ["# textplate materials\n"];
  // One material per name. The base is emitted as two parts in engraved mode
  // (the slab and the embossed top), so a naive loop declares `newmtl base`
  // twice; OBJ readers keep the last one, which happens to be identical here,
  // but duplicate material names are invalid and some importers warn.
  const seen = new Set();
  for (const p of parts) {
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    const [r, g, b] = hexRgb(p.color);
    lines.push(`newmtl ${p.name}\nKd ${(r / 255).toFixed(4)} ${(g / 255).toFixed(4)} ${(b / 255).toFixed(4)}\n`);
  }
  return lines.join("");
}

/**
 * 3MF Core with Bambu/Orca's project metadata alongside it.
 *
 * One `.model` part, no extensions required, so any reader that follows the core
 * spec opens it: lib3mf (the Consortium's reference reader, the criterion Bambu
 * Studio's compatibility page uses), Microsoft 3D Viewer, Cura.
 *
 * The shape is one object made of one component per colour part, both in the
 * same file. That is Bambu's own structure — meshes on separate volumes of a
 * single object — and it is load-bearing, not cosmetic: separate top-level
 * objects that overlap by the 0.15 mm used to fuse the parts make the slicer
 * stop with `gcode path conflicts found between text and base`. Volumes of one
 * object are unioned before slicing, so the overlap is fine there. Bambu Studio
 * itself splits those volumes into a second file and needs the Production
 * Extension to do it; keeping them in the root model is the only difference, and
 * it is what makes the file readable without the extension.
 *
 * Resources share a single id space, so basematerials takes id 1, the volumes
 * start at 2, and the wrapper comes after them (3 parts -> ids 2,3,4, wrapper 5).
 * Numbering objects from 1 collides with the material group and lib3mf rejects
 * the file with "Duplicate Resource ID".
 *
 * Filaments: Metadata/model_settings.config lists one <part> per volume with its
 * extruder, and Metadata/project_settings.config carries the palette. Each
 * <part id> MUST equal the id of the volume object it describes — that is how
 * Bambu Studio pairs a part with a volume. Parts numbered 1..n while the volumes
 * were 2..n+1 made it slice to 80% and then fail the whole plate with
 * `found slicing or export error for partplate 1` (return_code -100) and no
 * other message. Measured with Bambu Studio 02.09.02.62 --slice on macOS: with
 * parts 1..n the plate fails, with parts == volume ids the gcode uses both
 * filaments (241.58 mm and 44.18 mm for a two-colour plate).
 *
 * The Application string is Bambu Studio's own because the slicer reads project
 * settings only from files it believes it wrote; Title and Description say what
 * this actually is. No `printable="1"` on the item: that attribute is Bambu's,
 * not the spec's, and lib3mf warns once per item about it.
 */
export function to3MF(parts, title = "textplate") {
  // One filament per DISTINCT colour; parts of the same colour share a slot.
  const palette = [];
  const slot = parts.map((p) => {
    const hex = normHex(p.color).toLowerCase();
    let i = palette.indexOf(hex);
    if (i < 0) { palette.push(hex); i = palette.length - 1; }
    return i + 1;
  });

  const FIRST = 2;                      // 1 is the basematerials group
  const WRAP = FIRST + parts.length;    // the object the build item places

  const { minX, maxX, minY, maxY } = printBounds(parts);
  const volumes = parts.map((p, i) => {
    const verts = p.mesh.verts.map(([x, y, z]) =>
      `     <vertex x="${f3(x)}" y="${f3(y)}" z="${f3(z)}"/>`).join("\n");
    const tris = p.mesh.tris.map((t) =>
      `     <triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("\n");
    return `  <object id="${FIRST + i}" type="model" name="${escapeXml(p.name)}"`
      + ` pid="1" pindex="${i}">\n`
      + `   <mesh>\n    <vertices>\n${verts}\n    </vertices>\n`
      + `    <triangles>\n${tris}\n    </triangles>\n   </mesh>\n  </object>`;
  });
  const mats = parts.map((p) =>
    `  <base name="${escapeXml(p.name)}" displaycolor="${rgbToHex8(p.color)}"/>`);
  const components = parts.map((_, i) =>
    `    <component objectid="${FIRST + i}"/>`);

  const placement = `${f3((bedSize - minX - maxX) / 2)} ${f3((bedSize - minY - maxY) / 2)} 0`;
  const transform = `1 0 0 0 1 0 0 0 1 ${placement}`;

  const mainModel = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
 <metadata name="Application">BambuStudio-02.00.00.00</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${escapeXml(title)}</metadata>
 <metadata name="Description">Generated by textplate</metadata>
 <resources>
  <basematerials id="1">
${mats.join("\n")}
  </basematerials>
${volumes.join("\n")}
  <object id="${WRAP}" type="model" name="${escapeXml(title)}">
   <components>
${components.join("\n")}
   </components>
  </object>
 </resources>
 <build>
  <item objectid="${WRAP}" transform="${transform}"/>
 </build>
</model>
`;

  /* ---- Metadata/model_settings.config: volume -> extruder ---------------- */
  const partEntries = parts.map((p, i) =>
    `    <part id="${FIRST + i}" subtype="normal_part">\n`
    + `      <metadata key="name" value="${escapeXml(p.name)}"/>\n`
    + `      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n`
    + `      <metadata key="extruder" value="${slot[i]}"/>\n`
    + `      <metadata key="source_object_id" value="${i}"/>\n`
    + `      <metadata key="source_volume_id" value="0"/>\n`
    + `      <mesh_stat face_count="${p.mesh.tris.length}" edges_fixed="0" degenerate_facets="0"`
    + ` facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n`
    + `    </part>`).join("\n");
  const faceTotal = parts.reduce((a, p) => a + p.mesh.tris.length, 0);
  const modelSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="${WRAP}">
    <metadata key="name" value="${escapeXml(title)}"/>
    <metadata key="extruder" value="${slot[0]}"/>
    <metadata face_count="${faceTotal}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
${partEntries}
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
    <metadata key="filament_map_mode" value="Auto For Flush"/>
    <model_instance>
      <metadata key="object_id" value="${WRAP}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="1"/>
    </model_instance>
  </plate>
</config>
`;

  /* ---- Metadata/project_settings.config: the palette -------------------- */
  const colours = palette.map((c) => c.toUpperCase());
  const per = (v) => colours.map(() => v).join(", ");
  const projectSettings = `{
  "printer_model": "Bambu Lab A1 mini",
  "printer_settings_id": "Bambu Lab A1 mini 0.4 nozzle",
  "printer_variant": "0.4",
  "nozzle_diameter": ["0.4"],
  "print_settings_id": "0.20mm Standard @BBL A1M",
  "printable_area": ["0x0", "${bedSize}x0", "${bedSize}x${bedSize}", "0x${bedSize}"],
  "printable_height": "${bedSize}",
  "bed_exclude_area": [],
  "layer_height": "0.2",
  "wall_loops": "2",
  "sparse_infill_density": "15%",
  "enable_support": "0",
  "support_type": "normal(auto)",
  "filament_colour": [${colours.map((c) => `"${c}"`).join(", ")}],
  "filament_settings_id": [${per('"Bambu PLA Basic @BBL A1M"')}],
  "filament_type": [${per('"PLA"')}],
  "filament_ids": [${per('"GFA00"')}],
  "filament_diameter": [${per('"1.75"')}],
  "filament_is_support": [${per('"0"')}],
  "filament_map": [${per('"1"')}],
  "filament_map_mode": "Auto For Flush"
}`;

  /* ---- package plumbing ------------------------------------------------- */
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const files = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rels),
    "3D/3dmodel.model": strToU8(mainModel),
    "Metadata/model_settings.config": strToU8(modelSettings),
    "Metadata/project_settings.config": strToU8(projectSettings),
  };
  return globalThis.fflate.zipSync(files, { level: 6 });
}

const f3 = (v) => (Object.is(v, -0) ? 0 : v).toFixed(3);

const escapeXml = (s) =>
  String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

const strToU8 = (s) => new TextEncoder().encode(s);
