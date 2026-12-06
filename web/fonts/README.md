# Bundled fonts

The browser app inlines these 21 faces so it can run with no network access.
They are redistributed unmodified, which the licences allow, but both licences
require the copyright notice and licence text to travel with them — hence this
file. `f_` prefixes are the build's naming convention, not part of the family
name.

| File | Family | Licence | Copyright |
| --- | --- | --- | --- |
| `NotoEmoji.ttf` | Noto Emoji | OFL-1.1 | Copyright 2013-2026 Google LLC |
| `f_AlfaSlabOne.ttf` | Alfa Slab One | OFL-1.1 | Copyright 2016 The Alfa Slab One Project Authors (http://www.jmsole.cl | info@jmsole.cl) |
| `f_ArchivoBlack.ttf` | Archivo Black | OFL-1.1 | Copyright 2017 The Archivo Black Project Authors (https://github.com/Omnibus-Type/ArchivoBlack) |
| `f_BakbakOne.ttf` | Bakbak One | OFL-1.1 | Copyright 2021 The Bakbak One Project Authors (https://github.com/googlefonts/bakbak) |
| `f_Bangers.ttf` | Bangers | OFL-1.1 | Copyright 2010 The Bangers Project Authors (https://github.com/googlefonts/bangers) |
| `f_BowlbyOne.ttf` | Bowlby One | OFL-1.1 | Copyright (c) 2011 by vernon adams (vern@newtypography.co.uk), with Reserved Font Names "Bowlby" "Bowlby One" |
| `f_BubblegumSans.ttf` | Bubblegum Sans | OFL-1.1 | Copyright (c) 2011 Angel Koziupa, Copyright (c) 2011 Alejandro Paul (sudtipos@sudtipos.com) |
| `f_Bungee.ttf` | Bungee | OFL-1.1 | Copyright 2023 The Bungee Project Authors (https://github.com/djrrb/Bungee) |
| `f_Chango.ttf` | Chango | OFL-1.1 | Copyright (c) 2011 Fontstage (info@fontstage.com), with Reserved Font Name "Chango" |
| `f_Chewy.ttf` | Chewy | Apache-2.0 | Copyright (c) 2010 by Font Diner, Inc DBA Sideshow |
| `f_DynaPuff.ttf` | DynaPuff | OFL-1.1 | Copyright 2021 The DynaPuff Project Authors (https://github.com/googlefonts/dynapuff) |
| `f_Fredoka.ttf` | Fredoka | OFL-1.1 | Copyright 2016 The Fredoka Project Authors (https://github.com/hafontia/Fredoka-One) |
| `f_FugazOne.ttf` | Fugaz One | OFL-1.1 | Copyright (c) 2011 by LatinoType Limitada (info@latinotype.com), with Reserved Font Names "Fugaz" and "Fugaz One" |
| `f_LilitaOne.ttf` | Lilita One | OFL-1.1 | Copyright (c) 2011 Juan Montoreano (juan@remolacha.biz), with Reserved Font Name "Lilita One" |
| `f_LuckiestGuy.ttf` | Luckiest Guy | Apache-2.0 | Copyright (c) 2010 by Brian J. Bonislawsky DBA Astigmatic (AOETI) |
| `f_Ranchers.ttf` | Ranchers | OFL-1.1 | Copyright (c) 2012, Pablo Impallari, Brenda Gallo |
| `f_Righteous.ttf` | Righteous | OFL-1.1 | Copyright (c) 2011 by Brian J. Bonislawsky DBA Astigmatic (AOETI) |
| `f_RubikMonoOne.ttf` | Rubik Mono One | OFL-1.1 | Copyright (c) 2013, 2014, Hubert and Fischer |
| `f_Shrikhand.ttf` | Shrikhand | OFL-1.1 | Copyright (c) 2015 Jonny Pinhorn |
| `f_SigmarOne.ttf` | Sigmar One | OFL-1.1 | Copyright 2011 The Sigmar One Project Authors |
| `f_TitanOne.ttf` | Titan One | OFL-1.1 | Copyright (c) 2011 Rodrigo Fuenzalida, with Reserved Font Name "Titan One" |

## Licence texts

The full texts live in [`licenses/`](licenses/): `OFL-1.1.txt` and
`Apache-2.0.txt`. Every family above is covered by one of those two files;
none of the faces is under a different licence.

## Adding a font

Drop the TTF in this directory and add its family to the font table in
`../app.js`. `node ../build.mjs` fails if the table and the directory disagree,
so a font cannot be silently inlined and unreachable, or listed and absent. Add
a row to the table above in the same commit — the build does not check that.
