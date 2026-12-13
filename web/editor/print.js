import { bounds } from '../engine/geometry.js';

// A part is one extrusion with disjoint [shell, ...holes] polygons in mm.
// Keep stacked slabs separate. Unioning them would fill recesses and lettering.
const labels = {
  text: 'Raised text', icon: 'Raised icons', inlay: 'Text inlay',
  text_inlay: 'Text inlay', icon_inlay: 'Icon inlay', plate_top: 'Engraved plate', base: 'Base',
};

export function footprints(parts) {
  const counts = new Map();
  return parts.map(({ name, polys, z0, z1, color }) => {
    const index = counts.get(name) ?? 0;
    counts.set(name, index + 1);
    return {
      id: name + index, name, polys, color,
      label: `${labels[name] ?? name} · Z ${+z0.toFixed(2)} to ${+z1.toFixed(2)} mm`,
    };
  });
}

// Fractions use input order, including the holes after each outer ring.
export function regions(polys, fractions) {
  let index = 0;
  return polys.flatMap(polygon => polygon.map((ring, i) => ({
    ring, hole: i > 0, fraction: fractions[index++],
  })));
}

// Use the original coordinates for both panes, even when an entire solid vanishes.
export function comparisonView(box, ring) {
  const focus = ring ? bounds([[ring]]) : box;
  const pad = ring ? Math.max(0.5, Math.max(focus.w, focus.h) * 0.12) : 0;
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
  return createInkpathWorker(source, { gzip: !file || /\.gz$/i.test(file.name) });
}
