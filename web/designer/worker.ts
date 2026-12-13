import clipper from '../libs/clipper.js?url&no-inline';
import earcut from '../libs/earcut.min.js?url&no-inline';
import opentype from '../libs/opentype.min.js?url&no-inline';
import fflate from '../libs/fflate.min.js?url&no-inline';
import { buildModel, prepareScene, printBounds, to3MF } from '../core.js';
import { meshParts, type Design, type Model, type Scene } from './model';

export type Preview = { scene: Scene; width: number; height: number; warnings: string[] };
export type Result = { id: number } & (
  { preview: Preview } | { file: Blob } | { error: string }
);

type Request<T> = { id: number; design: T } | { id: number; export: true };

// Load the same vendored libraries as the offline editor in the worker's realm.
async function loadFonts(urls: { text: string; emoji: string }) {
  await Promise.all([clipper, earcut, opentype, fflate].map(url => import(/* @vite-ignore */ url)));
  async function font(url: string) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Unable to load the font');
    const parser = (globalThis as typeof globalThis & { opentype: { parse(data: ArrayBuffer): object } }).opentype;
    return parser.parse(await response.arrayBuffer());
  }
  return Promise.all([font(urls.text), font(urls.emoji)]);
}

export function startWorker<T extends Design>(urls: Parameters<typeof loadFonts>[0],
  shape: (model: Model, design: T) => void) {
  let fonts: ReturnType<typeof loadFonts> | undefined;
  let latest: { id: number; parts: ReturnType<typeof meshParts>; title: string } | undefined;
  const send = (result: Result) => self.postMessage(result);
  self.onmessage = async ({ data }: MessageEvent<Request<T>>) => {
    const { id } = data;
    try {
      if ('export' in data) {
        if (latest?.id !== id) throw new Error('Wait for the latest preview');
        const bytes = to3MF(latest.parts, latest.title);
        send({ id, file: new Blob([bytes], { type: 'model/3mf' }) });
        return;
      }
      latest = undefined;
      const [font, emojiFont] = await (fonts ??= loadFonts(urls));
      const model = buildModel(data.design, font, { emojiFont });
      shape(model, data.design);
      const parts = meshParts(model);
      const { width, height } = printBounds(parts);
      const scene = prepareScene(parts);
      latest = { id, parts, title: data.design.text };
      send({ id, preview: { scene, width, height, warnings: model.warnings } });
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : String(error) });
    }
  };
}
