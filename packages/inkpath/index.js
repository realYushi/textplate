export { createInkpath } from './engine.js';

/** Open one private engine in a module worker. The caller retains its bytes. */
export async function createInkpathWorker(source, { gzip = false } = {}) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let nextId = 0;
  let failure;

  function stop(error) {
    if (failure) return;
    failure = error;
    worker.terminate();
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  worker.onerror = event => stop(new Error(event.message || 'Inkpath worker failed'));
  worker.onmessageerror = () => stop(new Error('Cannot read Inkpath worker response'));
  worker.onmessage = ({ data }) => {
    const call = pending.get(data?.id);
    if (!call) return stop(new Error('Unexpected Inkpath worker response'));
    pending.delete(data.id);
    if (data.error) call.reject(data.error);
    else call.resolve(data.result);
  };

  function request(message) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = nextId++;
      worker.postMessage({ id, ...message });
      pending.set(id, { resolve, reject });
    });
  }

  try {
    await request({ source, gzip });
  } catch (error) {
    stop(error);
    throw error;
  }
  return {
    assess: (polygons, profile) => request({ polygons, profile }),
    terminate: () => stop(new Error('Inkpath worker terminated')),
  };
}
