# Third-party notices

textplate's own source is not licensed yet (see the note at the end). This file
covers the third-party code and fonts bundled with it, which is the part where
redistribution obliges us to reproduce notice and licence text.

## JavaScript libraries (`web/libs/`)

All four are redistributed unmodified, minified or otherwise, exactly as
published.

| Library | Version | Licence | Copyright |
| --- | --- | --- | --- |
| [Clipper](http://www.angusj.com/delphi/clipper.php) (`clipper.js`) | 6.4.2 | **Boost Software License 1.0** | Angus Johnson, 2010-2017 |
| [opentype.js](https://opentype.js.org/) (`opentype.min.js`) | 1.3.4 | MIT | Frederik De Bleser and contributors |
| [earcut](https://github.com/mapbox/earcut) (`earcut.min.js`) | 3.0.1 | ISC | Volodymyr Agafonkin, Mapbox |
| [fflate](https://github.com/101arrowz/fflate) (`fflate.min.js`) | 0.8.2 | MIT | Arjun Barrett |

Clipper is the one whose licence is not MIT-style, and its header was preserved
in the vendored file. It is reproduced here in full because the Boost licence
requires the notice to accompany both source and binary distribution:

```
Copyright : Angus Johnson 2010-2017
Use, modification & distribution is subject to Boost Software License Ver 1.
http://www.boost.org/LICENSE_1_0.txt
```

The full Boost Software License 1.0 text is in
[`licenses/BSL-1.0.txt`](licenses/BSL-1.0.txt).

The MIT and ISC texts are in [`licenses/`](licenses/) as `MIT.txt` and
`ISC.txt`. Neither requires per-copy reproduction for a plain redistribution of
unmodified code, but the file is here so the notices are complete.

## Fonts (`web/fonts/`)

21 faces, all from Google Fonts. 19 are under the SIL Open Font License 1.1 and
2 are under Apache 2.0. Per-family copyright lines are in
[`web/fonts/README.md`](web/fonts/README.md), and the full licence texts are in
[`web/fonts/licenses/`](web/fonts/licenses/).

## The Python package

`textplate/` has no vendored third-party code. It depends on numpy, shapely, and
freetype-py at runtime, each under its own BSD-style licence, imported rather
than copied — so nothing of theirs is redistributed here.

## A note on textplate's own licence

This repository currently ships **no licence file**, which under default
copyright means all rights are reserved. That is a deliberate placeholder, not
an oversight: picking a licence is the owner's call and none has been made.
Everything above is about the vendored dependencies, which have to be noticed
regardless of what textplate itself is licensed under.
