import assert from 'node:assert/strict';
import test from 'node:test';
import { createInkpath, createInkpathWorker } from '@textplate/inkpath';

const shell = [[-1, 0], [3, 0], [3, 4], [-1, 4]];
const hole = [[0, 1], [1, 1], [1, 2]];
const island = [[5, 0], [6, 0], [6, 1]];

// Synthetic ABI peer. No model or reference artwork is needed for these tests.
function engine(t, predict) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const exports = {
    memory,
    alloc: () => 8,
    assess(length) {
      const output = predict(Array.from(new Float64Array(memory.buffer, 8, length)));
      if (!output) return 0;
      memory.grow(1);
      new Float64Array(memory.buffer, 8).set(output);
      return 8;
    },
  };
  t.mock.method(WebAssembly, 'instantiate', async () => ({ instance: { exports } }));
  return createInkpath(new Uint8Array());
}

test('passes millimetres in shell and hole order and returns independent advisories', async t => {
  const inkpath = await engine(t, input => {
    if (input.length === 10) return [6, 0.98, 0, 0, 0, 0.98];
    assert.deepEqual(input, [2, 4, -1, 0, 3, 0, 3, 4, -1, 4,
      3, 0, 1, 1, 1, 1, 2, 1, 3, 5, 0, 6, 0, 6, 1]);
    return [8, 0.96, 0, 1, 1, 0.96, 0.72, 0.96];
  });
  const first = inkpath.assess([[shell, hole], [island]]);
  assert.deepEqual(inkpath.assess([[shell]], '0.4A'), {
    profile: '0.4A', advisory: true, coverage: 0.98, missing: 0, blocked: 0,
    review: false, fractions: [0.98],
  });
  assert.deepEqual(first, {
    profile: '0.4A', advisory: true, coverage: 0.96, missing: 0, blocked: 1,
    review: true, fractions: [0.96, 0.72, 0.96],
  });
});

test('rejects other profiles, malformed coordinates and oversized artwork', async t => {
  const inkpath = await engine(t, () => assert.fail('unexpected prediction'));
  assert.throws(() => inkpath.assess([[shell]], '0.2A'), RangeError);
  for (const invalid of [null, 'svg', [], [[]], [[[]]], [[shell.slice(0, 2)]],
    [[[[0, 0], [1, 1], [2, 2]]]], [[new Array(100001)]]]) {
    assert.throws(() => inkpath.assess(invalid), { name: /^(Type|Range)Error$/ });
  }
  for (const point of [[1], [1, 2, 3], [NaN, 0], [0, Infinity], ['2', 1], [100000, 0]]) {
    assert.throws(() => inkpath.assess([[[...shell, point]]]), { name: /^(Type|Range)Error$/ });
  }
});

test('fails rather than returning advice on budget errors or invalid output', async t => {
  const responses = [null, [5, 1, 0, 0, 0], [6, NaN, 0, 0, 0, 1], [6, 1, 0, 0, 0, 2]];
  const inkpath = await engine(t, () => responses.shift());
  assert.throws(() => inkpath.assess([[shell]]), RangeError);
  for (let i = 0; i < 3; i++) assert.throws(() => inkpath.assess([[shell]]), Error);
});

test('rejects unrelated WebAssembly modules', async () => {
  const empty = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  await assert.rejects(createInkpath(empty), TypeError);
});

// Exercise the client independently of browser scheduling and private assets.
function mockWorker(t) {
  const worker = { messages: [], postMessage(message) { this.messages.push(structuredClone(message)); },
    terminate: t.mock.fn() };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  globalThis.Worker = class { constructor() { return worker; } };
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else delete globalThis.Worker;
  });
  return worker;
}

test('routes overlapping worker calls and rejects pending and future calls on termination', async t => {
  const worker = mockWorker(t);
  const opening = createInkpathWorker(new Uint8Array());
  worker.onmessage({ data: { id: worker.messages[0].id } });
  const engine = await opening;
  const a = engine.assess([[shell]]);
  const b = engine.assess([], 'wrong');
  worker.onmessage({ data: { id: worker.messages[2].id, error: new RangeError() } });
  worker.onmessage({ data: { id: worker.messages[1].id, result: { coverage: 0.9 } } });
  await assert.rejects(b, RangeError);
  assert.deepEqual(await a, { coverage: 0.9 });
  await assert.rejects(engine.assess(() => {}), { name: 'DataCloneError' });
  const pending = [engine.assess([[shell]]), engine.assess([[island]])];
  engine.terminate();
  engine.terminate();
  await Promise.all([...pending, engine.assess([[shell]])].map(p => assert.rejects(p, /terminated/)));
  assert.equal(worker.terminate.mock.callCount(), 1);
});

test('cleans up after startup failure and rejects all requests on worker failure', async t => {
  const worker = mockWorker(t);
  const broken = createInkpathWorker(new Uint8Array());
  worker.onmessage({ data: { id: worker.messages[0].id, error: new TypeError() } });
  await assert.rejects(broken, TypeError);
  assert.equal(worker.terminate.mock.callCount(), 1);
  const opening = createInkpathWorker(new Uint8Array());
  worker.onmessage({ data: { id: worker.messages[1].id } });
  const engine = await opening;
  const calls = [engine.assess([[shell]]), engine.assess([[island]])];
  worker.onerror({ message: 'worker failed' });
  await Promise.all([...calls, engine.assess([[shell]])].map(p => assert.rejects(p, /worker failed/)));
});
