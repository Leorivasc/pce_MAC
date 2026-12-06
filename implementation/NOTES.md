# PCE_MAC: implementation notes

Read before planning; update after every improvement. Goal, scope and risks are in
`REQUIREMENTS.md`; the plan for the shell is `PORTING.md`; the core's functions are in
`CORE_API.md`.

**Project language: English.** Documentation, UI text, messages, code comments and test
names are all in English. Conversations about the project may be in any language.

## Status

- **Phase 0 (feasibility):** **done** (2026-12-05). A one-day spike outside any repository
  built PCE's Mac Plus core to WASM and booted it to the Finder (finding 1). The spike was
  then deleted; its results are here.
- **Phase 1 (core as a library, tested in Node):** **done** (2026-12-05). `core/mac_glue.c`,
  `core/mac_config.js`, `scripts/build-core.sh`; 19 core tests and 2 library test files.
- **Phase 2 (the web shell, ported from pce_ST):** **in progress**. Plan and order in
  `PORTING.md`. Done: run-time floppies in the core (`pce_mac_disk_*`, interface version 2,
  findings 7-8); **step 1, the page runs the Mac** (2026-12-05): server, `PCE_MACApp`, proxy,
  worker, keymap, renderer with the monochrome CRT filter, audio at 22 255 Hz, keyboard,
  Pointer Lock mouse, touch, the ROM library and its first-visit notice, the RAM list, one
  floppy from a file picker, the Mac's own ejects (findings 9-11). Architecture:
  `WEB.md`. **Step 2, the library** (2026-12-05): `mac_image.js`, the disk library with
  its package and archive, the panel, the Work/Emulation layouts, save-back of the Mac's
  writes and ejects, the workspace, snapshots and their panel (finding 12; `LIBRARY.md`).
  **Step 2d** (2026-12-05): an HFS and MFS reader in `mac_image.js` and the panel's
  contents view (finding 14). Step 2 is done. **Step 3, automation** (2026-12-05):
  `automation/headless.js` and `automation/mcp_server.js` on top of `PCE_MACApp`
  (finding 15; `AUTOMATION.md`). **Step 4** in progress: remote sync (WebDAV) is done
  (`LIBRARY.md`); **SCSI hard disks are done** (2026-12-05, findings 16-17): the core's
  `pce_mac_hd_*` (interface version 3), `mac_hd_image.js` (partition map, HFS
  partitions), the hard-disk library and panel (SCSI ID 6 and 5, the activity lights, the
  server by hand), the automation's hard-disk actions. **The on-screen keyboard is done**
  (2026-12-05, finding 18). **Deployment is ready** (2026-12-05, finding 19): `make-dist.sh`,
  the GitHub Pages workflow on `web_publish`, `DEPLOY.md`; the first run on GitHub
  (2026-12-06) built, tested and published the site. **Phase 2 is complete.**
- **Remote library safety** (2026-12-11, finding 21): five layers against a wiped
  `library.json` or workspace package; `tests/library/remote_library_safety.test.js`.
- **Neon Deck page** (2026-12-17, finding 23; branch `neon_deck`): `web/deck.html`, an
  experimental second page on p5.js and Neon Deck, ported from A8E's deck. `index.html`
  is not changed. `implementation/NEON_DECK.md`.
- **After phase 2:** other Mac models were evaluated and are not pursued: the Plus stays
  the only machine (`REQUIREMENTS.md`, decision 7, 2026-12-06).
- The HFS/MFS reader read and verified 16 real floppies of the user (10 MFS: the 128K
  bundle and System 3.2 installation disks; 6 HFS: System Tools, Excel, Word) without an
  error (2026-12-05; none of them is in the repository).

## How the project started (2026-12-05)

- **Decision (user):** the Mac is a **new, independent project**, not a part of pce_ST.
  Reasons: pce_ST's code is ST-specific everywhere (names, storage, FAT12, TOS, IKBD, ACSI),
  changing it for two machines would risk a working product, and what is different on the
  Mac (HFS, SCSI, no free ROM) is the hard part anyway. A shared "shell" library may be
  extracted later if a third machine comes (with three cases it is clear what is common).
- **How:** like pce_ST from jsA8E: copy, rename, change, test, record. To work without the
  pce_ST repository, a read-only copy of its source is in `reference/pce_ST/` (pce_ST commit
  `a6b7805453fa3a33a6822e71ac83ee90c77fe49f`, without `third_party/` and `roms/`).
- **PCE:** `third_party/pce/` is a byte-for-byte copy of pce_ST's vendored PCE (the PCE.js
  fork <https://github.com/Leorivasc/pce>, commit `b2e4b44cae00`), taken with
  `git archive` from pce_ST. It is a plain copy, not a `git subtree` (see "PCE inside the
  repository").

## Decisions for phase 2 (user, 2026-12-05)

Pointer Lock mouse (relative only); monochrome CRT look (no color bleeding), and after
the first version looked poor, the sharp picture by default with a sharp CRT filter as an
option (`WEB.md`, "Rendering"); RAM in a
drop-down list in the top bar (1, 2, 2.5, 4 MB; default 4 MB; a change restarts the
machine); name `pce_MAC`, remote later; Mac Plus and 512Ke ROMs accepted; the page does
not say where to get system software. Details in `REQUIREMENTS.md` ("Decisions").

## How to build and test the core

Requirements: `emsdk` 7.0.0 in `~/emsdk` (or `EMSDK_DIR`), Node, Python 3, make. On Windows:
WSL (see `README.md`).

```bash
scripts/build-core.sh                         # ~25 s under WSL -> build/out/
node tests/core/core.test.js                  # 31 tests, ~15 s (11 need roms/user/)
node tests/core/mac_app.test.js               # 18 tests, ~5 s (3 need roms/user/)
for t in mac_config build_script serve keymap rom_library mac_image library_archive library_package disk_library snapshot_codec remote_workspace remote_library remote_library_metadata remote_library_tombstones remote_library_blob_types remote_library_safety; do node tests/library/$t.test.js || break; done
node tests/browser/browser.test.js            # 35 tests, ~2 min, Chrome (9 need roms/user/)
node tests/automation/headless.test.js        # 15 tests, ~5 s (2 need roms/user/)
node tests/automation/mcp.test.js             # MCP server over stdio
node tests/core/core.test.js --only=Finder    # one test
```

- Output: `build/out/pce_mac_core.js` (`MODULARIZE`, factory `PCE_MACCoreFactory`) and
  `pce_mac_core.wasm` (~350 KB). `build/` is in `.gitignore`.
- The user's ROM and System disk are in `roms/user/` (ignored by git); see
  `roms/user/README.md`. Tested with a Mac Plus ROM revision 3 (checksum `4D1F8172`) and
  "Plus System Tools v1.1" (DiskCopy 4.2, 800K).

## Core architecture (phase 1)

`core/mac_glue.c` **replaces PCE's `src/arch/macplus/main.c`** (not linked). PCE's other
Mac Plus objects (68000, VIA, SCC, IWM, SCSI, RTC, video, sound, keyboard) are linked as
they are, without SDL and without a main loop (`--no-entry`). The object list comes from
PCE's own Makefile (`PCE_MACPLUS_OBJ`, `PCE_MACPLUS_OBJ_EXT`); only those objects are built.

| Area | How it is solved |
|---|---|
| Video | PCE's `null` terminal keeps `trm->buf` (RGB, 3 bytes per pixel, 512x342). |
| Frames | PCE's Mac video has no frame counter. The glue puts itself in front of the vertical-blank callback (`video->set_vbi`) and counts rising edges (`pce_mac_step_frame`, `pce_mac_frame_count`). |
| Audio | The `null` sound driver's `write` is replaced by the glue's queue. Unsigned samples (0x8000 = silence) become signed. Padded with zeros to follow emulated time exactly. |
| Input | `trm_set_key` / `trm_set_mouse`; Command = `AltLeft`. |
| Media | Floppies through the IWM, named in the configuration. Run-time changes: not done yet. |
| Loop | `pce_mac_step_cycles(n)` / `pce_mac_step_frame()`; the caller sets the pace. |
| State | `peek8/poke8`, `reg`, `state_hash` (FNV-1a of RAM, registers, frame, clock, video). |
| Time | `pce_mac_set_time(seconds)` fixes what `time()` returns (`--wrap=time`); then it advances with emulated time. |

## Findings

### 1. Feasibility spike (2026-12-05)

- PCE's Mac Plus core builds to WASM with the same method as pce_ST's ST core. Two things
  were needed: (a) the PCE.js fork's `cmd_68k.c` has a browser main loop that includes
  `SDL.h` under `#ifdef EMSCRIPTEN`; Emscripten 7 has no SDL without `-sUSE_SDL`. That loop
  is not used, so the build compiles **that one file without `-DEMSCRIPTEN`** (no patch to
  PCE). (b) `PCE_BRK_STOP` is in `lib/sysdep.h` for the Mac (not in a machine header).
- With a blank ROM the machine is built and clocked; the CPU takes double exceptions. With
  the real ROM it shows the "?" floppy; with the System Tools floppy it reaches the Finder.
- Speed in Node: about 20-35x real time (no painting).

### 2. Floppies: the IWM path, not "Sony" (2026-12-05)

PCE has two ways to give the Mac a floppy: the real controller (**IWM**, GCR encoding) and
**"Sony"**, a shortcut that replaces the ROM's floppy driver and needs PCE's extension ROM
(`macplus-pcex.rom` at `0xF80000`). With the spike's configuration (Sony enabled, no IWM
section) the floppy was loaded by PCE (`DISK: drive=1 ... blocks=1600`) but the Mac never
saw it. Declaring the IWM drives with `inserted = 1` made it boot. The IWM is the faithful
path, so it is the only one configured. Sony was not investigated further.

PCE's extension ROM is **not needed**: booting to the Finder gives the same state hash with
and without it, so it is not built, copied or configured.

### 3. Determinism (2026-12-05)

- The Mac's RTC reads the host's `time()`, also when a start time is configured (it keeps
  the host time as its base). The link wraps `time` (as pce_ST does); `pce_mac_set_time`
  fixes it. Test: two machines started 1000 s apart show exactly 1000 s apart in the Mac's
  `Time` global (`0x20C`), and the elapsed time follows emulated time.
- The only other host-clock reader is `pce_get_interval_us` (`gettimeofday`), used by
  `mac_realtime_sync`, which returns at once when built with `-DEMSCRIPTEN`, and by
  `mac_clock_discontinuity`, which only stores the value for it. Nobody calls `pce_srand`.
- Same input -> same state hash, stepping by frames or by cycles (test with the real ROM).

### 4. Audio (2026-12-05)

- 370 samples per frame = 22 255 Hz, written at every vertical blank. The ROM's startup
  beep appears from frame 4 (peak ~4800); afterwards the Mac is silent.
- When the speaker turns on, PCE first writes 4096 samples of silence (a latency buffer for
  real devices). Without care that would put the queue 4096 samples ahead of emulated time.
  The glue drops samples more than 1024 ahead of emulated time. Test: after the beep, the
  sample count is still exactly `floor(clock * 22255 / 7833600)`.

### 5. Memory map and registers (2026-12-05; found while writing the tests)

- After a reset the **ROM overlays address 0**; RAM is at `0x600000` until the ROM turns the
  overlay off. A test that wrote to `0x10000` with the blank ROM read back `0xFF`. The test
  now documents the overlay.
- PCE's register names are **lowercase** (`pc`, not `PC`); an unknown name gives 0.

### 6. Boot timeline with the Mac Plus ROM (emulated time, 60.15 frames per second)

| Frame | Without a disk | With System Tools 1.1 |
|---|---|---|
| 4 | startup beep | startup beep |
| ~360-420 | gray desktop, blinking "?" floppy | "Welcome to Macintosh" (by ~600) |
| ~750 | | Finder complete (menu bar, disk icon, Trash) |

The tests use frame 600 for the "?" and frame 1200 for the Finder, with margin.

### 7. Run-time floppies (2026-12-05)

- PCE's IWM keeps a GCR copy of the floppy. It writes it back to PCE's disk only on an
  eject (`iwm_drv_set_eject`), and PCE's disk writes its file on "commit" (or when it is
  deleted). The glue adds `pce_mac_disk_flush`, which writes back without an eject.
- PCE's "commit" of a DiskCopy image **rewrites the file even when nothing changed**, and
  the bytes are not the same as the original (a flush of an untouched blank image changed
  the file). The glue wraps `iwm_drv_save` (`--wrap`) to know when there is something to
  save, and commits only then.
- When the Mac ejects a floppy (Finder, Command-E), the drive becomes empty but the disk
  stays in PCE's list, with the changes not yet in the file. `pce_mac_disk_modified`
  stays 1 until a flush. Test: the folder made in the Finder is in the file only after
  the flush.
- **Raw images:** PCE reads a raw 400K/800K image with its Mac reader (sectors in the
  Mac's order) only if there is an HFS (`BD`) or MFS (`0xD2D7`) signature at offset 1024.
  Without one (a blank raw image) it opens a plain block device, and the IWM cannot load
  that (`iwm_drv_load` fails; not studied further). A DiskCopy 4.2 image of zeros loads,
  and the Mac sees an unreadable disk. The page must give a DiskCopy header to raw images
  without a volume, and make blank floppies as DiskCopy 4.2.
- Finder tests: "New Folder" (Command-N) needs an open window (Command-A, Command-O
  first). With "Plus System Tools v1.1" the catalog gets two copies of the name "Empty
  Folder" (blocks 17 and 22), and the Finder's own resources already had two.

### 8. Changing the version of the interface

`pce_mac_version` is 2. The page and automation must check it when the module loads, as
pce_ST does (a cached old `.wasm` next to new JS fails in confusing ways).

### 9. PCE checks the DiskCopy checksum (2026-12-05)

A DiskCopy 4.2 image whose data checksum (header offset 72) does not match its data is
refused by PCE (insert returns 3). Images made by tests (and later by the page, for blank
floppies) must carry the right checksum: for each big-endian 16-bit word,
`sum = ror32(sum + word, 1)`. A blank image of zeros has checksum 0, which hid this at
first.

### 10. The page: audio, ROM and tests (2026-12-05)

- **Audio:** the `AudioContext` is created at 22 255 Hz (Chrome accepts 3 000-768 000 Hz)
  and the browser converts it for the device; the worklet needs no resampling. The test
  checks `sampleRate === 22255` and the context running.
- **ROM:** the page never brings a ROM. A loaded file must be 128 KB; the first 4 bytes
  (the checksum) name it: `4D1EEEE1`, `4D1EEAE1`, `4D1F8172` are the Mac Plus/512Ke
  revisions 1-3; another 128 KB ROM is accepted as "Unknown". No test uses Apple's ROM
  unless the user's file is in `roms/user/`.
- **A fake ROM for tests:** a ROM of `0xFF` bytes stops the CPU at once in the page (the
  68000 takes its first stack pointer from the first 4 bytes: odd, so an address error,
  then a double exception), and the clock stops. The browser tests use a ROM whose first
  stack pointer is even, whose first PC (bytes 4-7) is `0x400008`, and `BRA.S *` (`60 FE`)
  there: the CPU loops and the clock advances.

### 11. Browser tests: the Finder is not ready when it is drawn (2026-12-05)

Two keyboard tests passed alone and failed in the full suite: the test typed as soon as
the Finder's desktop was on screen. The Finder empties the event queue when it starts, a
moment after it draws the desktop; the keys typed before were lost (more often on a loaded
machine). The tests now wait for the picture and for frame 1300 (the core tests used frame
1200 already). Also: a test that fails leaves its page open, with its ROM and preferences,
and the next test failed because of it; the runner now closes those pages.

### 12. Snapshots work by copying the module's memory (2026-12-05)

- pce_ST's technique works for the Mac: a new module with the same configuration and the
  same floppies, then the saved memory put back, gives the same state hash, and the same
  hash again after the same input (Node test at the Finder, with Command-O afterwards).
- Nothing outside that memory matters: the floppies the Mac uses are all PSI images held in
  memory (DiskCopy, and raw images read by PCE's Mac reader), with no open `FILE*`; the
  ROM is in memory too; the glue's clock base is a static variable.
- The module's memory is 17 MB (16.25 MiB) and does **not** grow, also after 40 floppy
  changes; so a snapshot always fits a new machine (a test checks this). If it ever grows,
  `loadSnapshot` refuses with "does not match this machine's memory layout".
- `mac_app` has a `time` option (the RTC's start, as `pce_mac_set_time`) for repeatable
  runs; the page uses the real time.

### 13. The page never takes a floppy out of the Mac (2026-12-05; bug found by the user)

On the Atari ST the user takes a floppy out by hand; the Mac ejects its floppies itself
(Finder: drag the icon to the Trash, or File > Eject). The library panel, ported from
pce_ST, could take a floppy out of a drive (an "Unmount" button, the drive check boxes,
inserting over a floppy, a new revision or the delete of a floppy in a drive, the toolbar
button on a full internal drive). Doing that while the Mac uses the floppy is like pulling
it out of a real Mac: **the system breaks** (seen by the user).

Rule now: while there is a machine, the page never takes out a floppy the Mac has and never
inserts over one. The library's `mountDisk`/`unmountDisk` callbacks (`ui.js`) refuse with
"The Mac is using the floppy in the ... drive. Eject it in the Mac first: ...", so every
library operation that would do it fails cleanly before it changes anything. The panel has
no button to take a floppy out; its drive check boxes only insert a floppy that is in no
drive into a free drive, and say how to eject. The toolbar button uses a free drive (the
internal one first) and says so when both are full. A floppy leaves a drive only when the
Mac ejects it (`floppyEjected`). Without a machine (no ROM) the library may still change
floppies. `PCE_MACApp.mountFloppy`/`unmountFloppy` themselves still take floppies out (for
tests and later automation); the rule is in the page. Tests: three browser tests (written
first, they failed) and the revision test, changed: a new revision of a floppy in a drive is
now refused.

### 14. Reading HFS and MFS floppies (2026-12-05)

- `PCE_MACImage.openVolume` reads both file systems, read only. **HFS:** the Master
  Directory Block at offset 1024; the catalog and the extents file are B-trees whose leaf
  nodes are walked through their forward links from the header node's first leaf (no
  index search is needed to list a folder); a fork is its three extents from the catalog
  record plus the extents file's records for that file and fork. **MFS:** a flat file
  directory, and a map of 12-bit entries that chains a file's allocation blocks. Names are
  Mac Roman. Dates are taken as UTC (the Mac stored local time).
- Checked against the user's "System Tools" floppy: the root, the System Folder, the
  Finder (`FNDR`/`MACS`, 55 KB, nearly all resource fork) and the System (`ZSYS`/`MACS`)
  read, and `verify` reads every fork of every file without an error. The always-run tests
  use volumes built by `tests/library/mac_volume_fixture.js` (no Apple software): folders,
  a file in 7 pieces (4 in the extents file), a catalog of several leaf nodes, MFS block
  chains, Mac Roman names, damaged volumes.
- `verify` now walks the file system; an image with a volume signature but no readable
  volume is invalid (the earlier test that called such an image valid was changed).
- Not done: writing (adding files), the desktop database and Finder positions, the
  catalog thread records (not needed to list), HFS volumes larger than a floppy.

### 15. Automation on top of the page's machine wrapper (2026-12-05)

- pce_ST's `headless.js` drove the core directly and repeated the page's floppy and
  snapshot code. Here the automation creates a `PCE_MACApp` (it already runs in Node) with
  the real core, so floppies, the Mac's ejects and snapshots are the page's code. Two
  functions were added to `mac_app.js` for it, with tests: `stepCycles(n, keepAudio)`
  (time in cycles, the sound kept for `captureAudio`) and `key(name, down)` (a browser
  code or a PCE name).
- The rule of finding 13 holds here too: `ejectFloppy` and `mountFloppy` on a drive the Mac
  has are refused (`drive_in_use`) unless `force: true`. The Mac's ejects are kept
  (`getState().ejected`, `readFloppy { ejected: true }`).
- No ROM in the repository: `boot` needs one (default `roms/user/macplus.rom`), and the
  MCP server starts unbooted without one. The tests use a fake 128 KB ROM (finding 10), so
  13 of the 15 automation tests and the MCP test run without the user's files.
- `runUntilStable` is not a good way to wait for the start-up: the screen is black and still
  for a while after power-on, and the "?" blinks. Run a number of frames instead.

### 16. Initializing a SCSI hard disk (2026-12-05; experiment, no project code yet)

- The core already attaches a disk at SCSI ID 6 (`mac_config.js`, `hardDisk`). A raw image
  of zeros (20 MB) loads with `type = "auto"` (40960 blocks, CHS 40/16/63).
- **Apple HD SC Setup 1.2.1** (a bootable DiskCopy floppy, it carries its own System) does
  not accept PCE's disk: "Drive selection failed. Unable to locate a suitable drive". Other
  inquiry names (`vendor`/`product` in the `scsi.device` section: `SEAGATE ST225N`,
  `QUANTUM P40S`) do not change this. The cause was not found (PCE's SCSI debug messages
  need `-DDEBUG_SCSI`, and `scsi.c` then needs `-Wno-implicit-function-declaration`).
- **HD SC Setup 7.3.5 (patched to accept any SCSI drive)**, run from a second floppy under
  the System of the 1.2.1 floppy, sees "SCSI Device: 6", initializes it and mounts it in
  the Finder. The result: block 0 `ER`, a partition map (`Apple_partition_map` 1-63,
  `Apple_Driver43` 64-95, `Apple_HFS` 96-40927, `Apple_Free`). The HFS reader
  (`openVolume`) reads the partition; `verify` refuses it today because it accepts only
  floppy sizes.
- **The System matters.** Booted from the 128K bundle's "System Disk" (400K, the System of
  the original Mac 128K), HD SC Setup 7.3.5 finds no drive ("Drive selection failed"), the
  same message as 1.2.1. Under System 3.2 ("Plus System Tools v1.1") or the System of the
  HD SC Setup 1.2.1 floppy it sees the disk. Found when the user's page showed the error
  (it was not the browser: Chrome, Firefox and Node behave the same).
- The patched application came as a StuffIt 5 file with only a resource fork. `unar -k
  visible` writes that fork as an **AppleDouble** file (82-byte header): take entry 2. It
  was put on an 800K HFS floppy with `hfsutils` (`hformat`, `hcopy -m` with a MacBinary II
  file). These are host tools for the experiment, not project dependencies.
- The formatted image holds Apple's driver, so it stays in `roms/user/` (never in the
  repository or in fixtures). Tests that need it are "needs the hard disk" and print
  `NOT RUN` without it.

### 17. SCSI hard disks in the page (2026-12-05)

- **PCE builds the SCSI controller only when the configuration has a `scsi` section**
  (`macplus.c`, `mac_setup_scsi`). Without it the Mac sees no SCSI bus, and a disk the glue
  attaches is never read. `core/mac_config.js` has `scsi: true` for an empty section (the
  defaults stay without one); `PCE_MACApp` always uses it. Found by a core test that failed.
- The glue attaches a disk at run time like pce_ST: PCE's disk 128 (unit 0) or 129
  (unit 1), and `mac_scsi_set_drive` gives the unit SCSI ID 6 or 5. An ID without a disk
  does not answer the selection (`scsi.c`), so an empty unit is not seen.
- The units are **SCSI ID 6 and ID 5**. There is no order rule like TOS's C:/D:: either
  unit can hold a disk alone. One disk cannot be in both units.
- The Mac only loads SCSI drivers when it starts, so a change on a machine that has run
  waits for the page's reset or power cycle (as in pce_ST). The Mac's own Restart (Special
  menu) does not apply it.
- Blank disks are all zeros: the Mac needs Apple's driver on the disk, which the page
  cannot make (finding 16). The panel says so when it creates or receives such a disk
  (`describe`: blank, no driver, not a Mac disk).
- Limit: 128 MB per image (the page keeps a copy in the worker, the core's file and the
  library). Snapshots are refused while a hard disk is mounted (the disk is outside the
  module's memory, as in pce_ST).
- **Checked by the user in the page (2026-12-05):** a new 20 MB disk, initialized with HD SC
  Setup 7.3.5 under System 3.2, the System Folder and Utilities Folder copied to it in the
  Finder, the floppies taken out: the Mac boots from the SCSI disk.
- The volumes the Mac mounted are read in tests from its VCB queue (low memory `0x356`,
  name at VCB offset 44): the System floppy alone gives one volume, with an initialized
  hard disk two.

### 18. The on-screen keyboard (2026-12-05)

- `web/js/app/keyboard.js` (`PCE_MACKeyboard`) is pce_ST's keyboard with the Mac Plus
  layout (M0110A: the main block with the arrow keys, and the keypad with clear, =, /, *).
  It sends `KeyboardEvent.code` values, so it goes through `keymap.js` like the physical
  keyboard. The keypad "=" is drawn and disabled: PCE's Mac keyboard has no code for it.
- Shift, option and command latch for one key (one tap) or lock (double tap), as in
  pce_ST. **Caps lock is a locking key** on the Mac Plus (it stays down mechanically), so on
  the page one tap puts it down and the next lets it up.
- Where it goes: under the screen, in the screen's column (Work layout: a grid row
  `input`; Emulation layout: after the screen; narrow screens: screen, keyboard, tools).
  The screen's height leaves room for it (`resizeDisplayCanvas`): without that the
  canvas overlapped the keyboard (a browser test found it).
- Test traps: the keys move up one frame after the keyboard appears (the screen shrinks),
  so the tests wait for the layout before they click; without a ROM the ROM notice covers
  the page and takes the clicks.

### 19. Publishing to GitHub Pages (2026-12-05)

- **Decision (user):** the same as pce_ST: GitHub Actions builds the `web_publish` branch
  and publishes it to Pages (the repository's Pages settings are ready). `dist/` and
  `build/` stay out of git.
- `scripts/make-dist.sh` copies `web/`, the core, `core/mac_config.js`, `COPYING`,
  `NOTICE.md`, a redirect and `.htaccess`. **No ROM** (pce_ST shipped EmuTOS; there is no
  free Mac ROM). As a safety net it stops, and removes the partial `dist/`, if a file
  there looks like a ROM or a disk image. `PCE_MAC_DIST_DIR` gives another output folder
  (tests).
- The workflow runs the core, machine wrapper, library, automation and MCP suites. On
  GitHub there are no Apple files, so 14 core, 4 wrapper, 3 automation and 3 library tests
  print NOT RUN. Checked here by running the same steps in a copy of the project without
  `roms/user/` (the core built beforehand): all pass, `dist/` is 1.5 MB.
- The workflow calls the scripts with `bash`, so it does not depend on the executable
  bit (files made on a Windows drive may not have it in git).
- A browser test serves `dist/` under `/pce_MAC/` (as on Pages) with a plain static
  server: the redirect, the core and a running machine (fake ROM), and no request outside
  the subpath. It fails if the redirect is made absolute.
- COOP/COEP: `serve.js` sends them, Pages cannot; nothing uses them yet (no
  SharedArrayBuffer), and the subpath test runs without them.
- **Verified on GitHub (2026-12-06):** the first run (push of `4140bf2` to `web_publish`)
  passed every step in about one minute (core build 19 s) and deployed. The site
  (`https://leorivasc.github.io/pce_MAC/`) serves the core as `application/wasm`, byte for
  byte the same `pce_mac_core.wasm` as the local build, and `roms/user/` answers 404. The
  user runs the emulator from it.
- **Not verified:** the site from `github.io` with remote sync (needs option B CORS
  headers on the Nextcloud).

### 20. System 7 and raw HFS images (2026-12-06; no project code)

- The Plus runs System 7.0 to 7.5.5. **Verified with System 7.1 on 800K floppies**
  (DiskCopy 4.2, 9 disks): "Disk Tools" boots to the Finder in Node, and the user
  installed System 7.1 from the "Install" disks onto a new SCSI disk in the page, with no
  problems.
- Most System 7 sets found on the Internet are 1.44 MB floppies. PCE has no SWIM MFM, so
  these cannot go in the floppy drive.
- Mini vMac `.dsk` files are raw HFS volumes, with no partition map and no driver.
  Experiment: a volume put behind the partition map and the driver of a disk initialized
  by HD SC Setup mounts and boots from SCSI ID 6. PCE's own "sony" driver (`pcex.rom`)
  also reads them, but it replaces the IWM, so it was not kept. Two Mini vMac System 7.5
  images stop at "Please insert the disk: ^0" by both paths; System 7.1 from real
  floppies does not, so the cause is probably those images.
- **Applications (user, 2026-12-06):** Microsoft Word 5.1a (6 floppies) and Excel 4.0
  (7 floppies) install from floppies onto the System 7.1 SCSI disk and run with no
  problems. The Word floppies were Disk Copy 6 (NDIF) images: chunks raw or ADC
  compressed, and the block map in the "bcem" resource of the resource fork. The page does
  not read NDIF; a temporary script outside the project converted them to DiskCopy 4.2.
  Reading NDIF in the page is a possible later feature (not approved).
- Possible later feature (not approved): convert a raw HFS volume into a SCSI disk with
  the driver of a disk from the user's library (the driver is Apple's, so it never comes
  from the project), and raise the 128 MB limit.

### 21. The remote library could be wiped (2026-12-11)

- **Bug (found in a sister project that has the same library code):** the library loads
  from IndexedDB in the background, and `getManifest` did not wait for it. A browser that
  synced before the load ended saw an empty library, which differs from the last sync, so
  it published an empty `library.json` with a correct ETag. Cleared library data with the
  sync settings kept (`localStorage`) does the same. The ETags do not help: the writer has
  the right ETag and the wrong content. A test with a simulated IndexedDB reproduced it
  here (the published index had no entries) before the fix.
- **Fix, five layers** (`REMOTE_LIBRARY_SAFETY.md`): the library describes itself only
  after it is loaded (and its floppies mounted again, for the workspace); a blank library
  never publishes; the replaced index or package is copied to `.bak` files (the last one,
  and the first one of each day) and nothing is published if the copy fails; cleanup does
  nothing on a blank remote index; an entry cannot leave the index without a deletion
  record or a redundant copy.
- **Second bug found by the tests:** `planImport` dropped an incoming entry whose content
  equals a local one under another id. With two floppies of the same content and other
  names, the second browser lost one, and its next publish removed it from the index.
  `keepCopies` keeps such entries. It is set only after the check before a publish has
  found a loss, so the existing merge results stay as they were (`remote_library.test.js`
  expects the same number of disks as before after a concurrent edit).
- New: `library.whenLoaded()`, `library.isBlank()`, `PCE_MACLibraryPackage.isRedundantCopy`,
  `PCE_MACRemoteWorkspace.backupRemoteFile`. The cleanup report has `blank: true`
  when it did nothing for that reason, and the dialog says so.
- **Cost:** a publish with `If-Match` now reads the old index first (a download when the
  sync had only a 304) and writes up to two backup files. They are never cleaned up
  (`REMOTE_LIBRARY_SAFETY.md`, section 6).
- **Not verified:** a real browser's IndexedDB and a real Nextcloud (the tests use an
  in-memory IndexedDB and the test WebDAV server); the `.bak` files with the Nextcloud
  CORS settings (they use only GET, HEAD and PUT).

### 22. The publish workflow failed on Node 22 (2026-12-11)

- **Symptom:** the "Library tests" step of `publish-web.yml` failed with exit code 1, so
  the steps after it (and the deploy) did not run. GitHub also showed "Node.js 20 is
  deprecated" for `actions/cache@v4` and `actions/setup-node@v4`. That is only a warning;
  it did not cause the failure.
- **Cause:** `tests/library/fake_indexeddb.js` used `.map(structuredClone)`. `map` calls
  its function with (value, index, array), so the index became the options argument of
  `structuredClone`. Node 18 ignores it; Node 22 and 24 throw `TypeError: Options cannot
  be converted to a dictionary`. Local runs used Node 18, so nothing failed.
- **Fix:** `.map(function (value) { return structuredClone(value); })`. A test helper
  changed; the test itself and the library code are the same.
- **Rule:** pass a function that takes one argument to `structuredClone` and to other
  functions with optional arguments (`parseInt` has the same trap). Run the library
  suites with Node 18 and with a newer Node before a push.
- **Not verified:** Node 22 itself (not installed here); it was checked with Node 24
  (the one in emsdk) and Node 18. The warning about the actions is not fixed yet.

### 23. The Neon Deck page (2026-12-17)

- **What:** `web/deck.html` and `web/js/deck/`, from A8E's deck (its guide,
  section 7), changed for the Mac: the 512x342 screen, the Mac Plus keyboard, the ROM and
  RAM choices, two floppy drives with the Mac's rules, SCSI ID 6 and 5, snapshots,
  remote sync, and telemetry from the Mac's low memory. Details:
  `implementation/NEON_DECK.md`.
- **Decisions:** the deck copies the main page's rules (`ui.js`, `harddisk_ui.js`,
  `snapshot_ui.js`) instead of sharing them, so that no base file changes; the vendored
  files go to `web/vendor/` (the project's place for them); the presets are EMULATION,
  WORK and STORAGE; a 128 KB file dropped on the screen is a ROM; the hard-disk server
  copies are not ported.
- **Bug found by the tests:** Neon Deck draws panels and routes clicks in a fixed list
  order, and the presets put the keyboard and the floppy library in the same place, so
  the keyboard opened from its launcher was under the library and its keys did not get
  the clicks. No fixed order works for every preset (the data feed and telemetry change
  places from one preset to the other), so a panel opened from a launcher now moves to
  the end of both lists (`deck_logic.moveToEnd`). Test: "the KEYBOARD launcher opens the
  keyboard on top of the library"; it fails without the move. A8E's deck had the same
  problem; fixed there too on 2026-12-18 (its `tests/deck_panel_order.test.js`).
- **Telemetry:** the low-memory addresses other than MemTop were not checked by an
  earlier test. The browser test checks them on a real boot to the Finder: MemTop is 4 MB,
  CurApName is "Finder", the zones are in order.
- **SNAPSHOTS panel (2026-12-18, seen in a screenshot of pce_ST's deck):** the four
  buttons took four rows of the 112 px wide panel, and the hint line was drawn at the
  panel bottom, so at the minimum height (160 px, the size in a short window) the text
  was on top of IMPORT and below the panel. Now the buttons are in a 2 x 2 grid (SAVE,
  LOAD, EXPORT, IMPORT), the slot is in short lines (state, short date, ROM, memory and
  size) and the hard-disk rule is in the tooltips of SAVE and IMPORT. Test: "the
  SNAPSHOTS panel at its minimum height ..."; it failed before the fix. Same fix in
  pce_ST and A8E.
- **Short windows (2026-12-18, found while porting the deck to pce_ST):** the left column
  (DECK TOOLS to y = 288, PANELS 300 px, SNAPSHOTS 160 px) needs a canvas 780 px high;
  below that SNAPSHOTS was partly below the canvas. Now, when it does not fit, SNAPSHOTS
  goes to the right end of the low row; in WORK the library is narrower. It is never
  placed below the canvas. Tests first, over 8 window sizes (`deck_logic.test.js`). Same
  fix in pce_ST and A8E.
- **DONE in section 24 (was PENDING, agreed with the user on 2026-12-18), layout:** the same check
  shows other default rectangles outside the canvas or overlapping: in EMULATION the
  low-row panels are below the canvas at 1366 x 768 and larger; TELEMETRY and REMOTE SYNC are below the canvas under about 860 px;
  MEDIA overlaps DATA FEED (WORK) and REMOTE SYNC (STORAGE) under about 800 px; the library
  and the hard disks are under their minimum height in some sizes.
- **Tests:** `tests/library/deck_logic.test.js` (29), `tests/browser/deck.test.js` (19,
  one needs the ROM and the System disk).
- **Not verified:** real touch devices, Firefox and Safari, HiDPI, a real WebDAV server
  from the deck, the CRT filter on a real GPU. **Open:** legal review of p5.js v1.4.1
  (LGPL-2.1) and of Neon Deck (`neon-deck-starter` has no license file) before a release;
  `make-dist.sh` ships them with the rest of `web/`.

### 24. The deck layout in short and narrow windows (2026-12-18, branch `neon_deck`)

- **Request (user):** the PENDING layout item of section 23, in the four projects together.
- **Problem:** at the old minimum canvas (1100 x 700) there is not enough room for every
  panel at its minimum size: the side column needs 850 px in EMULATION (MACHINE 200,
  MEDIA 250, TELEMETRY 340), the STORAGE low row needs 620 px (library 320, hard disks
  290). Also `deck.html` had `overflow: hidden`, so the parts of the canvas outside the
  window could not be reached.
- **Decision (user):** the canvas grows, and the page scrolls in a smaller window. No
  overlap, and every panel keeps its minimum size.
- **Fix:** the same as pce_ST's finding 45. `deck_logic.MIN_CANVAS` (1140 x 850) is the
  minimum canvas of Neon Deck. `defaultPanels` has one rule for each column: the side
  column stacks MACHINE, MEDIA and the panel under it (MEDIA gets shorter, from 300 to
  250 px, for TELEMETRY's 340 px); the low row is at least 220 px high and stays inside
  the canvas; SNAPSHOTS is always under PANELS. The screen follows the window height.
  `deck.html` has no `overflow` rule now, and the canvas margins are 44 px.
- **Tests first:** `deck_logic.test.js` (32): every panel inside the canvas at its
  minimum size, no overlap between the visible panels, in 10 window sizes; the side
  column; SNAPSHOTS; EMULATION; the minimum canvas. 7 failed before the fix.
  `deck.test.js` (20, one needs the user's ROM): "a window smaller than the canvas scrolls
  to every panel ..."; it failed with the old `overflow: hidden`. All passed (Chrome in
  WSL, after `scripts/build-core.sh`).
- **Not changed:** a layout saved by Neon Deck before this fix keeps its old rectangles;
  choose a preset again to get the new ones.

### 25. Deck panel headers as tabs (2026-12-19, branch `neon_deck`)

- **Request (user):** panel headers drawn as a tab in the frame color, from the top-left
  corner, as wide as the title, with a diagonal right edge, not as a full-width strip. In
  the four projects, to be reviewed by the user.
- **Change:** in Neon Deck (`neon-deck-starter` commit `f6636b5`): a new option
  `DeckAppConfig.panelHeaderStyle` (`"band"`, the default, or `"tab"`), a per-panel
  `headerStyle`, `DeckPanel.resolveHeaderStyle()` and `DeckAppMainLoop.drawPanelTabFrame()`.
  Only the drawing changes: geometry, saved layout and hit testing are the same. The new
  bundle is copied to `web/vendor/neon-deck/neon-deck.js` (before the copy it was the same
  as `neon-deck-starter` commit `5360274`), and `deck_conf.js` sets `"tab"`.
- **Test first:** `deck.test.js`, "panel headers are drawn as a solid tab ...": the page
  style is `tab` and, in the canvas pixels of DECK TOOLS, the tab is in the frame color
  and the area right of the tab, above the body, is not. It failed before the change; with
  `"band"` forced, the pixel check fails too.
- **Results (Chrome in WSL):** `deck.test.js` 21 passed (with the user's ROM), library 22 files,
  `browser.test.js` 50 passed.
- **Not verified:** the other themes than the default one, by eye.

### 26. Deck popups stay in view in a scrolled window (2026-12-20, branch `neon_deck`)

- **Request (user):** in `neon-deck-starter`'s new visual tester, the alert and confirm
  popups moved the page to the top; the user asked for a fix, and for the new bundle in the
  four projects.
- **Change:** the Neon Deck bundle comes from `neon-deck-starter` commit `fb83a44`.
  `DeckPopup` puts its box in the middle of the part of the canvas that the window shows,
  not in the middle of the full canvas. Before, in a window smaller than the canvas and
  scrolled, the box was out of view and only the dark cover showed. The same commit also
  fixes two widgets that this deck does not use: the `DeckDataTable` header width and the
  `SignalDialWidget` title, which was drawn over the ring. The bundle is copied to
  `web/vendor/neon-deck/neon-deck.js` (before the copy it was the same as commit `f6636b5`).
- **Test first:** `deck.test.js`, "in a small scrolled window a popup opens in view, and the
  page does not scroll": a 600 x 400 window scrolled to the bottom right; an alert box
  must be inside the window and the scroll position must not change. It failed with the
  old bundle (the box was at -198, -139). The first version read the scroll position too
  early, before the scroll bars came, and failed by 16 px in two projects; it now waits
  for the page to settle.
- **Results (Chrome in WSL):** `deck.test.js` 22 passed (with the user's ROM).
- **Not verified:** a real touch device, Firefox and Safari.

### Building on a Windows drive

Inherited from pce_ST (its finding 38). On one development machine (Windows 11, WSL 2, the
repository on `C:`), a file that has just been renamed on `/mnt/c` is invisible for 3-13 ms.
`llvm-objcopy`, which `emcc` runs after every link, renames and opens at once, so every link
on `/mnt/c` fails ("C compiler cannot create executables" in `configure`). A security
product's file-system filter is suspected, not confirmed. Therefore `scripts/build_dirs.sh`
builds in `~/.cache/pce_mac_build/<name>-<checksum>` when on WSL with the project under
`/mnt/*`, and the core is **copied** into `build/out/` only when the build succeeds.
`PCE_MAC_BUILD_DIR` overrides the work directory. Tests: `tests/library/build_script.test.js`.

## What was verified and what was not (phase 1)

Verified in Node (19 core tests, 2 library files):

- Without the ROM: interface version; creation and its errors; 512x342 screen; stepping by
  cycles; 130 240 cycles per frame; audio follows emulated time; the ROM overlay; register
  names; PCE messages refused when unknown; key names; determinism; the configuration text;
  the build script.
- With the ROM: the "?" floppy screen; the startup beep then silence; the fixed clock; same
  state stepping by frames or by cycles.
- With the ROM and the System floppy: the Finder; the keyboard (Command-A, Command-O open
  two windows); the mouse (a menu opens while the button is held and closes on release).
- Checked that the tests can fail: with the fixed time and the audio padding broken on
  purpose, the three matching tests failed; without the ROM, the 7 tests that need it print
  `NOT RUN`.

Phase 2, run-time floppies (10 core tests, 29 in all): insert into an empty drive and
its errors; host eject (with and without changes); flush (unchanged file stays the same;
the Finder's new folder reaches the file); the Mac's own eject; boot from a floppy inserted
at the "?"; raw images with and without a volume signature. Checked that the tests can
fail: with the flush's write-back removed and `disk_inserted` always 1, 7 of them failed.

Phase 2, step 1 (the page), in Node: `PCE_MACApp` with the real core (12 tests: creation
without and with a ROM, the version check, stepping, floppies in and out, refused images,
power cycle and RAM change, the RAM the Mac finds, the Mac's own eject); the server, the
keymap and the ROM library (library tests). In headless Chrome (17 tests): the ROM notice,
English text, the layout, a wrong ROM refused, a ROM kept and used after a reload and
removed, pause, turbo, the CRT filter and its preference, the RAM list (restart, remembered,
the Mac finds it), a refused floppy, real time at ~60 fps with audio at 22 255 Hz to the
"?", a floppy from the picker to the Finder, real keyboard events, Pointer Lock moving the
Mac's cursor, the Mac's own eject. Checked that the tests can fail: with the eject
following and the RAM change removed, 3 browser tests failed; with the `html` height rule
removed, the layout test failed.

**Not verified:** two floppies at once (external drive with the Mac using it), 400K (MFS)
floppies, raw images with a volume (only a synthetic one with `BD`), booting from a SCSI hard disk
in an automated test (the test disk has no System; the user did it by hand on 2026-12-05,
see finding 17), two initialized disks at once, hard disks larger than 20 MB,
initializing a disk in an automated test (done by hand, finding 16), the Mac SE/Classic models, RAM sizes 2 MB and 2.5 MB booted to the Finder, snapshots. In the
browser: Firefox and Safari (the 22 255 Hz `AudioContext` in particular), a real GPU for
the CRT filter (headless Chrome renders WebGL in software), real touch devices (the touch
code is ported but has no test yet; the on-screen keyboard with several fingers at once, and
its narrow layout without the keypad), fullscreen, audio heard on a real device.

## PCE inside the repository

- `third_party/pce/` is a plain copy of pce_ST's vendored PCE (PCE.js fork, commit
  `b2e4b44cae00`). `.gitattributes` keeps it byte for byte (`-text`). Check: its git tree
  hash is the same as pce_ST's `HEAD:third_party/pce` (`abc92df8`), file modes included.
- **Trap:** PCE's own `.gitignore` ignores `*.rom` and its `dist/`, so a plain `git add`
  leaves out 9 of its files (for example `src/arch/macplus/pcex/pcex.rom`). Add PCE with
  `git add -f third_party/pce`. The project's `.gitignore` anchors `/build/` and `/dist/`
  to the root for the same reason. On Windows, file modes are not seen: restore the
  executable bits with `git update-index --chmod=+x` (as listed in the PCE.js fork).
- To update PCE later, either copy a newer tree, or switch to `git subtree`:
  `git rm -r third_party/pce`, commit, then `git subtree add --prefix=third_party/pce
  https://github.com/Leorivasc/pce <full commit> --squash`. Rebuild and run every suite.

### Patches to PCE

Rules: a patch is a generic fix, goes in its own commit (only `third_party/pce/` and its
test), comes with a test, and is listed here. Prefer the glue when a change can live there.

| Date | Files | What and why | Test |
|---|---|---|---|
| (none yet) | | | |

**MCP server: answers lost at the end of the input (2026-12-14).** When a client wrote its
calls and closed the input, the server stopped before the calls that waited (`system.boot`,
snapshots) had an answer. It now waits for its queue first. Test: the last part of
`tests/automation/mcp.test.js`.

## Next step

Phase 2 is complete (finding 19). Other Mac models are not pursued (`REQUIREMENTS.md`,
decision 7). Open items: remote sync from `github.io` (CORS on the Nextcloud); PRAM is lost at
every power cycle (it lives in the module's file system), a real Mac keeps it with a
battery; drive activity LEDs need IWM activity from the core.

## License

PCE (Hampa Hug, GPL v2) and PCE.js (James Friend, GPL v2). See `COPYING` and `NOTICE.md`.
