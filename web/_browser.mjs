const assert = (await import('node:assert/strict')).default;
const { execFileSync } = await import('node:child_process');
const { createServer } = await import('node:http');
// Use a fresh origin so the test never reads or overwrites a saved design.
const bundle = await fetch('http://127.0.0.1:8176/textplate.html');
assert.ok(bundle.ok, 'Build web/dist and serve it on port 8176');
const html = await bundle.text();
const server = createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const task = await taskSpace('Textplate mobile polish');
const page = task.page('p1');
const resize = (width, height) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
try {
  await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await resize(320, 568);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__kgChips?.().length === 3);
  await page.fill('#text', '');
  await page.waitForFunction(() => document.querySelector('#btn3mf').disabled);
  for (const [text, message] of [['王芳', 'Unsupported character'], ['W'.repeat(32), '180 mm']]) {
    await page.fill('#text', text);
    await page.waitForFunction(s => document.querySelector('#warnbox').innerText.includes(s), message);
    assert.ok(await page.evaluate(() => ['btn3mf', 'btnStl', 'btnObj'].every(id => document.getElementById(id).disabled)));
  }
  await page.fill('#text', '⭐');
  await page.waitForSelector('.strip button');
  await resize(667, 375);
  await page.click('text="Print Preview"');
  await page.waitForSelector('svg[aria-label*="Estimated print"]');
  for (const [w, h] of [[667, 375], [568, 320], [320, 480], [280, 320], [390, 844]]) {
    await resize(w, h);
    await page.waitForFunction(width => innerWidth === width, w);
    const visible = await page.evaluate(() => {
      const svg = document.querySelector('svg[aria-label*="assembled plate"]');
      const clip = svg.closest('.content').getBoundingClientRect();
      const r = svg.getBoundingClientRect();
      return r.height > 40 && r.top >= clip.top && r.bottom <= clip.bottom &&
        r.left >= 0 && r.right <= innerWidth && clip.bottom <= innerHeight;
    });
    assert.ok(visible, 'Plate clipped at ' + w + 'x' + h);
  }
  await page.click('text="Original"');
  await page.selectOption('.tools select', { index: 1 });
  await page.click('text="Reset"');
  await page.click('text="Back to 3D"');
  await resize(320, 568);
  await page.fill('#text', 'Mia');
  await page.waitForFunction(() => !document.querySelector('#btn3mf').disabled && window.__kgChips().length === 3);
  const measurement = axis => page.evaluate(axis => window.__kgChips().find(c => c.axis === axis), axis);
  const edit = async axis => {
    const { x, y } = await measurement(axis);
    await page.dblclick('#cv', { position: { x, y } });
    await page.waitForSelector('#diminput', { state: 'visible' });
    return page.evaluate(() => document.querySelector('#diminput').valueAsNumber);
  };
  await page.press('#sizeLine1', 'Home');
  await page.waitForFunction(() => document.querySelector('#sizeLine1v').textContent.includes('3.00'));
  await edit('z');
  await page.fill('#diminput', '7.6');
  await page.press('#diminput', 'Enter');
  await page.waitForFunction(() => document.querySelector('#sizeLine1v').textContent.includes('6.00'));
  await page.press('#sizeLine1', 'ArrowRight');
  await page.waitForFunction(() => !document.querySelector('#btn3mf').disabled);
  assert.equal(await page.evaluate(() => document.querySelector('#sizeLine1v').textContent), '6.25 mm');
  await edit('z');
  await page.fill('#diminput', '4');
  await page.press('#diminput', 'Enter');
  let width = await edit('w');
  await page.press('#diminput', 'Escape');
  for (const side of [0, 1]) {
    const ends = await page.evaluate(() => window.__kgGrip());
    const start = ends[side], opposite = ends[1 - side];
    const end = { x: start.x + (opposite.x - start.x) / 10, y: start.y + (opposite.y - start.y) / 10 };
    const touch = (type, ...touchPoints) => page.cdp('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', start);
    await touch('touchMove', end);
    const preview = await page.evaluate(i => window.__kgGrip()[i], side);
    await touch('touchEnd');
    const actual = await edit('w');
    await page.press('#diminput', 'Escape');
    const label = side ? 'right' : 'left';
    assert.ok(Math.hypot(preview.x - end.x, preview.y - end.y) < 2, label + ' grip did not follow the drag');
    assert.ok(Math.abs(actual - width * 0.8) < 0.2, label + ' drag did not keep the preview width');
    width = actual;
  }
  const { x, y } = await measurement('w');
  for (let tap = 0; tap < 2; tap++) {
    await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await page.waitForSelector('#diminput', { state: 'visible' });
  await page.fill('#diminput', '60');
  await page.press('#diminput', 'Enter');
  assert.equal(await edit('w'), 60);
  await page.press('#diminput', 'Escape');
  await resize(1280, 850);
  const saved = page.waitForEvent('download');
  await page.click('#btnCfgSave');
  const filePath = await (await saved).path();
  await page.fill('#text', 'Temp');
  await resize(320, 568);
  await page.setInputFiles('#cfgFile', [filePath]);
  await page.waitForFunction(() => document.querySelector('#text')?.value === 'Mia' && window.__kgChips?.().length === 3);
  assert.equal(await edit('w'), 60);
  await page.press('#diminput', 'Escape');
  const grips = await page.evaluate(() => window.__kgGrip());
  assert.ok(grips.every(p => p.x >= 6 && p.x <= 314), 'Width grip clipped after enlargement');
  const slots = () => page.evaluate(() => [...document.querySelectorAll('.iconslot')].map(s => s.ariaLabel));
  const tiles = () => page.evaluate(() => [...document.querySelectorAll('#iconpick button')].map(b => b.dataset.icon));
  const before = await slots();
  const original = await tiles();
  await page.click('#btnShuffle');
  await page.waitForFunction(old => [...document.querySelectorAll('#iconpick button')].some((b,i) => b.dataset.icon !== old[i]), original);
  const rolled = await tiles();
  assert.equal(rolled.length, 40);
  assert.equal(new Set(rolled).size, 40);
  assert.deepEqual(await slots(), before);
  const icon = rolled.find(glyph => !before[0].includes(glyph));
  await page.click(`[data-icon="${icon}"]`);
  await page.waitForFunction(glyph => document.querySelector('#icontext').value === glyph, icon);
  for (const [w, h] of [[881, 660], [390, 844]]) {
    await resize(w, h);
    await page.waitForFunction(w => {
      const button = document.querySelector('#btn3mf');
      const box = button.getBoundingClientRect();
      return !!button.closest(w > 880 ? '.bar' : '.brand') && box.width > 0 && box.right <= w && box.bottom <= innerHeight;
    }, w);
  }
  await resize(667, 375);
  const divider = () => page.evaluate(() => document.querySelector('#gutter').getBoundingClientRect().top);
  const top = await divider();
  await page.mouse.move(180, top + 12);
  await page.mouse.down();
  await page.mouse.move(180, top - 18);
  await page.mouse.up();
  assert.ok(Math.abs(await divider() - (top - 30)) < 1, 'Landscape divider did not follow the pointer');
  await page.fill('#text', 'Mia!');
  await page.waitForFunction(() => !document.querySelector('#btn3mf').disabled);
  const pending = page.waitForEvent('download', { timeout: 15000 });
  await page.click('#btn3mf');
  const download = await pending;
  assert.equal(download.suggestedFilename(), 'mia.3mf');
  const file = await download.path();
  const model = execFileSync('unzip', ['-p', file, '3D/3dmodel.model'], { encoding: 'utf8', maxBuffer: 16000000 });
  assert.match(model, /<metadata name="Title">Mia!<\/metadata>/);
  assert.match(model, /<triangle /);
  assert.match(model, /name="icon"/);
  const xs = Array.from(model.matchAll(/<vertex x="([^"]+)"/g), m => Number(m[1]));
  const span = Math.max(...xs) - Math.min(...xs);
  assert.ok(Math.abs(span - 60) < 0.1, 'Expected a 60 mm plate, got ' + span + ' mm');
  console.log('PASS mobile dimensions, palette, resize and 3MF download', icon);
} finally {
  server.close();
}
