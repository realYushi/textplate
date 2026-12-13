import { detailParts, sizeLocked } from './details.js';
import { createAssessment } from './print.js';

// Cancel even a running search on edit, but keep the action across a blur or
// change event that rebuilds the same design just before the click lands.
export function createDetailAdvice(cfg, rebuild, show, load, search) {
  let current;
  const key = () => JSON.stringify(cfg);
  const active = job => current === job && job.key === key();

  function invalidate() {
    if (current && !active(current)) {
      current.session?.destroy();
      current = undefined;
      show(null);
    }
  }

  function apply(job, proposal) {
    if (!active(job)) return;
    const before = {};
    for (const field of Object.keys(proposal.changes)) before[field] = cfg[field];
    Object.assign(cfg, proposal.changes);
    // The worker already built this exact config and checked every extrusion.
    // Keep Undo available even if rendering it subsequently fails.
    const resized = { key: key() };
    current = resized;
    show({ ...proposal, restore() {
      if (!active(resized)) return;
      Object.assign(cfg, before);
      rebuild();
    } });
    rebuild();
  }

  function assess(model) {
    if (current) return;
    const parts = detailParts(model.parts);
    if (!parts.length) return;
    const job = { key: key() };
    current = job;
    const design = JSON.parse(job.key);
    const original = { roles: parts.map(p => p.role), fitted: model.fitted };
    const { plateW, plateH } = model.info;
    let worker;

    async function advise(affected) {
      if (!affected.length || !active(job)) return;
      const warning = { affected, locked: sizeLocked(design), plateW, plateH };
      if (warning.locked) return show(warning);
      show({ ...warning, searching: true });
      let proposal;
      try {
        proposal = await search(worker, design, affected, original);
      } catch { /* The estimate still stands if resizing isn't available. */ }
      if (!active(job)) return;
      if (proposal) show({ ...warning, proposal, apply: () => apply(job, proposal) });
      else show({ ...warning, unavailable: proposal === undefined });
    }

    job.session = createAssessment(async () => worker = await load(), state => {
      if (state.status === 'ready') advise(state.result).finally(() => job.session.destroy());
    });
    job.session.edit({ parts });
  }
  return { invalidate, assess };
}
