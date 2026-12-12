import { restoreCfg } from '../config.js';
import { EMOJI_FONT, fontFiles } from '../fonts.js';
import { ICON_GROUPS } from '../icons.js';

export const cfg = $state(restoreCfg());
export const picker = $state({ groups: ICON_GROUPS, selected: '', used: [], label: '' });

const FONT_LABELS = {
  TitanOne: "Titan One",
  LuckiestGuy: "Luckiest Guy",
  AlfaSlabOne: "Alfa Slab One",
  ArchivoBlack: "Archivo Black",
  BowlbyOne: "Bowlby One",
  LilitaOne: "Lilita One",
  DynaPuff: "DynaPuff",
  Fredoka: "Fredoka",
  BubblegumSans: "Bubblegum Sans",
  Chewy: "Chewy",
  Bangers: "Bangers",
  BakbakOne: "Bakbak One",
  Bungee: "Bungee",
  Ranchers: "Ranchers",
  Righteous: "Righteous",
  Chango: "Chango",
  SigmarOne: "Sigmar One",
  FugazOne: "Fugaz One",
  Shrikhand: "Shrikhand",
  RubikMonoOne: "Rubik Mono One",
  NotoEmoji: "Emoji only",
};

export const faces = Object.keys(fontFiles).filter(name => name !== EMOJI_FONT).map(name => ({
  name, label: FONT_LABELS[name] || name, family: 'kg-' + name + ', ui-sans-serif',
}));

export const FILAMENTS = [
  { name: "red", hex: "#D6202A", dark: true },
  { name: "white", hex: "#FFFFFF", dark: false },
  { name: "blue", hex: "#1B4EA0", dark: true },
  { name: "black", hex: "#1A1A1A", dark: true },
].map(f => ({ ...f, value: f.hex }));
