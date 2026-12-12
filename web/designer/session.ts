import type { Design } from './model';
import type { Preview, Result } from './worker';

export type SavedDesign<Product extends string, Options> = {
  version: 1;
  product: Product;
  options: Options;
};

export type PreviewState =
  | { status: 'building' }
  | { status: 'ready'; preview: Preview }
  | { status: 'error'; message: string };

export function createSession<T extends Design>(worker: Worker,
  update: (state: PreviewState) => void, download: (file: Blob) => void) {
  let revision = 0;
  let ready = false;
  let timer: ReturnType<typeof setTimeout>;
  function fail(message: string) {
    ready = false;
    update({ status: 'error', message });
  }
  worker.onerror = () => fail('Could not start the preview.');
  worker.onmessage = ({ data }: MessageEvent<Result>) => {
    if (data.id !== revision) return;
    if ('error' in data) fail(data.error);
    else if ('preview' in data) {
      ready = true;
      update({ status: 'ready', preview: data.preview });
    } else if (ready) download(data.file);
  };
  return {
    edit(design: T) {
      clearTimeout(timer);
      const id = ++revision;
      ready = false;
      if (!design.text.trim()) return fail('Enter a name to see your design.');
      update({ status: 'building' });
      timer = setTimeout(() => worker.postMessage({ id, design }), 100);
    },
    export3MF() {
      if (ready) worker.postMessage({ id: revision, export: true });
    },
    destroy() {
      clearTimeout(timer);
      worker.terminate();
    },
  };
}
