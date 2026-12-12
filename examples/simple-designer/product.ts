import type { SavedDesign } from '@textplate/designer/session';

export const palettes = {
  plum: { name: 'Plum', baseColor: '#713f81', textColor: '#fff3e0' },
  ocean: { name: 'Ocean', baseColor: '#165960', textColor: '#c4f4dd' },
  cherry: { name: 'Cherry', baseColor: '#ae2948', textColor: '#ffdeeb' },
};
export type Sample = SavedDesign<'tag' | 'plate', {
  text: string;
  palette: keyof typeof palettes;
  icon: 'heart' | 'star' | '';
}>;

function isPalette(value: unknown): value is keyof typeof palettes {
  return typeof value === 'string' && Object.hasOwn(palettes, value);
}

export function restore(raw: string): Sample {
  const record = JSON.parse(raw);
  if (record?.version !== 1) throw new Error('Unsupported design version.');
  const { product, options } = record;
  const { text, palette, icon } = options ?? {};
  if ((product !== 'tag' && product !== 'plate') || typeof text !== 'string' ||
      !text.trim() || text.length > 24 || !isPalette(palette) || !['heart', 'star', ''].includes(icon)) {
    throw new Error('Invalid saved design.');
  }
  return { version: 1, product, options: { text, palette, icon } };
}

export function toModel({ product, options }: Sample) {
  const { baseColor, textColor } = palettes[options.palette];
  return { product, text: options.text.trim(), baseColor, textColor, iconColor: textColor,
    ring: product === 'tag', icons: { left: options.icon }, iconSize: 8,
    sizeLine1: product === 'tag' ? 8 : 15 };
}
