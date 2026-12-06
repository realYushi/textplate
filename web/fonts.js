export const EMOJI_FONT = "NotoEmoji";
export const fontFiles = {
  // chunky / bold
  TitanOne: "f_TitanOne.ttf",
  LuckiestGuy: "f_LuckiestGuy.ttf",
  AlfaSlabOne: "f_AlfaSlabOne.ttf",
  ArchivoBlack: "f_ArchivoBlack.ttf",
  BowlbyOne: "f_BowlbyOne.ttf",
  LilitaOne: "f_LilitaOne.ttf",
  // playful
  DynaPuff: "f_DynaPuff.ttf",
  Fredoka: "f_Fredoka.ttf",
  BubblegumSans: "f_BubblegumSans.ttf",
  Chewy: "f_Chewy.ttf",
  Bangers: "f_Bangers.ttf",
  BakbakOne: "f_BakbakOne.ttf",
  // character
  Bungee: "f_Bungee.ttf",
  Ranchers: "f_Ranchers.ttf",
  Righteous: "f_Righteous.ttf",
  Chango: "f_Chango.ttf",
  SigmarOne: "f_SigmarOne.ttf",
  FugazOne: "f_FugazOne.ttf",
  Shrikhand: "f_Shrikhand.ttf",
  RubikMonoOne: "f_RubikMonoOne.ttf",
  NotoEmoji: "NotoEmoji.ttf",
};

// esbuild supplies data URLs for the standalone build. The source page uses
// the original font files when served directly during development.
export const fontUrls = import.meta.inlineFontUrls ?? Object.fromEntries(
  Object.entries(fontFiles).map(([name, file]) => [name, `fonts/${file}`]),
);
