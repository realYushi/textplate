const assert = (await import('node:assert/strict')).default;
const { execFileSync } = await import('node:child_process');
const task = await taskSpace('Textplate mobile polish');
const page = await task.newPage();
let previous;
try {
  await page.goto('http://127.0.0.1:8186/');
  previous = await page.evaluate(() => localStorage.getItem('textplate.sample'));
  async function verify(product, name) {
    await page.waitForFunction(() => document.querySelector('output')?.textContent.endsWith('mm'));
    const width = await page.evaluate(() => parseFloat(document.querySelector('output').textContent));
    const pending = page.waitForEvent('download', { timeout: 5000 });
    await page.click('aside > button');
    const file = await pending;
    assert.equal(file.suggestedFilename(), product + '.3mf');
    const xml = execFileSync('unzip', ['-p', await file.path(), '3D/3dmodel.model'], {
      encoding: 'utf8', maxBuffer: 16000000,
    });
    assert.ok(xml.includes('<metadata name="Title">' + name + '</metadata>'));
    assert.equal(xml.includes('name="icon"'), product === 'tag');
    const xs = Array.from(xml.matchAll(/<vertex x="([^"]+)"/g), m => Number(m[1]));
    assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - width) < 0.1);
    console.log('PASS', product, name, width);
  }
  await verify('tag', 'Olivia');
  await page.fill('input', '');
  await page.waitForFunction(() => document.querySelector('aside > button').disabled);
  await page.selectOption('label:first-of-type select', 'plate');
  await page.selectOption('label:last-of-type select', '');
  await page.click('fieldset [aria-label="Ocean"]');
  for (const [name, message] of [
    ['王芳', 'Unsupported character'], ['李明', 'Unsupported character'],
    ['Alexandra Montgomery', '180 mm'], ['Alexandra Montgome', '180 mm'],
  ]) {
    await page.fill('input', name);
    await page.waitForFunction(text => document.querySelector('output').textContent.includes(text), message);
    assert.ok(await page.evaluate(() => document.querySelector('aside > button').disabled));
  }
  await page.fill('input', 'Māia');
  await verify('plate', 'Māia');
  await page.click('.storage button:first-child');
  await page.goto('http://127.0.0.1:8186/');
  await page.waitForFunction(() => document.querySelector('input')?.value === 'Olivia');
  await page.click('.storage button:last-child');
  await page.waitForFunction(() => document.querySelector('input').value === 'Māia');
  assert.equal(await page.evaluate(() => document.querySelector('fieldset [aria-pressed=true]').textContent), 'Ocean');
  await verify('plate', 'Māia');
  await page.evaluate(() => localStorage.setItem('textplate.sample', '{"version":99}'));
  await page.click('.storage button:last-child');
  assert.match(await page.evaluate(() => document.querySelector('[role=status]').textContent), /Could not open/);
  assert.equal(await page.evaluate(() => document.querySelector('input').value), 'Māia');
} finally {
  if (previous !== undefined) await page.evaluate(value => {
    if (value === null) localStorage.removeItem('textplate.sample');
    else localStorage.setItem('textplate.sample', value);
  }, previous);
  await page.close();
}
