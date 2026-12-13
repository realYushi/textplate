import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { buildModel, DEFAULTS } from '../core.js';
import { detailLoss } from './nozzle.js';
import { checkDetails, detailParts, suggestResize } from './details.js';
import { createDetailAdvice } from './detailAdvice.js';

const self = {};
const read = path => readFileSync(new URL(path, import.meta.url));
runInNewContext(read('../libs/clipper.js').toString(), { self, navigator: { userAgent: 'node' } });
globalThis.ClipperLib = self.ClipperLib;
runInNewContext(read('../libs/opentype.min.js').toString(), self);
const face = name => self.opentype.parse(Uint8Array.from(read(`../../textplate/fonts/${name}.ttf`)).buffer);
const font = face('DynaPuff');
const emojiFont = face('NotoEmoji');
emojiFont.__emoji = true;
const build = cfg => buildModel(cfg, font, { emojiFont });
const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const plate = [rect(0, 0, 10, 10)];

test('coverage and component checks use strict lab boundaries independently', () => {
  assert.equal(detailLoss([plate], [[rect(0, 0, 9.5, 10)]]).review, false);
  assert.equal(detailLoss([plate], [[rect(0, 0, 9.499, 10)]]).review, true);
  const lost = detailLoss([plate, [rect(11, 0, 0.2, 1)]]);
  assert.ok(lost.coverage > 0.95 && lost.review);
  assert.equal(lost.missing, 1);
  assert.equal(detailLoss([plate, [rect(11, 0, 0.1, 0.1)]], [plate]).review, false);
  const two = [plate, [rect(11, 0, 1, 1)]];
  assert.equal(detailLoss(two, [plate, [rect(11, 0, 0.5, 1)]]).review, false);
  assert.equal(detailLoss(two, [plate, [rect(11, 0, 0.499, 1)]]).missing, 1);
});

test('blocked holes exclude nested material, small artifacts and exactly half-filled gaps', () => {
  const hole = w => [plate[0], rect(1, 1, w, 1).reverse()];
  assert.equal(detailLoss([hole(1)], [hole(0.5)]).review, false);
  assert.equal(detailLoss([hole(1)], [hole(0.499)]).blocked, 1);
  assert.equal(detailLoss([hole(0.01)], [plate]).blocked, 0);
  assert.equal(detailLoss([hole(0.2)]).blocked, 1);
  const island = [hole(1), [rect(1.1, 1.1, 0.8, 0.8)]];
  assert.equal(detailLoss(island, island).review, false);
});

function inspect(cfg) {
  const model = build(cfg);
  const parts = detailParts(model.parts);
  const original = { roles: parts.map(p => p.role), fitted: model.fitted };
  return { affected: checkDetails(parts), original, model };
}

test('the example and ordinary text stay quiet, and base-only engravings are skipped', () => {
  assert.deepEqual(inspect(DEFAULTS).affected, []);
  assert.deepEqual(inspect({ text: 'Hello', sizeLine1: 3 }).affected, []);
  assert.deepEqual(inspect({ text: '⭐', mode: 'engraved', inlay: false }).original.roles, []);
});

for (const [name, overrides, affected, changes] of [
  ['text', { text: '⭐' }, ['text'], { sizeLine1: 10.75 }],
  ['icon', { text: 'Hi', icons: { right: '🐱' } }, ['icon'], { iconSize: 11.5 }],
  ['both inlays', { text: '⭐', mode: 'engraved', icons: { left: '⭐' }, iconSize: 4 }, ['text', 'icon'], { sizeLine1: 10.75, iconSize: 11.5 }],
]) {
  test(`a verified resize for ${name} clears detail and stroke warnings without changing other controls`, () => {
    const cfg = { ...DEFAULTS, ...overrides };
    const before = structuredClone(cfg);
    const result = inspect(cfg);
    assert.deepEqual(result.affected, affected);
    const proposal = suggestResize(cfg, affected, result.original, build);
    assert.deepEqual(cfg, before);
    assert.deepEqual(proposal.changes, changes);
    const after = inspect({ ...cfg, ...proposal.changes });
    assert.deepEqual(after.affected, []);
    assert.deepEqual(after.model.thin, {});
    assert.equal(after.model.info.plateW, proposal.plateW);
    assert.equal(after.model.info.plateH, proposal.plateH);
    assert.ok(proposal.plateW > result.model.info.plateW);
  });
}

test('fixed dimensions, manual scaling, width fitting and growth limits prevent unsafe proposals', () => {
  for (const pin of [{ targetWidth: 40 }, { targetH: 20 }, { targetZ: 3 }, { scale: 0.6 }]) {
    assert.equal(suggestResize({ ...DEFAULTS, ...pin }, ['text'], {}, assert.fail), null);
  }
  for (const limits of [{ sizeLine1: 3 }, { maxWidth: 30 }]) {
    const cfg = { ...DEFAULTS, text: '🎂', ...limits };
    const { affected, original } = inspect(cfg);
    assert.deepEqual(affected, ['text']);
    assert.equal(suggestResize(cfg, affected, original, build), null);
  }
});

test('the complete proposal must still preserve the other extrusion', () => {
  const cfg = { ...DEFAULTS, text: '⭐' };
  const original = { roles: ['text', 'icon'], fitted: 1 };
  const text = { name: 'text', polys: [plate] };
  const icon = { name: 'icon', polys: [[rect(0, 0, 0.2, 5)]] };
  for (const parts of [[text], [text, icon]]) {
    const rebuild = () => ({ parts, thin: {}, fitted: 1, info: { plateW: 32, plateH: 15 } });
    assert.equal(suggestResize(cfg, ['text'], original, rebuild), null);
  }
});

function editing(t, search) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cfg = { ...DEFAULTS, text: '⭐' };
  const worker = { assess: ({ parts }) => checkDetails(parts), terminate: t.mock.fn() };
  let notice;
  const controller = createDetailAdvice(cfg, () => controller.invalidate(), state => notice = state, () => worker, search);
  const model = build(cfg);
  const settle = async () => {
    controller.assess(model);
    t.mock.timers.tick(500);
    await setImmediate();
  };
  return { cfg, worker, settle, invalidate: controller.invalidate, get notice() { return notice; } };
}

test('warns while searching, never auto-applies and discards a late search on edit', async t => {
  const pending = Promise.withResolvers();
  const e = editing(t, () => pending.promise);
  await e.settle();
  assert.equal(e.notice.searching, true);
  assert.equal(e.cfg.sizeLine1, 8);
  e.cfg.text = 'Hello';
  e.invalidate();
  assert.equal(e.worker.terminate.mock.callCount(), 1);
  pending.resolve({ changes: { sizeLine1: 12 } });
  await setImmediate();
  assert.equal(e.notice, null);
});

test('a failed search keeps the warning without offering an unverified resize', async t => {
  const e = editing(t, async () => { throw new Error('font unavailable'); });
  await e.settle();
  assert.deepEqual(e.notice.affected, ['text']);
  assert.equal(e.notice.unavailable, true);
  assert.equal(e.notice.apply, undefined);
  assert.equal(e.cfg.sizeLine1, 8);
});

test('one click applies, undo restores, and old actions cannot overwrite a later edit', async t => {
  const e = editing(t, () => ({ changes: { sizeLine1: 10.75 } }));
  const before = structuredClone(e.cfg);
  await e.settle();
  const old = e.notice;
  e.invalidate(); // Blur without a design change.
  old.apply();
  assert.equal(e.cfg.sizeLine1, 10.75);
  e.notice.restore();
  assert.deepEqual(e.cfg, before);
  old.apply();
  assert.deepEqual(e.cfg, before);
  await e.settle();
  e.notice.apply();
  const undo = e.notice.restore;
  e.cfg.sizeLine1 = 12;
  e.invalidate();
  undo();
  assert.equal(e.cfg.sizeLine1, 12);
  assert.equal(e.notice, null);
});
