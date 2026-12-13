import * as clipper from '../libs/clipper.js';
import { buildModel } from '../engine/model.js';
import { checkDetails, suggestResize } from './details.js';
import { estimateLayers } from './nozzle.js';

// Vite bundles the UMD library as CommonJS. In dev it sets the global itself.
self.ClipperLib ??= clipper.default;

self.onmessage = ({ data }) => {
  if (data.parts) return self.postMessage(checkDetails(data.parts));
  if (data.layers) return self.postMessage(estimateLayers(data.layers));

  resize(data);
};

async function resize(data) {
  try {
    await import(/* @vite-ignore */ data.parser);
    const font = self.opentype.parse(data.font);
    const emojiFont = data.emoji && self.opentype.parse(data.emoji);
    if (emojiFont) emojiFont.__emoji = true;
    self.postMessage(suggestResize(data.design, data.affected, data.original,
      cfg => buildModel(cfg, font, { emojiFont })));
  } catch {
    // A failed search must leave the original warning in place.
    self.postMessage(undefined);
  }
}
