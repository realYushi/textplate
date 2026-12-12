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
const page = await task.newPage();
const url = 'http://127.0.0.1:' + server.address().port + '/';
const open = async () => {
  await page.goto(url);
  await page.waitForFunction(() => window.__kgChips?.().length === 3);
};
try {
  await open();
  await page.click('#fontbtn');
  await page.press('#fontbtn', 'Home');
  await page.press('#fontbtn', 'ArrowDown');
  await page.press('#fontbtn', 'Enter');
  assert.equal(await page.evaluate(() => document.querySelector('#fontbtnlabel').textContent), 'Luckiest Guy');
  await page.click('#fontbtn');
  await page.press('#fontbtn', 'd');
  await page.press('#fontbtn', 'Enter');
  assert.equal(await page.evaluate(() => document.querySelector('#fontbtnlabel').textContent), 'DynaPuff');
  await page.click('[data-sec=spacing] summary');
  await page.press('#lineGap', 'Home');
  await page.press('#lineGap', 'ArrowRight');
  assert.equal(await page.evaluate(() => document.querySelector('#lineGapv').textContent), '0.1 mm');
  await page.click('[data-role=baseColor] [title=blue]');
  await page.waitForFunction(() => document.querySelector('[data-role=baseColor] [title=blue]').ariaPressed === 'true');
  for (let roll = 0; roll < 2; roll++) {
    const old = await page.evaluate(() => document.querySelector('#iconpick button').dataset.icon);
    await page.click('#btnShuffle');
    await page.waitForFunction(old => document.querySelector('#iconpick button').dataset.icon !== old, old);
  }
  await page.press('#iconpick .iconrow:first-child button:first-child', 'ArrowRight');
  assert.ok(await page.evaluate(() => document.activeElement === document.querySelectorAll('#iconpick button')[1]));
  assert.equal(await page.evaluate(() => document.querySelectorAll('#iconpick [tabindex="0"]').length), 1);
  const pending = page.waitForEvent('download', { timeout: 10000 });
  await page.fill('#text', 'Māia');
  await page.waitForFunction(() => !document.querySelector('#btn3mf').disabled);
  // Edit in the same event loop turn, before the deferred encoder runs.
  assert.ok(await page.evaluate(() => {
    const button = document.querySelector('#btn3mf');
    button.click();
    const input = document.querySelector('#text');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelector('#btnStl').disabled;
  }));
  const file = await (await pending).path();
  const project = execFileSync('unzip', ['-p', file, 'Metadata/project_settings.config'], { encoding: 'utf8' });
  assert.match(project, /#1B4EA0/i);
  const model = execFileSync('unzip', ['-p', file, '3D/3dmodel.model'], { encoding: 'utf8' });
  assert.ok(model.includes('<metadata name="Title">Māia</metadata>'));
  await page.waitForFunction(() => document.querySelector('.viewwrap').classList.contains('empty'));
  assert.ok(await page.evaluate(() => document.querySelector('#btn3mf').disabled));
  await page.fill('#text', 'Olivia');
  await page.waitForFunction(() => !document.querySelector('#btn3mf').disabled);
  await open();
  assert.ok(await page.evaluate(() => document.querySelector('[data-sec=spacing]').open));
} finally {
  await page.close();
  server.close();
}
console.log('PASS font keyboard navigation, slider, palette, shuffled grid, exported colour and folds');
