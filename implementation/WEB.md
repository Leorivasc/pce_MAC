# Web page: architecture, API and protocols

The page of phase 2 (`PORTING.md`): it runs the Mac with the user's ROM, the floppy
library and snapshots (step 2, `LIBRARY.md`). Automation and the other panels come later.

## File map

| File | What |
|---|---|
| `web/index.html`, `web/style.css` | The page: top bar, screen, ROM notice. |
| `web/js/app/ui.js`, `web/js/app/pce_mac.js` | User interface (`PCE_MACUI.boot()`) and its entry point. |
| `web/js/core/app_proxy.js` | `PCE_MACAppProxy`: the main-thread side of the machine (worker, audio, state mirror). |
| `web/emulator_worker.js` | The worker: hosts `PCE_MACApp`. |
| `web/js/core/mac_app.js` | `PCE_MACApp`: the machine (run loop, video, audio, input, floppies, SCSI hard disks). Also runs in Node. |
| `web/js/core/keymap.js` | Browser key codes -> PCE key names for the Mac Plus keyboard. |
| `web/js/app/keyboard.js` | `PCE_MACKeyboard`: the on-screen Mac Plus keyboard (`NOTES.md`, finding 18). |
| `web/js/core/rom_library.js` | The user's ROMs in IndexedDB; `describe(bytes)` checks the size and names the ROM. |
| `web/js/core/mac_image.js`, `disk_library.js`, `library_package.js`, `library_archive.js`, `snapshot_codec.js`; `web/js/app/disk_library_ui.js`, `snapshot_ui.js` | The floppy library, its panel, snapshots (`LIBRARY.md`). |
| `web/js/core/mac_hd_image.js`, `hd_library.js`; `web/js/app/harddisk_ui.js`, `hd_remote.js` | SCSI hard disks: images, their library and panel, the server by hand (`LIBRARY.md`). |
| `web/js/render/gl.js`, `software.js`, `shaders/*` | WebGL2 renderer with the monochrome CRT filter; Canvas 2D fallback. |
| `web/js/audio/worklet.js` | The audio queue (AudioWorklet). |
| `web/vendor/`, `web/assets/leds.png` | Font Awesome, fonts, the ROM LED (see `NOTICE.md`). |
| `core/mac_config.js` | The core's configuration text (shared with Node). |
| `scripts/serve.js` | Development server. |

## Overview

```text
Main thread                                   Worker (emulator_worker.js)
  ui.js  ──►  PCE_MACAppProxy ── postMessage ──►  PCE_MACApp ──► pce_mac_core (WASM)
   │            (app_proxy.js)  ◄── events ─────   (mac_app.js)    │
   │  AudioContext + worklet ◄──── MessagePort (Int16Array) ──────┘
   └─ <canvas> ──transferControlToOffscreen──► WebGL2 / Canvas 2D renderer
```

- Emulation, video drawing and the audio feed happen **in the worker**. The `<canvas>` is
  handed over once with `transferControlToOffscreen()`; after that the main thread can only
  size it with CSS and tell the worker the pixel size (`setRenderSize`).
- The main thread keeps a **synchronous mirror** of the machine state, so the UI reads it
  without round trips; everything else is a request with a timeout.
- Audio goes through a `MessageChannel`: one end to the worklet, the other to the worker.
- The `.wasm` is located with `locateFile` (`../build/out/` in the page; `coreDir` option).
- The worker checks the core's interface version (`pce_mac_version`, now 2) and refuses a
  core of another version with a clear message (a cached old `.wasm`).

## `PCE_MACApp` (worker side, `mac_app.js`)

`await PCE_MACApp.create({ canvas, audioPort, rom, config, crtEnabled, audioEnabled, turbo, onEvent, coreDir })`
returns the machine. Without a ROM it exists but has no machine (`isReady()` is false).
Events: `{type: "state"}`, `{type: "stats"}`, `{type: "log"}`, and
`{type: "floppyEjected", floppy: {drive, name, bytes, modified}}` when the Mac ejects a
floppy by itself.

| Method | Description |
|---|---|
| `start()` / `pause()` / `isRunning()` / `isReady()` | Run control. `start` needs a ROM. |
| `reset()` | Reset switch (RAM is kept). |
| `powerCycle()` | A brand-new machine (RAM cleared); floppies stay in their drives (their changes are saved first). The toolbar's restart button uses this. |
| `configure({ramKB})` | New RAM size (1024, 2048, 2560, 4096); it restarts the machine. |
| `loadRom(bytes)` / `hasRom()` | ROM image; it takes effect at the next power cycle (at once if there is no machine). |
| `setTurbo(on)` / `setAudioEnabled(on)` / `setCrtEnabled(on)` / `setRenderSize(w, h)` | Output settings. Audio is muted in turbo. |
| `onKeyDown(code)` / `onKeyUp(code)` | Keyboard (`KeyboardEvent.code`; unmapped codes are ignored). |
| `mouse(dx, dy, buttons)` | Relative motion; the Mac has one button (bit 0; other bits are ignored). |
| `saveSnapshot()` / `loadSnapshot(snap)` | The whole machine (the module's memory) and the floppies in the drives (`LIBRARY.md`). |
| `mountFloppy(drive, bytes, name)` | Drive 0 (internal) or 1 (external). A floppy already in the drive is taken out first. `{ok, rc}`; rc 3 = PCE cannot use the image. |
| `unmountFloppy(drive)` / `flushFloppy(drive)` | Take out (returns the last bytes) / save the Mac's changes and return `{name, bytes}`. |
| `readMemory` / `writeMemory` / `getRegisters` / `stepFrames(n)` / `stepCycles(n, keepAudio)` / `key(name, down)` / `getStateHash` / `captureScreenshot` / `getCounters` | Debugging and automation (`AUTOMATION.md`). Stepping only while paused; `key` takes a browser code or a PCE name. |
| `getState()` | `{ready, running, turbo, audioEnabled, crtEnabled, romLoaded, config, video, backend, floppies}`. |

**The Mac ejects floppies by itself.** After every tick (and every `stepFrames`) the app
checks the drives: a floppy that the Mac ejected is saved (`pce_mac_disk_flush`), taken out
of the core (`pce_mac_disk_eject`) and handed to the page in a `floppyEjected` event. The
page keeps the last ejected floppy so that "Save" can still download it.

Image names: PCE knows a format from the file name, so the app mounts `.img`, `.dsk` and
`.raw` names as `/disks/fd<drive>.img` and every other name as `.image` (DiskCopy 4.2).

`PCE_MACAppProxy` exposes the same method names (promises for those that return data),
plus `ready`, `onStateChange/onStats/onLog/onError/onFloppyEjected`, and synchronous
getters (`getState`, `getVideoSize`, `getStats`, `hasMountedFloppy`, `getFloppyInfo`,
`getAudioStatus`). `window.PCE_MAC_APP` is the live proxy (used by the tests).

## Run loop

As in pce_ST: every tick (`setTimeout(…, 1)`) runs whole frames for the real time that
passed (at most 100 ms of catch-up, at most 50 ms of work per tick); turbo runs frames for
12 ms per tick and paints at most every 100 ms. Every 500 ms the app emits `stats`
(`fps`, `speed`, `clock`). One emulated second is 7 833 600 cycles, 60.15 frames.

## Rendering

- **WebGL2** (`gl.js`): a decode pass to a scene texture (2x horizontal oversampling) and
  the CRT pass to the canvas. With the filter off: nearest-neighbor, square pixels.
- **The CRT filter is monochrome and off by default** (decisions of 2026-12-05). The
  Mac's picture is made of single-pixel dither patterns, and a blur turns them into a
  gray smear with moire (the first version did). So the filter keeps pixels sharp: flat
  inside, a soft edge one output pixel wide ("sharp bilinear"); thin scan lines only when
  a Mac row has 3 or more output pixels; a slightly cool white, a weak vignette, a gently
  curved glass and rounded corners. No color bleeding, no glow, no RGB shadow mask.
- **Canvas 2D** (`software.js`) is the fallback when WebGL2 is unavailable (no filter).
- The page sizes the canvas at **512:342** (square pixels) and tells the worker the
  physical pixel size, so the filter works at the display's real resolution.

## Audio

The `AudioContext` runs at **22 255 Hz**, the Mac's own rate; the browser converts it for
the device, so the samples go to the worklet unchanged. The worklet is pce_ST's queue
(40 ms before it starts, trimmed above 250 ms). `getAudioStatus()` reports
`{contextState, sampleRate, queued, underruns, dropped, peak}`.

## Input

- **Keyboard**: `event.code` through `keymap.js`; repeats are ignored (the Mac repeats
  in software); `preventDefault` only for mapped keys. Active while the screen has focus
  or the mouse is captured. Alt and Meta are Command; Ctrl and AltGr are Option. Losing
  focus or releasing the mouse releases every key.
- **Mouse**: Pointer Lock, as pce_ST (decision of 2026-12-05: no absolute mode). Clicking
  the screen (or the mouse button) captures it; `Esc` releases it. Every host button is
  the Mac's one button. The System accelerates the mouse.
- **Touch**: the screen is a trackpad: dragging moves the cursor (CSS pixels scaled to Mac
  pixels), a short still touch is a click.

## User interface (`ui.js`)

- **ROM**: there is no built-in ROM. On the first visit the ROM notice explains why and
  offers "Load ROM". A loaded ROM is checked (`describe`: 128 KB; the checksum names the
  revision), kept in IndexedDB (`pce_mac_rom_library`) and remembered
  (`pce_mac_rom_choice`); the next visit starts with it. Without a remembered choice the
  oldest ROM of the library is used. The secondary controls (chevron) have the ROM list
  and a button that removes the selected ROM from the browser. A wrong file is refused
  with a message in the notice.
- **Memory**: a drop-down list in the top bar (1, 2, 2.5, 4 MB; default 4 MB). A change
  restarts the machine and is remembered (`pce_mac_ram_kb`).
- **Floppy**: the floppy button adds the image to the library (or a new revision of the
  entry with the same name, when it is in no drive) and inserts it into a free drive (the
  internal one first; the page never takes a floppy out of the Mac); the save button
  downloads it with the Mac's changes (or the last floppy the Mac ejected).
- **Layouts**: *Work* (the library beside the screen, default) and *Emulation* (the screen
  alone), with a splitter; the library and snapshot buttons show and hide their panels.
- **Status line**: paused/fps/speed/size and the last message (insert, eject, ROM name).
- **CRT** (off until the user turns it on; `pce_mac_crt_enabled`; `?crt=0|1` overrides it
  for one visit), turbo, audio,
  fullscreen (display or workspace), mouse capture: as in pce_ST.

Not ported yet: the phone
layout (action bar, tools sheet), themes, the drive LEDs.

## Server (`scripts/serve.js`)

`node scripts/serve.js [port]` serves `/web/`, `/core/mac_config.js` and `/build/out/`
only; **never** `roms/user/`. No caching; COOP/COEP headers. Tests:
`tests/library/serve.test.js`.

## Browser tests (`tests/browser/`)

`node tests/browser/browser.test.js [--only=text]` starts its own server and a headless
Chrome (`cdp.js`, the DevTools protocol without dependencies; `CHROME=/path`).

- Tests that boot the Mac give the page the user's files from `roms/user/` through the
  file pickers, as a user does, and print `NOT RUN` without them.
- The others use a **fake 128 KB ROM**: an unknown checksum, the first stack pointer
  even, the first PC in the ROM and `BRA.S *` there, so the CPU loops and the clock
  advances (a ROM of `0xFF` bytes stops the CPU at once: odd stack pointer, then a double
  exception).
- The runner closes the pages a failed test left open (with their storage), so that one
  failure does not make the next tests fail.

Known traps when writing tests (pce_ST's apply too: software WebGL, so `?crt=0`; key
presses of several frames; loose timing thresholds):

- **The Finder draws its desktop before it takes input.** It empties the event queue when
  it starts, so keys typed then are lost. Wait for the Finder's picture **and** frame 1300
  (`bootToFinder`).
- The text "Macintosh" contains "tos": search words with `\b`.
- The `pointerlockchange` handler runs a moment after `pointerLockElement` is set: wait
  for what the handler changes.
