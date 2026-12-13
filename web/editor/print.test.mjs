import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { localInkpath } from '../inkpath-dev.js';
import { bounds } from '../engine/geometry.js';
import { estimateLayers, nozzleEstimate } from './nozzle.js';
import { assembledPlate, assessDetails, comparisonView, createAssessment, regions } from './print.js';

const self = {};
runInNewContext(readFileSync(new URL('../libs/clipper.js', import.meta.url), 'utf8'), { self, navigator: { userAgent: 'node' } });
globalThis.ClipperLib = self.ClipperLib;

test('automatic loading requires explicit development opt-in and a same-origin loopback POST', async () => {
  const dev = { command: 'serve', mode: 'development' };
  assert.equal(localInkpath(dev, '0'), false);
  assert.equal(localInkpath({ ...dev, command: 'build' }, '1'), false);
  assert.equal(localInkpath({ ...dev, mode: 'production' }, '1'), false);
  assert.equal(localInkpath({ ...dev, isPreview: true }, '1'), false);
  const plugin = localInkpath(dev, '1');
  assert.equal(plugin.config().server.host, '127.0.0.1');
  let handle;
  const address = { address: '127.0.0.1', port: 5173 };
  plugin.configureServer({
    httpServer: { address: () => address },
    middlewares: { use: fn => handle = fn },
  });
  const headers = { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-origin' };
  async function refused(overrides) {
    const res = {
      setHeader() {}, writeHead(status) { this.status = status; return this; }, end() {},
    };
    await handle({
      url: '/__inkpath', method: 'POST', headers, socket: { remoteAddress: '127.0.0.1' }, ...overrides,
    }, res);
    assert.equal(res.status, 403);
  }
  await refused({ method: 'GET' });
  await refused({ headers: { ...headers, host: 'example.org:5173' } });
  await refused({ headers: { ...headers, origin: 'http://127.0.0.1:5174' } });
  await refused({ headers: { ...headers, 'sec-fetch-site': 'cross-site' } });
  await refused({ socket: { remoteAddress: '192.0.2.1' } });
  address.address = '0.0.0.0';
  await refused({});
});

const square = size => [[[[0, 0], [size, 0], [size, size], [0, size]]]];
const result = { review: true, coverage: 0.91 };

const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

test('one frame retains the lug, two icons and text at their physical positions even when a stroke disappears', () => {
  const hole = rect(-7, 0, 2, 2).reverse();
  const base = { name: 'base', z1: 2, color: '#ee2233', polys: [[rect(-8, -1, 20, 7), hole]] };
  const icons = { name: 'icon', z1: 2.4, color: '#113355', polys: [[rect(-4, 1, 2, 2)], [rect(8, 1, 2, 2)]] };
  const text = { name: 'text', z1: 3, color: '#ffffff', polys: [[rect(0, 0, 0.2, 3)]] };
  const plate = assembledPlate([text, base, icons]);
  assert.deepEqual(plate.layers, [base, icons, text]);
  const printed = estimateLayers(plate.layers.map(layer => layer.polys));
  assert.equal(printed[0][0].length, 2);
  assert.deepEqual(printed[1].map(poly => bounds([poly]).x0).sort((a, b) => a - b), [-4, 8]);
  assert.deepEqual(printed[2], []);
  assert.equal(comparisonView(plate.box), '-8 -6 20 7');
  assert.equal(regions(plate).length, 4);
  assert.equal(regions(plate).at(-1).ring, hole);
  assert.equal(text.polys.length, 1);
});

test('a bridge covers a blind pocket and the engraved surface masks the inlays, not the reverse', () => {
  const base = { name: 'base', z1: 1, polys: square(10) };
  const pocket = { ...base, z1: 0.5, polys: [[rect(0, 0, 10, 10), rect(3, 3, 4, 4).reverse()]] };
  const recess = rect(2, 2, 1, 2).reverse();
  const top = { name: 'plate_top', z1: 2, polys: [[rect(0, 0, 10, 10), recess]] };
  const text = { name: 'text_inlay', z1: 1.2, polys: [[rect(2, 2, 1, 2)]] };
  const icon = { name: 'icon_inlay', z1: 1.2, polys: [[rect(6, 2, 1, 2)]] };
  assert.deepEqual(assembledPlate([pocket, base, top, text, icon]).layers, [pocket, base, text, icon, top]);
  const engraved = assembledPlate([pocket, base, top]);
  assert.deepEqual(engraved.details, []);
  assert.deepEqual(regions(engraved).map(r => r.ring), [recess]);
  assert.equal(assembledPlate([]), null);
});

test('Inkpath only receives relief polygons and unsupported text does not suppress icon advice', async () => {
  const hole = rect(1, 1, 2, 2).reverse();
  const text = { name: 'inlay', z1: 2, polys: square(5) };
  const icon = { name: 'icon_inlay', z1: 2, polys: [[rect(0, 0, 4, 4), hole], [rect(6, 0, 1, 1)]] };
  const plate = assembledPlate([{ name: 'base', z1: 1, polys: square(100) }, text, icon]);
  const calls = [];
  const advice = await assessDetails({ assess(polys) {
    calls.push(polys);
    if (polys === text.polys) throw new RangeError();
    return { fractions: [1, 0.4, 0.7] };
  } }, plate.details);
  assert.deepEqual(calls, [text.polys, icon.polys]);
  assert.equal(advice.text, null);
  assert.deepEqual(regions(plate, advice).map(r => r.fraction), [undefined, 1, 0.4, 0.7]);
  assert.equal(regions(plate, advice)[2].ring, hole);
  await assert.rejects(assessDetails({ assess() { throw new Error('worker stopped'); } }, plate.details));
});

test('the nozzle removes thin strokes without rescaling adjacent solids', () => {
  const thin = [rect(-5, 0, 0.2, 3)];
  const bead = [rect(0, 0, 0.4, 3)];
  assert.deepEqual(nozzleEstimate([thin]), []);
  const polys = [thin, bead];
  const original = structuredClone(polys);
  const printed = nozzleEstimate(polys);
  assert.equal(printed.length, 1);
  assert.equal(bounds(printed).x0, 0);
  assert.equal(bounds(printed).w, 0.4);
  assert.deepEqual(polys, original);
  assert.equal(comparisonView(bounds(polys)), '-5 -3 5.4 3');
});

test('the nozzle closes narrow gaps but keeps wider spaces and rounds corners', () => {
  const printed = nozzleEstimate([[rect(0, 0, 2, 2)], [rect(2.2, 0, 2, 2)], [rect(5, 0, 2, 2)]]);
  assert.deepEqual(printed.map(poly => bounds([poly]).w).sort(), [2, 4.2]);
  assert.ok(printed.every(([shell]) => shell.every(([x, y]) => x !== 0 || y !== 0)));
});

test('a pinhole closes while an open hole and its island remain inspectable', () => {
  const hole = rect(2, 2, 4, 4).reverse();
  const pinhole = rect(1, 1, 0.2, 0.2).reverse();
  const polys = [[rect(0, 0, 8, 8), hole, pinhole], [rect(3, 3, 2, 2)]];
  const printed = nozzleEstimate(polys);
  assert.equal(printed.length, 2);
  const [, opening] = printed.find(p => p.length === 2);
  assert.equal(bounds([[opening]]).w, 4);
  assert.equal(bounds([printed.find(p => p.length === 1)]).w, 2);
  assert.equal(comparisonView(bounds(polys), hole), '0 -8 8 8');
});

function preview(t, assess, start) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = { assess: t.mock.fn(assess), terminate: t.mock.fn() };
  const load = t.mock.fn(start ?? (() => worker));
  const states = [];
  const session = createAssessment(load, state => states.push(state));
  t.after(() => session.destroy());
  async function settle() {
    t.mock.timers.tick(500);
    await setImmediate();
  }
  return { ...session, worker, load, states, settle };
}

test('debounces edits, reuses identical geometry across colours and bounds the cache', async t => {
  const p = preview(t, () => result);
  p.edit(square(1));
  p.edit(square(2));
  assert.equal(p.load.mock.callCount(), 0);
  await p.settle();
  assert.deepEqual(p.worker.assess.mock.calls.map(c => c.arguments[0]), [square(2)]);
  p.edit(structuredClone(square(2)));
  assert.equal(p.states.at(-1).result, result);
  await p.settle();
  assert.equal(p.worker.assess.mock.callCount(), 1);
  for (let i = 3; i <= 10; i++) {
    p.edit(square(i));
    await p.settle();
  }
  p.edit(square(2));
  await p.settle();
  assert.equal(p.worker.assess.mock.callCount(), 10);
  assert.equal(p.load.mock.callCount(), 1);
});

for (const late of ['resolve', 'reject']) {
  test(`only the latest design appears when a stale call finishes with ${late}`, async t => {
    const first = Promise.withResolvers();
    const p = preview(t, polys => polys[0][0][1][0] === 1 ? first.promise : result);
    for (const n of [1, 2, 3]) {
      p.edit(square(n));
      await p.settle();
    }
    assert.equal(p.worker.assess.mock.callCount(), 1);
    first[late](new RangeError());
    await p.settle();
    assert.deepEqual(p.worker.assess.mock.calls.map(c => c.arguments[0]), [square(1), square(3)]);
    assert.deepEqual(p.states.filter(s => s.result || s.status === 'unsupported'), [{ status: 'ready', result }]);
    p.edit(null);
    assert.equal(p.states.at(-1).result, undefined);
  });
}

test('unsupported designs clear advice and a failed worker can be restarted', async t => {
  const p = preview(t, ([polygon]) => {
    if (polygon[0][1][0] === 2) throw new RangeError();
    if (polygon[0][1][0] === 3) throw new Error();
    return result;
  });
  for (const [size, status] of [[1, 'ready'], [2, 'unsupported'], [2, 'unsupported'], [3, 'failed'], [4, 'ready']]) {
    p.edit(square(size));
    await p.settle();
    assert.equal(p.states.at(-1).status, status);
  }
  assert.equal(p.worker.assess.mock.callCount(), 4);
  assert.equal(p.load.mock.callCount(), 2);
  assert.equal(p.worker.terminate.mock.callCount(), 1);
});

test('closing during startup aborts the load and disposes a late worker', async t => {
  const start = Promise.withResolvers();
  const p = preview(t, () => result, () => start.promise);
  p.edit(square(1));
  await p.settle();
  p.destroy();
  assert.ok(p.load.mock.calls[0].arguments[0].aborted);
  start.resolve(p.worker);
  await p.settle();
  assert.equal(p.worker.terminate.mock.callCount(), 1);
  assert.equal(p.worker.assess.mock.callCount(), 0);
});

test('closing with a prediction outstanding publishes no result or error', async t => {
  const pending = Promise.withResolvers();
  const p = preview(t, () => pending.promise);
  p.edit(square(1));
  await p.settle();
  const count = p.states.length;
  p.destroy();
  p.edit(square(2));
  pending.reject(new Error());
  await p.settle();
  assert.equal(p.worker.terminate.mock.callCount(), 1);
  assert.equal(p.states.length, count);
});
