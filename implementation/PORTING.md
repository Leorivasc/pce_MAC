# Porting the web shell from pce_ST

The source is `reference/pce_ST/` (pce_ST commit `a6b7805`, read-only). pce_ST's shell
came from jsA8E the same way: copy, rename, change for the machine, test, record. This
file is the plan and the record. Update the "Done" column when a piece is ported.

## Rules for every piece

1. Copy the file into the project (same place in the tree unless said otherwise).
2. Rename: `PCE_ST` -> `PCE_MAC`, `pce_st_` -> `pce_mac_`, `pce_st` -> `pce_mac`
   (globals, storage keys, IndexedDB names, CSS classes, file names such as
   `st_app.js` -> `mac_app.js`). No reference to pce_ST, jsA8E or A8E stays in code,
   comments, UI text or paths.
3. Remove what is only for the ST (see the tables). Do not leave dead code "for later".
4. Port the matching tests from `reference/pce_ST/tests/` in the same change, and adapt
   them to the Mac. A ported test must be checked to fail when the code is broken.
5. Record it here (Done column) and in `NOTES.md` (a finding when something new is learned).
6. Third-party files (fonts, icons, shader) get their notice in `NOTICE.md` when copied.

## The Mac's particularities (what the shell must change)

| Topic | Atari ST (pce_ST) | Mac Plus (PCE_MAC) |
|---|---|---|
| ROM | EmuTOS is free and bundled: the page starts by itself | **No free ROM.** The page must ask for the user's ROM on the first visit and keep it in the ROM library (IndexedDB). Without a ROM: a clear screen that explains it, not an error. CI cannot boot the machine. |
| Screen | 640x400 mono or 320x200 color, 71/60 Hz | 512x342 mono, 60.15 Hz, fixed. No monitor selector. Square pixels. |
| CPU clock | 8 000 000 Hz | 7 833 600 Hz (frame = 130 240 cycles) |
| Audio | PSG, 48 000 Hz | 22 255 Hz, 8-bit PWM. The worklet must resample (or the context must run at that rate). |
| Mouse | Two buttons, IKBD relative | **One button**. Relative through the VIA/SCC, with Pointer Lock as pce_ST (decision: no absolute mode). The System accelerates the mouse. |
| RAM | Fixed per machine | Drop-down list in the top bar (1, 2, 2.5, 4 MB; default 4 MB). A change restarts the machine. |
| Keyboard | ST layout, Help/Undo | Mac Plus keyboard (M0110A): **Command** (`AltLeft` in PCE), **Option**, no Control on the original Plus keyboard (check PCE's key table), no function keys. New keymap and new on-screen keyboard. |
| Joystick | Yes (IKBD) | **None.** Drop the joystick, the keyboard joystick and the gamepad. |
| Floppy formats | `.st`, `.msa`, `.stx` (Pasti) | DiskCopy 4.2 (`.image`, `.dc42`), raw 400K/800K (`.img`, `.dsk`), maybe `.psi`/`.pri`. MacBinary-wrapped images may appear. `.image.rsrc` files beside images are Mac resource forks from copies: ignore them. |
| Floppy file view | FAT12 (`st_image.js`): list, read, add files | **MFS** (400K, System 1-2) and **HFS** (800K, System 3+): a new reader. Adding files to HFS is much harder than FAT12: plan it as its own step. Files have resource forks and type/creator codes. |
| Disk change | Eject + insert with a 0.5 s gap (finding 27 of pce_ST) | The Mac ejects floppies by itself (software eject, PCE message `disk.eject`). The page must follow the Mac's ejects and offer insert; the "Download" of a floppy must flush it first. To study. |
| Hard disk | ACSI, FAT16, C:/D:, built by `hd_image.js` | **SCSI** (ID 6 and 5, PCE drives 128 and 129). Blank disks need an Apple partition map and a driver: the page makes blank disks and the user initializes them in the Mac (Apple HD SC Setup 1.2.1 refuses PCE's disk, a patched 7.3.5 works; `NOTES.md`, findings 16-17). |
| Snapshots | Heap dump (works for any PCE machine) | Same technique. Test it again for the Mac (disk files are outside the heap). |
| Boot time | ~18 s emulated (floppy time-outs) | ~7 s to the "?" floppy, ~12.5 s to the Finder from a floppy |

## Inventory of `reference/pce_ST/`

Action: **Copy** (rename only), **Adapt** (keep the structure, change for the Mac),
**Replace** (write new code for the Mac, the ST file is only an example), **Drop**.

### Core, build and scripts

| File | Action | Notes | Done |
|---|---|---|---|
| `core/st_glue.c` | Replace | `core/mac_glue.c` (phase 1). Floppy insert, eject, flush, modified, inserted: done (interface version 2). SCSI hard disks with activity: done (`pce_mac_hd_*`, version 3). Floppy activity LEDs are still to add. | Partly |
| `core/st_config.js` | Replace | `core/mac_config.js` (phase 1); `scsi: true` adds the SCSI controller (finding 17). | Yes |
| `scripts/build-core.sh`, `build_dirs.sh` | Adapt | Done in phase 1. | Yes |
| `scripts/serve.js` | Copy | Static server, no dependencies. With the first page. | Yes (never serves `roms/`; `tests/library/serve.test.js`) |
| `scripts/make-dist.sh`, `dist.htaccess` | Adapt | With deployment. | Yes: no ROM (it stops if `dist/` would hold a ROM or a disk image), `PCE_MAC_DIST_DIR`; `tests/library/make_dist.test.js` and a browser test of the site under a subpath |
| `.github/workflows/publish-web.yml` | Adapt | The workflow cannot run tests that need the ROM; they will print `NOT RUN`. | Yes: the same steps with this project's suites (also the machine wrapper); checked by a local run in a copy without `roms/user/` |

### Page and run loop (phase 2, step 1)

| File | Action | Notes | Done |
|---|---|---|---|
| `web/js/core/st_app.js` | Adapt | -> `mac_app.js` (`PCE_MACApp`): create, run loop, frame pacing (60.15 Hz), audio queue, input, snapshots. Remove ST media rules (finding 27 gap, STX, ACSI, keypad joystick). | Yes (snapshots: step 2; follows the Mac's ejects; also runs in Node, `tests/core/mac_app.test.js`) |
| `web/js/core/app_proxy.js` | Adapt | Same message shape. | Yes (`onFloppyEjected`) |
| `web/emulator_worker.js` | Adapt | Loads `pce_mac_core.js` and `mac_config.js`. | Yes |
| `web/js/core/keymap.js` | Replace | Browser `KeyboardEvent.code` -> PCE key names for the Mac (Meta/Alt -> Command, Option). | Yes (Alt/Meta = Command, Ctrl/AltGr = Option; `tests/library/keymap.test.js`) |
| `web/js/render/gl.js`, `software.js`, `shaders/*` | Adapt | Variable size already; 512x342. The CRT shader becomes a monochrome, sharp CRT look, off by default (decision; `WEB.md`). | Yes |
| `web/js/audio/worklet.js` | Adapt | 22 255 Hz source. | Yes (the AudioContext runs at 22 255 Hz) |
| `web/index.html`, `web/style.css`, `web/js/app/ui.js`, `web/js/app/pce_st.js`, `web/assets/leds.png` | Adapt | Remove ST controls (monitor selector, joystick, keyboard joystick, hard-disk ACSI panel for now). Add the ROM request flow and the RAM drop-down list in the top bar. The page does not say where to get Apple's system software. | Yes, reduced: one theme, no phone layout yet, no panels (`WEB.md`) |
| `web/vendor/*` | Copy | Font Awesome and fonts; add their notices to `NOTICE.md`. | Yes |
| `tests/browser/cdp.js` | Copy | DevTools client. | Yes |
| `tests/browser/browser.test.js` | Adapt | Port the tests of each piece with it. Tests that boot the Mac need the ROM: give the test page the user's ROM from `roms/user/` and report `NOT RUN` without it. | Yes for step 1 (17 tests) |

### Library (phase 2, step 2)

| File | Action | Notes | Done |
|---|---|---|---|
| `web/js/core/rom_library.js` | Adapt | **First**: the page cannot start without it. Accept the 128 KB ROMs of the Mac Plus and the Mac 512Ke (decision); refuse other sizes with a clear message. Check the checksum (first 4 bytes) to name the ROM. | Yes (in step 1; `describe` names the ROM by its checksum; `tests/library/rom_library.test.js`) |
| `web/js/core/disk_library.js`, `web/js/app/disk_library_ui.js` | Adapt | Formats: DiskCopy 4.2 and raw. Revisions from guest writes. Remove STX and FAT12-specific code. | Yes (`LIBRARY.md`; no contents view yet, no FAT12 building, no LEDs) |
| `web/js/core/library_archive.js`, `library_package.js`, `snapshot_codec.js` | Copy | Generic (packages, ZIP-like archive, snapshot compression). Keep the archive contract fixture test. | Yes (Mac names; the archive fixture made again, see `LIBRARY.md`) |
| `web/js/core/st_image.js` | Replace | `mac_image.js`: DiskCopy 4.2 header and checksums; MFS and HFS directory reader (list and read files). Writing files: later, own step. | Yes for reading (DiskCopy and raw images, blank floppies, HFS/MFS reader, verify); writing files: later |
| `web/js/core/stx_convert.js` | Drop | Pasti is ST-only. | Yes (dropped) |
| `web/js/app/snapshot_ui.js` | Adapt | | Yes |

### Automation (phase 2, step 3)

| File | Action | Notes | Done |
|---|---|---|---|
| `automation/headless.js`, `automation/mcp_server.js`, `AUTOMATION.md` | Adapt | Same API shape; Mac screen, keys and media. | Yes: built on `PCE_MACApp` (not on the core directly); no joystick or FAT12 building; SCSI hard disks by SCSI ID; HFS/MFS listing; the Mac's ejects (`AUTOMATION.md`) |
| `tests/automation/*` | Adapt | Need the ROM for most tests. | Yes: a fake ROM makes most tests run without the user's files |

### Remote sync and hard disks (phase 2, step 4)

| File | Action | Notes | Done |
|---|---|---|---|
| `web/js/app/remote_library.js`, `remote_workspace.js`, `remote_sync_ui.js`, `tests/library/remote_*` | Copy | WebDAV sync is generic. Change the folder names and the file types it accepts. | Yes (blob types `image`, `dc42`, `img`, `dsk`; the PRG blob test became a blob type test; identity file `.pce-mac-remote.json`) |
| `web/js/core/hd_image.js`, `hd_library.js`, `web/js/app/harddisk_ui.js`, `hd_remote.js` | Replace / Adapt | SCSI instead of ACSI; no FAT16 builder. The library and the WebDAV button carry over. | Yes: `hd_image.js` replaced by `mac_hd_image.js` (blank disks, partition map, HFS partitions; `tests/library/mac_hd_image.test.js`); `hd_library.js` (`pce_mac_hd_library`, up to 128 MB, units SCSI ID 6 and 5 without TOS's C:/D: rule), `harddisk_ui.js`, `hd_remote.js` with their tests (`hd_library`, `hd_remote`); in `mac_app.js`, the proxy, the worker, the page (hard-disk browser tests) and the automation (`mountHardDisk`, `createHardDisk`, `ejectHardDisk`, `readHardDisk`, `listFiles { hardDisk }`) |

### Input extras

| File | Action | Notes | Done |
|---|---|---|---|
| `web/js/app/keyboard.js` | Replace | On-screen Mac Plus keyboard. | Yes: the M0110A layout, caps lock as a locking key (`NOTES.md`, finding 18); `tests/library/keyboard_layout.test.js` and browser tests |
| `web/js/app/joystick.js`, `gamepad.js`, `tests/library/gamepad.test.js` | Drop | The Mac Plus has no joystick. | |

### Documents

| File | Action | Notes |
|---|---|---|
| `implementation/WEB.md` | Adapt | Becomes this project's `implementation/WEB.md` with the first page. Its "Known traps when writing tests" apply as they are. |
| `implementation/LIBRARY.md` | Adapt | With the library. |
| `DEPLOY.md` | Adapt | With deployment. Done (no ROM in the site; the folder `pce_MAC/`). |
| `implementation/NOTES.md` (pce_ST) | Read | Many findings apply to the shell (test isolation, painting decoupled from emulation, the hidden-library click bug, drag-and-drop traps). Read the ones for each piece before porting it. |
| `implementation/jsA8E_integration.md` | Read | Background on the shell's design. |

## Order

1. **Phase 2, step 1: the page runs the Mac.** `serve.js`, `mac_app.js`, proxy, worker,
   keymap, renderer, worklet, a reduced `index.html`/`ui.js`, `rom_library.js` with the
   "give me your ROM" flow, one floppy from a file picker. Browser tests: boot to "?"
   and to the Finder with the user's files, keyboard, mouse (Pointer Lock), audio,
   pause, turbo.
2. **Step 2: the library.** Disk library with DiskCopy/raw, snapshots, file view (MFS/HFS
   read only).
3. **Step 3: automation and MCP.**
4. **Step 4: remote sync, SCSI hard disks, on-screen keyboard, deployment.**

The user's decisions (mouse, CRT look, RAM list, ROMs, name) are in `REQUIREMENTS.md`
("Decisions"). New questions go in its "Open questions".
