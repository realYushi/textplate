import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../web/designer/session.ts';
import { restore, toModel } from './product.ts';

const sample = { version: 1, product: 'plate', options: { text: 'Māia', palette: 'ocean', icon: '' } };

test('saved options retain the product, lettering and colours', () => {
  const saved = restore(JSON.stringify(sample));
  assert.deepEqual(saved, sample);
  assert.equal(toModel(saved).baseColor, '#165960');
  assert.equal(toModel(saved).ring, false);
  for (const options of [{ palette: '__proto__' }, { icon: 'unknown' }, { text: ' ' }]) {
    assert.throws(() => restore(JSON.stringify({ ...sample, options: { ...sample.options, ...options } })));
  }
  assert.throws(() => restore(JSON.stringify({ ...sample, version: 2 })));
});

test('late responses cannot display or download an earlier design', async () => {
  const sent = [], files = [];
  let state;
  const worker = { postMessage: message => sent.push(message), terminate() {} };
  const session = createSession(worker, next => state = next, file => files.push(file));
  const edit = async text => {
    session.edit({ text });
    await new Promise(resolve => setTimeout(resolve, 120));
    return sent.at(-1).id;
  };
  const first = await edit('Olivia');
  const last = await edit('Māia');
  worker.onmessage({ data: { id: first, preview: 'old' } });
  assert.equal(state.status, 'building');
  worker.onmessage({ data: { id: last, preview: 'new' } });
  worker.onmessage({ data: { id: first, error: 'old' } });
  assert.equal(state.preview, 'new');
  session.export3MF();
  assert.deepEqual(sent.at(-1), { id: last, export: true });
  worker.onmessage({ data: { id: first, file: 'old' } });
  worker.onmessage({ data: { id: last, file: 'new' } });
  assert.deepEqual(files, ['new']);
  session.edit({ text: '' });
  session.export3MF();
  assert.equal(sent.length, 3);
  session.destroy();
});
