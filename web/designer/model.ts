import { buildModel, extrudePart, prepareScene } from '../core.js';

export type Design = Pick<typeof import('../core.js').DEFAULTS, 'text'> &
  Partial<Omit<typeof import('../core.js').DEFAULTS, 'icons'>> & {
    icons?: Partial<typeof import('../core.js').DEFAULTS.icons>;
  };
export type Model = ReturnType<typeof buildModel>;
export type Scene = ReturnType<typeof prepareScene>;

export function meshParts(model: Model) {
  return model.parts.map((part: { name: string; color: string }) => ({
    name: part.name, color: part.color, mesh: extrudePart(part),
  }));
}
