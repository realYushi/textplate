import { bounds } from '../engine/geometry.js';
import { detailParts } from './details.js';

// Paint upper faces last. A pocket can split the base into several slabs,
// and the engraved top sits above the inlays despite preceding them in parts.
export function assembledPlate(parts) {
  const layers = parts.filter(p => p.polys.length).sort((a, b) => a.z1 - b.z1);
  const box = bounds(layers.flatMap(p => p.polys));
  if (!(box.w > 0 && box.h > 0 && Number.isFinite(box.w + box.h))) return null;
  const top = layers.findLast(p => p.name === 'plate_top' || p.name === 'base');
  return { layers, box, top, details: detailParts(parts) };
}

export async function assessDetails(worker, details) {
  const results = {};
  for (const { role, polys } of details) {
    try {
      results[role] = await worker.assess(polys);
    } catch (error) {
      if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      results[role] = null;
    }
  }
  return results;
}

// Fractions follow each detail's own shell / hole input order. Only expose
// openings in the upper shell, never blind magnet pockets on the underside.
export function regions({ details, top }, results) {
  const outlines = [];
  for (const { role, polys } of details) {
    const fractions = results?.[role]?.fractions;
    let i = 0;
    for (const polygon of polys) {
      for (const [index, ring] of polygon.entries()) {
        const fraction = fractions?.[i++];
        outlines.push({ ring, label: role === 'icon' ? 'Icon' : 'Text', hole: index > 0, fraction });
      }
    }
  }
  for (const polygon of top?.polys ?? []) {
    for (const ring of polygon.slice(1)) outlines.push({ ring, label: 'Plate', hole: true });
  }
  return outlines;
}

export function comparisonView(box, ring) {
  const focus = ring ? bounds([[ring]]) : box;
  const pad = ring ? Math.max(1, Math.max(focus.w, focus.h) * 0.5) : 0;
  return [focus.x0 - pad, -focus.y1 - pad, focus.w + 2 * pad, focus.h + 2 * pad].join(' ');
}

// Each assessment owns one worker while the preview is open. Only the latest
// edit can queue behind a prediction. Colour-only rebuilds reuse the result.
export function createAssessment(load, show) {
  const cache = new Map();
  const controller = new AbortController();
  let worker, wanted, timer;
  let running = false;

  function remember(key, state) {
    if (cache.size === 8) cache.delete(cache.keys().next().value);
    cache.set(key, state);
  }

  async function run() {
    timer = undefined;
    if (running) return;
    running = true;
    let job = wanted;
    try {
      worker ??= await load(controller.signal);
      if (controller.signal.aborted) return worker.terminate();
      if (!wanted || timer) return;
      job = wanted;
      show({ status: 'assessing' });
      const result = await worker.assess(job.polys);
      if (controller.signal.aborted) return;
      const state = { status: 'ready', result };
      remember(job.key, state);
      if (wanted?.key === job.key) {
        clearTimeout(timer);
        wanted = undefined;
        show(state);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const unsupported = worker && (error instanceof RangeError || error instanceof TypeError);
      const status = !worker ? 'model' : unsupported ? 'unsupported' : 'failed';
      if (!unsupported) {
        worker?.terminate();
        worker = undefined;
      }
      if (wanted === job) {
        wanted = undefined;
        if (unsupported) remember(job.key, { status });
        show({ status });
      }
    } finally {
      running = false;
      if (wanted && !timer) run();
    }
  }

  return {
    edit(polys) {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      wanted = undefined;
      show({ status: 'waiting' });
      if (!polys) return;
      const key = JSON.stringify(polys);
      if (cache.has(key)) return show(cache.get(key));
      wanted = { key, polys };
      timer = setTimeout(run, 220);
    },
    destroy() {
      if (controller.signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      wanted = undefined;
      worker?.terminate();
    },
  };
}

// createAssessment serializes calls, so only one reply can be outstanding.
export async function loadNozzle() {
  const { default: NozzleWorker } = await import('./nozzle.worker.js?worker&inline');
  const worker = new NozzleWorker();
  let cancel;
  return {
    assess(polys) {
      return new Promise((resolve, reject) => {
        cancel = reject;
        worker.onmessage = event => resolve(event.data);
        worker.onerror = worker.onmessageerror = reject;
        worker.postMessage(polys);
      });
    },
    terminate() {
      worker.terminate();
      cancel?.(new DOMException('Cancelled', 'AbortError'));
    },
  };
}

export async function loadInkpath(file, signal) {
  let source = file;
  if (!source) {
    const endpoint = import.meta.env.DEV && import.meta.env.INKPATH_ENDPOINT;
    if (!endpoint || location.hostname !== '127.0.0.1') throw new Error('Select a local model');
    const response = await fetch(endpoint, { method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal });
    if (!response.ok) throw new Error('Local model unavailable');
    source = await response.blob();
  }
  const { createInkpathWorker } = await import('@textplate/inkpath');
  signal.throwIfAborted();
  const worker = await createInkpathWorker(source, { gzip: !file || /\.gz$/i.test(file.name) });
  return { assess: details => assessDetails(worker, details), terminate: () => worker.terminate() };
}
