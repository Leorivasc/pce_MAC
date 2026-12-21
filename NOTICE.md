# Copyright notices and licenses

PCE_MAC is distributed under the **GNU General Public License, version 2** (text
in `COPYING`). It includes and is based on the following works, all under GPL v2
or compatible:

## PCE

Emulator by Hampa Hug, <http://www.hampa.ch/pce/>. Copyright (C) Hampa Hug
<hampa@hampa.ch>. License: GPL v2. Based on version `20250420-cc0c583c`.

PCE's source code **is included** in this repository, in `third_party/pce/` (a copy
of the PCE.js fork below, commit `b2e4b44`, taken from pce_ST on 2026-12-05), with
its original copyright notices. `scripts/build-core.sh` compiles it and links the
result into `build/out/pce_mac_core.wasm`. Changes made by PCE_MAC to those files are
listed in `implementation/NOTES.md` ("Patches to PCE"). Anyone who distributes the
binary must offer the corresponding source code (this repository at the same commit)
and keep these notices.

## PCE.js

Browser port of PCE (Emscripten) by James Friend, <https://jamesfriend.com.au/>.
Copyright (C) James Friend. License: GPL v2. Fork used:
<https://github.com/Leorivasc/pce>, commit `b2e4b44`.

## pce_ST

PCE_MAC starts from pce_ST (an Atari ST emulator for the browser, GPL v2, by Leo
Rivas), commit `a6b7805453fa3a33a6822e71ac83ee90c77fe49f`. Taken so far: the design of
the core glue and of its build script (`core/mac_glue.c`, `scripts/build-core.sh`,
`scripts/build_dirs.sh`), the test harness design and the build-script tests; the web
shell of the first page (`web/`: the page, its styles, the worker, the machine wrapper,
the proxy, the renderers, the audio worklet, the ROM library, the floppy library with its
package and archive code and its panel, the snapshot codec and panel, remote sync, the hard-disk library, panel and server code, the on-screen keyboard), the development server, the site assembly and publication (`scripts/make-dist.sh`, `scripts/dist.htaccess`, `.github/workflows/publish-web.yml`, `DEPLOY.md`)
(`scripts/serve.js`), the browser test client (`tests/browser/cdp.js`) and the automation API
and MCP server (`automation/`). A read-only
copy of its source is kept in `reference/pce_ST/` for the port; what is copied from it
into the project is listed in `implementation/PORTING.md`. pce_ST's shell itself comes
from jsA8E (GPL v2, by Leo Rivas, based on A8E by AnimaInCorpore and Sascha Springer).

## Font Awesome Free

Icons of the interface, `web/vendor/fontawesome/` (version 6.5.1,
<https://fontawesome.com>). Icons: CC BY 4.0; fonts: SIL OFL 1.1; code: MIT. See
`web/vendor/fontawesome/LICENSE.txt`.

## Exo 2 and Roboto Condensed

Fonts of the interface, `web/vendor/fonts/` (Latin subsets, from Google Fonts).
License: SIL Open Font License 1.1.

## CRT shader

`web/js/render/shaders/crt.frag.glsl` is based on the CRT shader by Timothy Lottes
(public domain), as adapted in jsA8E and pce_ST, changed here to a monochrome tube.

## p5.js

`web/vendor/p5/p5.js`, used by the experimental Neon Deck page (`web/deck.html`):
p5.js v1.4.1, <https://p5js.org>, by the Processing Foundation and contributors.
License: GNU LGPL v2.1 (some included parts are under the MIT license; see the notices
in the file).

## Neon Deck

`web/vendor/neon-deck/neon-deck.js`, the panel framework of `web/deck.html`: the Neon
Deck bundle of `neon-deck-starter` (commit `5360274`), by Leo Rivas. The deck page itself
is based on the Neon Deck page of jsA8E (GPL v2, by Leo Rivas).

## Project code

`core/`, `web/`, `scripts/`, `automation/` and `tests/` are this project's code, under
GPL v2. Project supervision: Leonel Rivas. Programming: Claude (Anthropic), through Claude
Code.
`core/mac_glue.c` is a derivative work of PCE's `src/arch/macplus/main.c` (same
symbols, same license).

## Apple software

The Macintosh ROM and system software are Apple's copyright. They are **not**
included; users supply their own (`roms/user/`, ignored by git).
