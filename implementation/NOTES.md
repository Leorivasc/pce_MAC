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
- **Phase 2 (the web shell, ported from pce_ST):** **next**. Plan and order in `PORTING.md`.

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

Pointer Lock mouse (relative only); monochrome CRT look (no color bleeding); RAM in a
drop-down list in the top bar (1, 2, 2.5, 4 MB; default 4 MB; a change restarts the
machine); name `pce_MAC`, remote later; Mac Plus and 512Ke ROMs accepted; the page does
not say where to get system software. Details in `REQUIREMENTS.md` ("Decisions").

## How to build and test the core

Requirements: `emsdk` 7.0.0 in `~/emsdk` (or `EMSDK_DIR`), Node, Python 3, make. On Windows:
WSL (see `README.md`).

```bash
scripts/build-core.sh                         # ~25 s under WSL -> build/out/
node tests/core/core.test.js                  # 19 tests, ~6 s (7 need roms/user/)
for t in mac_config build_script; do node tests/library/$t.test.js || break; done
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

**Not verified:** writing to a floppy (and saving it), run-time floppy insert/eject, SCSI
hard disks, 400K (MFS) floppies, raw `.img`/`.dsk` images, the Mac SE/Classic models,
RAM sizes other than 4 MB, snapshots, anything in a browser.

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

## Next step

Phase 2, step 1 of `PORTING.md`: the page runs the Mac (worker, `PCE_MACApp`, renderer,
audio at 22 255 Hz, keyboard and mouse, the ROM library with a first-visit flow, one
floppy from a file picker), with browser tests ported from `reference/pce_ST/tests/browser/`.
Before it, add to the core what the page needs: run-time floppy insert/eject and reading a
floppy back after the Mac wrote to it (with tests).

## License

PCE (Hampa Hug, GPL v2) and PCE.js (James Friend, GPL v2). See `COPYING` and `NOTICE.md`.
