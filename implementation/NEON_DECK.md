# The Neon Deck page (`web/deck.html`)

An experimental second page for the emulator. It draws the shell on a p5.js canvas with
the Neon Deck framework (movable panels, themes, popups, a data feed). `web/index.html`
stays the main page and is not changed: both pages use the same machine, libraries and
browser storage.

Origin: A8E's deck page (`jsA8E/deck.html`, `jsA8E/js/deck/`, its guide
`implementation/neon_deck.md`, section 7 "sibling projects"), ported on 2026-12-17 and
changed for the Mac. Attribution of p5.js and Neon Deck: `NOTICE.md`.

Open it at `http://127.0.0.1:8080/web/deck.html` (`?crt=0` turns the CRT filter off).

## Files

| File | What it does |
|---|---|
| `web/deck.html` | The page: styles of the screen host, the script order. |
| `web/vendor/p5/p5.js` | p5.js v1.4.1 (from `neon-deck-starter/vendor/`, commit `5360274`). |
| `web/vendor/neon-deck/neon-deck.js` | The Neon Deck bundle (`neon-deck-starter/dist/`, commit `fb83a44`: `5360274` plus the panel header style, `NOTES.md` finding 25, and the popup that stays in view, finding 26). Do not edit: it is generated there. |
| `web/js/deck/deck_conf.js` | `DeckAppConfig`: the page key `pce_mac_deck` (Neon Deck keeps the layout in `localStorage.neonDeckState` under it) and `panelHeaderStyle: "tab"` (panel headers are tabs, not full-width strips). |
| `web/js/deck/deck_logic.js` | Pure logic (Node and page): clip path, screen fit, presets, panel under a point, panel order, key rectangles, modifiers, low-memory telemetry, rates. |
| `web/js/deck/deck_machine.js` | `PCE_MACDeckMachine`: the bridge to the machine (screen, keyboard, mouse, ROM, RAM, floppies, floppy library, snapshots, drops). |
| `web/js/deck/deck_harddisks.js` | `PCE_MACDeckHardDisks`: SCSI ID 6 and 5, create, add, mount (with the restart), save-back. |
| `web/js/deck/deck_remote.js` | `PCE_MACDeckRemote`: remote sync (WebDAV) settings and actions. |
| `web/js/deck/deck_telemetry.js` | `PCE_MACDeckTelemetry`: speed, frames, Mac ticks, heaps, from counters and low memory. |
| `web/js/deck/deck_widgets.js` | `PCE_MACDeckWidgets`: buttons, lists, the password field, the Mac Plus keyboard. |
| `web/js/deck/deck_panels.js` | The panels and `DeckAppMainLoop.configure`. Exposes `PCE_MACDeckPanels` for the tests. |

## How it works

- **Screen.** The emulator screen is the same DOM canvas as on `index.html`
  (`#screen`, an OffscreenCanvas in the worker), placed over the p5 canvas in the
  SCREEN panel with the Mac's aspect (512:342). Panels drawn above the screen are cut out
  of it with an even-odd `clip-path`. The screen is hidden while a Neon Deck popup is
  open (a popup is drawn on the p5 canvas, under the DOM canvas). The render size
  follows the size on screen times `devicePixelRatio`.
- **Keyboard.** Key events on the focused screen go to the Mac (`onKeyDown(code)`) when
  `PCE_MACKeymap` knows the code; they do not reach Neon Deck's own key handlers. A
  focused deck text field does not get them. Leaving the window lets go of the
  physical keys only, not of keys held on the deck keyboard.
- **Mouse.** A click on the running screen captures the pointer (Pointer Lock), as on
  `index.html`. Touch moves the pointer as a trackpad.
- **The Mac's rules are copied from the main page**, not shared, so that `index.html`
  stays unchanged: the floppy the Mac uses cannot be taken out from the page, the Mac's
  own ejects and writes are saved back to the library (1.5 s after the last write), a
  hard-disk change on a running machine waits for a restart (the deck offers it),
  hard disks are saved 3 s after the last write.
- **Shared settings.** `pce_mac_crt_enabled`, `pce_mac_ram_kb`, `pce_mac_rom_choice`,
  the floppy and hard-disk libraries, the ROM library, the snapshot slot
  (`pce_mac_snapshots`) and the remote settings (`pce_mac.remoteWorkspace.v1`) are the
  same as on `index.html`. The deck's own key: `pce_mac_deck_layout_preset`.
- **Presets.** EMULATION (screen, machine, media, telemetry), WORK (adds the floppy
  library, the data feed and snapshots), STORAGE (floppy library, hard disks, remote
  sync). The PANELS panel switches them and opens single panels.
- **Layout.** Three columns. The left one: the Neon Deck tools, PANELS, SNAPSHOTS. The
  middle one: the screen and the low row under it. The side one: MACHINE, MEDIA and one
  panel under them (data feed, telemetry, remote sync). The panels of a column do not
  overlap and stay inside the canvas, also the panels that a preset hides (PANELS opens
  them in their preset rectangles). MEDIA gets shorter, to its minimum, to give TELEMETRY
  its 340 px. The canvas is never smaller than `deck_logic.MIN_CANVAS` (1140 x 850), the size
  that holds every panel of every preset at its minimum size. In a smaller window the
  page scrolls: `deck.html` has no `overflow: hidden`, and the canvas margins are 44 px
  (as in the layout), so a vertical scroll bar does not cause a horizontal one. The
  screen follows the window height, so it stays in view; in EMULATION the low-row panels
  open over the bottom of the screen.
- **Panel order.** Neon Deck draws panels and gives them clicks in a fixed list order.
  Presets put some panels in the same place (the keyboard and the floppy library; the
  data feed, telemetry and remote sync). A panel opened from its launcher is moved to
  the end of both lists (`deck_logic.moveToEnd`), so it is on top. The order is not
  saved.
- **Drops.** On the screen: a 128 KB file is loaded as a ROM; another file goes into a
  free floppy drive. On the floppy library: added to the open folder. On the hard disks:
  added as a hard-disk image. Other panels ignore drops.
- **Telemetry.** Every 250 ms at most: `getCounters()` (frames and the CPU clock) and
  `readMemory(0x100, 0x830)`. From low memory: MemTop `$108`, BufPtr `$10C`, HeapEnd
  `$114`, ApplLimit `$130`, Ticks `$16A`, SysZone `$2A6`, ApplZone `$2AA`, CurApName
  `$910`. The values are shown only when they are consistent (MemTop is the RAM size,
  SysZone < ApplZone <= HeapEnd <= ApplLimit <= MemTop). Speed is the emulated clock
  divided by 7.8336 MHz.

## Tests

- `tests/library/deck_logic.test.js` (32 tests): the pure logic in Node.
- `tests/browser/deck.test.js` (20 tests): the page in headless Chrome. One test needs
  the user's ROM and System disk (boot to the Finder and read the telemetry); the others
  use the fake 128 KB ROM of `browser.test.js`.

## Not ported, on purpose

- The hard-disk server copies (the main page's "server" actions for hard disks).
- A8E-only parts: the Atari model themes, the LED sprite, the ATR editor, `fflate`.

## Open items and not verified

- **Legal review:** p5.js v1.4.1 is LGPL-2.1 (its bundle also has MIT parts);
  `neon-deck-starter` has no license file. Decide before a release. `make-dist.sh` copies
  all of `web/`, so the deck and both vendored files go to the published site.
- **Dependencies:** the project has no external dependencies; p5.js and Neon Deck are
  vendored files (no `npm install`), as Font Awesome is.
- Not verified: real touch devices, Firefox and Safari, a HiDPI screen, a real WebDAV
  server from the deck, the deck's mobile layout, the CRT filter on a real GPU.
- A8E's deck had the same panel-order problem (its keyboard opened under its disk
  library); fixed there too on 2026-12-18.
