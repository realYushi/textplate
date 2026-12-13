import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

// No directory serving, public bind, cache, or cross-origin reads of lab assets.
export async function benchmark(raw, gzip, cases) {
  const prefix = '/' + randomUUID() + '/';
  const files = new Map([
    ['', ['text/html', '<!doctype html><pre>Running Inkpath checks...</pre><script type="module" src="bench.js"></script>']],
    ['bench.js', ['text/javascript', await readFile('scripts/bench.js')]],
    ['raw', ['application/wasm', raw]],
    ['gzip', ['application/gzip', gzip]],
    ['cases', ['application/json', JSON.stringify(cases)]],
  ]);
  for (const name of ['engine.js', 'index.js', 'worker.js']) {
    files.set(name, ['text/javascript', await readFile('dist/' + name)]);
  }
  const server = createServer((req, res) => {
    const file = req.url.startsWith(prefix) && files.get(req.url.slice(prefix.length));
    if (!file || req.headers.host !== '127.0.0.1:' + server.address().port) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': file[0], 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    }).end(file[1]);
  });
  server.listen(0, '127.0.0.1', () => {
    console.log('Open locally, then press Ctrl+C to stop.');
    console.log('http://127.0.0.1:' + server.address().port + prefix);
  });
}
