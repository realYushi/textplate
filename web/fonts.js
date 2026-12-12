export const EMOJI_FONT = "NotoEmoji";
export const fontFiles = {
  // chunky / bold
  TitanOne: "TitanOne.ttf",
  LuckiestGuy: "LuckiestGuy.ttf",
  AlfaSlabOne: "AlfaSlabOne.ttf",
  ArchivoBlack: "ArchivoBlack.ttf",
  BowlbyOne: "BowlbyOne.ttf",
  LilitaOne: "LilitaOne.ttf",
  // playful
  DynaPuff: "DynaPuff.ttf",
  Fredoka: "Fredoka.ttf",
  BubblegumSans: "BubblegumSans.ttf",
  Chewy: "Chewy.ttf",
  Bangers: "Bangers.ttf",
  BakbakOne: "BakbakOne.ttf",
  // character
  Bungee: "Bungee.ttf",
  Ranchers: "Ranchers.ttf",
  Righteous: "Righteous.ttf",
  Chango: "Chango.ttf",
  SigmarOne: "SigmarOne.ttf",
  FugazOne: "FugazOne.ttf",
  Shrikhand: "Shrikhand.ttf",
  RubikMonoOne: "RubikMonoOne.ttf",
  NotoEmoji: "NotoEmoji.ttf",
};

// Vite supplies data URLs for the standalone build. The source page uses
// the original font files when served directly during development.
export const fontUrls = import.meta.inlineFontUrls ?? Object.fromEntries(
  Object.entries(fontFiles).map(([name, file]) => [name, new URL(`../textplate/fonts/${file}`, import.meta.url).href]),
);
