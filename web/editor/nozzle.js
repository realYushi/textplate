import { offset } from '../engine/geometry.js';

// Open solids, then close gaps with a round 0.4 mm bead. The two adjacent
// outward offsets combine into one. A vanished stroke must stay gone.
export function nozzleEstimate(polys) {
  const radius = 0.2;
  // Leave one Clipper grid unit of clearance so an exactly bead-wide line
  // has a center region instead of collapsing to a zero-area polygon.
  const inset = radius - 0.001;
  const centers = offset(polys, -inset, 3);
  if (!centers.length) return [];
  const expanded = offset(centers, inset + radius, 3);
  return offset(expanded, -radius, 3);
}
