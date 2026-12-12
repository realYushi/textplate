import { startWorker } from '@textplate/designer/worker';
import type { toModel } from './product';
import { bounds, roundRectPath } from '@textplate/designer/geometry';
import text from '@textplate/designer/fonts/DynaPuff.ttf?url';
import emoji from '@textplate/designer/fonts/NotoEmoji.ttf?url';

startWorker<ReturnType<typeof toModel>>({ text, emoji }, (model, design) => {
  if (design.product === 'tag') return;
  const base = model.parts.find(part => part.name === 'base');
  if (!base) throw new Error('The plate needs a solid base');
  const { x0, x1, y0, y1, w, h } = bounds(base.polys);
  base.polys = [[roundRectPath(x0 - 6, y0 - 3, x1 + 6, y1 + 3, 3)]];
  model.info.plateW = w + 12;
  model.info.plateH = h + 6;
});
