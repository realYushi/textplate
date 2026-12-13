import { createInkpath, createInkpathWorker } from './index.js';

async function load(name) {
  const response = await fetch(name);
  if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
  return response;
}

function check(actual, expected, i) {
  const keys = Object.keys(expected).sort();
  if (Object.keys(actual).length !== keys.length || JSON.stringify(actual, keys) !== JSON.stringify(expected, keys)) {
    throw new Error('Mismatch at case ' + i);
  }
}

async function rejects(promise, type = Error) {
  try { await promise; } catch (error) {
    if (error instanceof type) return;
    throw error;
  }
  throw new Error('Unexpected success');
}

function percentile(times, fraction) {
  return +times.toSorted((a, b) => a - b)[Math.ceil(times.length * fraction) - 1].toFixed(2);
}

async function run() {
  const cases = await (await load('cases')).json();
  const raw = await (await load('raw')).blob();
  const gzip = await (await load('gzip')).blob();
  const open = {
    sync: async () => createInkpath(await raw.arrayBuffer()),
    worker: () => createInkpathWorker(gzip, { gzip: true }),
  };
  const runs = [];
  for (let round = 0; round < 5; round++) {
    for (const mode of ['sync', 'worker']) {
      const start = performance.now();
      const engine = await open[mode]();
      const ready = performance.now();
      const times = [];
      try {
        for (let i = 0; i < cases.length; i += 24) {
          const { polys, expected } = cases[i];
          const t = performance.now();
          const actual = await engine.assess(polys);
          const end = performance.now();
          times.push(end - t);
          check(actual, expected, i);
        }
        const startup = ready - start;
        runs.push({ mode, startup, firstResult: startup + times[0], count: times.length,
          p50: percentile(times, 0.5), p95: percentile(times, 0.95), max: percentile(times, 1) });
      } finally {
        engine.terminate?.();
      }
    }
  }

  await rejects(createInkpathWorker(new Uint8Array()));
  const engine = await open.worker();
  const times = [];
  try {
    await rejects(engine.assess([]), RangeError);
    for (const [i, { polys, expected }] of cases.entries()) {
      const t = performance.now();
      const actual = await engine.assess(polys);
      times.push(performance.now() - t);
      check(actual, expected, i);
    }
    const pair = await Promise.all(cases.slice(0, 2).map(c => engine.assess(c.polys)));
    pair.forEach((actual, i) => check(actual, cases[i].expected, i));
    const pending = engine.assess(cases[0].polys);
    engine.terminate();
    await rejects(pending);
    await rejects(engine.assess([]));
  } finally {
    engine.terminate();
  }
  return { browser: navigator.userAgent, raw: raw.size, gzip: gzip.size, runs,
    matched: times.length, failures: 0, p50: percentile(times, 0.5), p95: percentile(times, 0.95),
    max: percentile(times, 1), under50: times.filter(t => t < 50).length };
}

const output = document.querySelector('pre');
try {
  output.textContent = JSON.stringify(await run(), null, 2);
} catch (error) {
  output.textContent = 'FAILED: ' + error + '\n' + error.stack;
  throw error;
}
