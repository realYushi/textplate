import { copyFile, mkdir } from 'node:fs/promises';

// The ES module is browser-ready. Never copy the local engine into dist.
await mkdir('dist', { recursive: true });
for (const file of ['index.js', 'engine.js', 'worker.js']) {
  await copyFile(file, 'dist/' + file);
}
