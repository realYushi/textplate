# Bundled fonts

These 21 faces ship inside the package, so `textplate make --font DynaPuff`
works on a machine that has no fonts installed, and the browser app inlines the
same 21 so it can run with no network access. One copy, two consumers: the app's
build reads this directory (`web/build.mjs`) rather than keeping its own.

They are redistributed unmodified, which the licences allow, but both licences
require the copyright notice and licence text to travel with them — hence this
file and `licenses/`, which setuptools puts in the wheel alongside the faces.

| File | Family | Licence | Copyright |
| --- | --- | --- | --- |
| `NotoEmoji.ttf` | Noto Emoji | OFL-1.1 | Copyright 2013-2026 Google LLC |
| `AlfaSlabOne.ttf` | Alfa Slab One | OFL-1.1 | Copyright 2016 The Alfa Slab One Project Authors (http://www.jmsole.cl | info@jmsole.cl) |
| `ArchivoBlack.ttf` | Archivo Black | OFL-1.1 | Copyright 2017 The Archivo Black Project Authors (https://github.com/Omnibus-Type/ArchivoBlack) |
| `BakbakOne.ttf` | Bakbak One | OFL-1.1 | Copyright 2021 The Bakbak One Project Authors (https://github.com/googlefonts/bakbak) |
| `Bangers.ttf` | Bangers | OFL-1.1 | Copyright 2010 The Bangers Project Authors (https://github.com/googlefonts/bangers) |
| `BowlbyOne.ttf` | Bowlby One | OFL-1.1 | Copyright (c) 2011 by vernon adams (vern@newtypography.co.uk), with Reserved Font Names "Bowlby" "Bowlby One" |
| `BubblegumSans.ttf` | Bubblegum Sans | OFL-1.1 | Copyright (c) 2011 Angel Koziupa, Copyright (c) 2011 Alejandro Paul (sudtipos@sudtipos.com) |
| `Bungee.ttf` | Bungee | OFL-1.1 | Copyright 2023 The Bungee Project Authors (https://github.com/djrrb/Bungee) |
| `Chango.ttf` | Chango | OFL-1.1 | Copyright (c) 2011 Fontstage (info@fontstage.com), with Reserved Font Name "Chango" |
| `Chewy.ttf` | Chewy | Apache-2.0 | Copyright (c) 2010 by Font Diner, Inc DBA Sideshow |
| `DynaPuff.ttf` | DynaPuff | OFL-1.1 | Copyright 2021 The DynaPuff Project Authors (https://github.com/googlefonts/dynapuff) |
| `Fredoka.ttf` | Fredoka | OFL-1.1 | Copyright 2016 The Fredoka Project Authors (https://github.com/hafontia/Fredoka-One) |
| `FugazOne.ttf` | Fugaz One | OFL-1.1 | Copyright (c) 2011 by LatinoType Limitada (info@latinotype.com), with Reserved Font Names "Fugaz" and "Fugaz One" |
| `LilitaOne.ttf` | Lilita One | OFL-1.1 | Copyright (c) 2011 Juan Montoreano (juan@remolacha.biz), with Reserved Font Name "Lilita One" |
| `LuckiestGuy.ttf` | Luckiest Guy | Apache-2.0 | Copyright (c) 2010 by Brian J. Bonislawsky DBA Astigmatic (AOETI) |
| `Ranchers.ttf` | Ranchers | OFL-1.1 | Copyright (c) 2012, Pablo Impallari, Brenda Gallo |
| `Righteous.ttf` | Righteous | OFL-1.1 | Copyright (c) 2011 by Brian J. Bonislawsky DBA Astigmatic (AOETI) |
| `RubikMonoOne.ttf` | Rubik Mono One | OFL-1.1 | Copyright (c) 2013, 2014, Hubert and Fischer |
| `Shrikhand.ttf` | Shrikhand | OFL-1.1 | Copyright (c) 2015 Jonny Pinhorn |
| `SigmarOne.ttf` | Sigmar One | OFL-1.1 | Copyright 2011 The Sigmar One Project Authors |
| `TitanOne.ttf` | Titan One | OFL-1.1 | Copyright (c) 2011 Rodrigo Fuenzalida, with Reserved Font Name "Titan One" |

## Licence texts

The full texts live in [`licenses/`](licenses/): `OFL-1.1.txt` and
`Apache-2.0.txt`. Every family above is covered by one of those two files;
none of the faces is under a different licence.

## Adding a font

Drop the TTF in this directory and add its family to the font table in
`../../web/fonts.js`. The build (`npm run build` from `web/`) reports missing or
unlisted files. Add a row to the table above in the same commit, and add the
face to `SHIPPED_FALLBACKS` in `textplate/text.py` if it should be one the
fallback may pick.
