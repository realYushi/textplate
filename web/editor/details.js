import { detailLoss } from './nozzle.js';

// A recess without an inlay has no separate text or icon extrusion.
const roles = { text: 'text', inlay: 'text', text_inlay: 'text', icon: 'icon', icon_inlay: 'icon' };

export function detailParts(parts) {
  return parts.filter(p => roles[p.name] && p.polys.length)
    .map(p => ({ role: roles[p.name], polys: p.polys }));
}

export function checkDetails(parts) {
  return parts.filter(p => detailLoss(p.polys).review).map(p => p.role);
}

export function sizeLocked(cfg) {
  return cfg.targetWidth > 0 || cfg.targetH > 0 || cfg.targetZ > 0 || cfg.scale !== 1;
}

// Check the next slider step, then every millimetre. Refine the first passing
// interval on the slider grid. Coverage isn't strictly monotonic.
function largerSize(start, step, max, passes) {
  const limit = Math.min(max, Math.floor(start * 4 / step) * step);
  const first = (Math.floor(start / step) + 1) * step;
  for (let size = first; size <= limit; size = Math.min(size + 1, limit)) {
    if (passes(size)) {
      for (let finer = Math.max(first, size - 1 + step); finer < size; finer += step) {
        if (passes(finer)) return finer;
      }
      return size;
    }
    if (size === limit) break;
  }
  return null;
}

export function suggestResize(cfg, affected, original, build) {
  if (!affected.length || sizeLocked(cfg)) return null;
  const changes = {};
  const textKeys = [];
  const [first, ...rest] = cfg.text.split('\n');
  if (first.trim()) textKeys.push('sizeLine1');
  if (rest.some(line => line.trim())) textKeys.push('sizeLine2');

  function probe(patch, required) {
    const model = build({ ...cfg, ...patch });
    const { plateW, plateH } = model.info;
    if (!(plateW > 0 && plateH > 0 && plateW <= Math.min(cfg.maxWidth || 160, 160) && plateH <= 160)) return null;
    // Increasing one size must not quietly shrink the rest of the design.
    if (model.fitted < original.fitted) return null;
    const parts = detailParts(model.parts);
    for (const role of required) {
      const part = parts.find(p => p.role === role);
      if (!part || model.thin[role] || detailLoss(part.polys).review) return null;
    }
    return model;
  }

  for (const role of affected) {
    const icon = role === 'icon';
    const keys = icon ? ['iconSize'] : textKeys;
    const step = icon ? 0.5 : 0.25;
    const start = Math.max(...keys.map(key => cfg[key]));
    if (!keys.length || keys.some(key => cfg[key] < (icon ? 4 : 3))) return null;
    // Preserve multiline proportions to the nearest step. Skip unused lines.
    const candidate = size => {
      const patch = { ...changes };
      for (const key of keys) {
        const value = Math.round(cfg[key] * size / start / step) * step;
        if (value > cfg[key]) patch[key] = value;
      }
      return patch;
    };
    const size = largerSize(start, step, icon ? 30 : 26, s => probe(candidate(s), [role]));
    if (size === null) return null;
    Object.assign(changes, candidate(size));
  }
  // Width fitting can shrink both shapes when just one input grows. Rebuild
  // the complete proposal and check every original extrusion before offering it.
  const model = probe(changes, original.roles);
  if (!model || Object.keys(changes).some(key => changes[key] * model.fitted <= cfg[key] * original.fitted)) return null;
  const { plateW, plateH } = model.info;
  return { changes, plateW, plateH };
}
