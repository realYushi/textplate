import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createInkpath } from '@textplate/inkpath';

const lab = resolve(process.env.INKPATH_LAB || '../../../inkpath-lab', 'autotrial/facing');
const source = resolve(lab, 'candidate.wasm');
const local = '.local/inkpath.wasm';
const sha256 = 'bd15442448b68d403d0c01ade8880db298cea644058583b1c127d6490f72cb2b';

async function checked(path, expected) {
  const bytes = await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Unexpected SHA-256 for ' + path);
  return bytes;
}

if (process.argv[2] === 'import') {
  const bytes = await checked(source, sha256);
  await createInkpath(bytes);
  const gzip = gzipSync(bytes, { level: 9 });
  assert.ok(gunzipSync(gzip).equals(bytes), 'Gzip round trip failed');
  await mkdir('.local', { recursive: true, mode: 0o700 });
  await writeFile(local, bytes, { mode: 0o600 });
  await writeFile(local + '.gz', gzip, { mode: 0o600 });
  console.log('WASM bytes:', bytes.length, 'gzip bytes:', gzip.length);
  const provenance = { source, sha256, profile: '0.4A', distribution: 'Local use only' };
  await writeFile('.local/provenance.json', JSON.stringify(provenance, null, 2) + '\n', { mode: 0o600 });
  console.log('Imported verified engine into ' + local);
} else if (['verify', 'benchmark'].includes(process.argv[2])) {
  const bytes = await checked(local, sha256);
  const manifest = await readFile(resolve(lab, 'evaluation.sha256'), 'utf8');
  async function fixture(name) {
    const line = manifest.split('\n').find(row => row.endsWith('  ' + name));
    assert.ok(line, 'Missing checksum for ' + name);
    return JSON.parse(await checked(resolve(lab, name), line.slice(0, 64)));
  }
  const inputs = await fixture('test.json');
  const expected = await fixture('new.json');
  assert.equal(inputs.length, 576);
  assert.equal(expected.length, inputs.length);
  const cases = inputs.map(({ polys }, i) => ({ polys, expected: { ...expected[i], profile: '0.4A', advisory: true } }));
  if (process.argv[2] === 'benchmark') {
    const gzip = await readFile(local + '.gz');
    assert.ok(gunzipSync(gzip).equals(bytes), 'Incorrect local gzip');
    const { benchmark } = await import('./benchmark.mjs');
    await benchmark(bytes, gzip, cases);
  } else {
    const inkpath = await createInkpath(bytes);
    for (const [i, { polys, expected }] of cases.entries()) {
      assert.deepEqual(inkpath.assess(polys), expected, 'Mismatch at case ' + i);
    }
    console.log('Matched all fields for ' + inputs.length + ' frozen predictions.');
  }
} else {
  throw new Error('Expected import, verify or benchmark');
}
