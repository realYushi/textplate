# Third-party notices

TextPlate is available under the [MIT License](LICENSE). The bundled libraries
and fonts carry the copyright notices and licences listed here. The standalone
HTML includes these notices and their full licence texts.

## JavaScript libraries (`web/libs/`)

All five are redistributed unmodified, minified or otherwise, exactly as
published.

| Library | Version | Licence | Copyright |
| --- | --- | --- | --- |
| [Clipper](http://www.angusj.com/delphi/clipper.php) (`clipper.js`) | 6.4.2 | **Boost Software License 1.0** | Angus Johnson, 2010-2017 |
| [opentype.js](https://opentype.js.org/) (`opentype.min.js`) | 1.3.4 | MIT | Copyright (c) 2020 Frederik De Bleser |
| [earcut](https://github.com/mapbox/earcut) (`earcut.min.js`) | 3.0.1 | ISC | Copyright (c) 2024, Mapbox |
| [fflate](https://github.com/101arrowz/fflate) (`fflate.min.js`) | 0.8.2 | MIT | Copyright (c) 2023 Arjun Barrett |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (`qrcode.mjs`) | 2.0.4 | MIT | Copyright (c) 2009 Kazuhiko Arase |

Clipper's copyright notice also appears in the vendored file.

```
Copyright : Angus Johnson 2010-2017
Use, modification & distribution is subject to Boost Software License Ver 1.
http://www.boost.org/LICENSE_1_0.txt
```

The full Boost Software License 1.0 text is in
[`licenses/BSL-1.0.txt`](licenses/BSL-1.0.txt).

The full [MIT](licenses/MIT.txt) and [ISC](licenses/ISC.txt) texts accompany
the copyright notices above when the libraries are redistributed.

## Fonts (`textplate/fonts/`)

21 faces, all from Google Fonts. 19 are under the SIL Open Font License 1.1 and
2 are under Apache 2.0. Per-family copyright lines are in
[`textplate/fonts/README.md`](textplate/fonts/README.md), and the full licence
texts are in [`textplate/fonts/licenses/`](textplate/fonts/licenses/). Both ship
in the wheel and are inlined into the browser app, so the terms travel with
whichever copy someone ends up with.

## The Python package

`textplate/` has no vendored third-party code. It depends on numpy, shapely, and
freetype-py at runtime, each under its own BSD-style licence, imported rather
than copied — so nothing of theirs is redistributed here.
