import { boolOp, bounds, offset } from '../engine/geometry.js';
import { signedArea } from '../engine/meshing.js';

// Never merge the layers: a stroke that disappears must reveal its substrate.
export function estimateLayers(layers) {
  return layers.map(nozzleEstimate);
}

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

// Twice the area in Clipper grid units keeps the 0.01 mm² and half-area
// boundaries exact even for small details far from the origin.
function area(polys) {
  let sum = 0;
  for (const group of polys) {
    for (const [i, ring] of group.entries()) {
      sum += (i ? -1 : 1) * Math.round(Math.abs(signedArea(ring)) * 2e6);
    }
  }
  return sum;
}

function nearby(polys) {
  const boxes = polys.map(group => bounds([group]));
  return box => polys.filter((_, i) => boxes[i].x1 >= box.x0 && boxes[i].x0 <= box.x1 &&
    boxes[i].y1 >= box.y0 && boxes[i].y0 <= box.y1);
}

export function detailLoss(polys, estimate = nozzleEstimate(polys)) {
  const solids = nearby(polys);
  const deposits = nearby(estimate);
  let total = 0, covered = 0, missing = 0, blocked = 0;
  for (const group of polys) {
    const piece = [group];
    const printed = deposits(bounds(piece));
    const size = area(piece);
    const kept = printed.length ? area(boolOp(piece, printed, 'intersection')) : 0;
    total += size;
    covered += kept;
    if (size > 20000 && kept * 2 < size) missing++;
    for (const hole of group.slice(1)) {
      // Islands inside a letter or emoji are material, not part of the gap.
      const opening = [[hole]];
      const gap = boolOp(opening, solids(bounds(opening)), 'diff');
      const space = area(gap);
      if (space > 20000 && printed.length && area(boolOp(gap, printed, 'intersection')) * 2 > space) blocked++;
    }
  }
  const coverage = total ? Math.min(1, covered / total) : 1;
  return { coverage, missing, blocked, review: coverage < 0.95 || missing > 0 || blocked > 0 };
}
