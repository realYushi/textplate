import { createInkpath } from './engine.js';

let engine;

async function open(source, gzip) {
  if (gzip) {
    const stream = new Response(source).body.pipeThrough(new DecompressionStream('gzip'));
    source = await new Response(stream).arrayBuffer();
  } else if (source instanceof Blob) {
    source = await source.arrayBuffer();
  }
  return createInkpath(source);
}

self.onmessageerror = () => { throw new Error('Cannot read Inkpath worker request'); };
self.onmessage = async ({ data }) => {
  const { id } = data;
  try {
    if ('source' in data) {
      engine = await open(data.source, data.gzip);
      self.postMessage({ id });
    } else {
      const result = engine.assess(data.polygons, data.profile);
      self.postMessage({ id, result });
    }
  } catch (error) {
    self.postMessage({ id, error });
  }
};
