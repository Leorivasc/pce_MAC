# PCE_MAC

A Macintosh Plus emulator for the browser. The core is PCE (Hampa Hug, GPL v2)
compiled to WebAssembly. The web shell (interface, disk and ROM library, snapshots,
WebDAV sync, automation) will come from pce_ST, an Atari ST emulator built the same
way, and will be changed for the Mac step by step.

**Status (2026-12-05):** the core works in Node. With a Mac Plus ROM it shows the
"?" floppy; with a System floppy it boots to the Finder; keyboard, mouse and the
startup beep work; runs are deterministic. There is **no page yet**: the shell is the
next phase (`implementation/PORTING.md`). Details in `implementation/NOTES.md`.

**Project language: English.** Documentation, UI text, messages, code comments and
test names are all in English. (Conversations about the project may happen in any
language.)

## You need your own ROM

The Mac Plus ROM and Apple's system software are copyrighted, so they are not in
this repository and there is no free replacement (the Atari ST has EmuTOS; the Mac
has nothing similar). Put your files in `roms/user/` (ignored by git):

- `roms/user/macplus.rom`: Mac Plus ROM, 128 KB.
- `roms/user/system.image`: a bootable System floppy (DiskCopy 4.2 or raw 800K).

See `roms/user/README.md`.

## Getting started

Tested on Windows 11 with WSL (Ubuntu 26.04), Node 22, Python 3, make, and
Emscripten 7.0.0. On Linux the steps are the same.

**On Windows**, use WSL and work on the repository through `/mnt/c/...`. Git Bash is
not enough (no `make`, and `./configure` needs a full POSIX system). With the
repository on a Windows drive, `scripts/build-core.sh` compiles in WSL's own disk
(`~/.cache/pce_mac_build/...`) and copies the result into `build/out/`
(`implementation/NOTES.md`, "Building on a Windows drive").
`PCE_MAC_BUILD_DIR=<dir>` chooses another work directory.

1. System tools: `node` (18 or newer), `python3`, `make`, `git`.
2. Emscripten:

   ```bash
   git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
   cd ~/emsdk && ./emsdk install 7.0.0 && ./emsdk activate 7.0.0
   ```

   `scripts/build-core.sh` loads `emsdk_env.sh` by itself. Elsewhere: `EMSDK_DIR=...`.
3. PCE's source is in the repository (`third_party/pce/`). Another tree:
   `PCE_SRC=/path/to/pce`.
4. Build the core (~30 s):

   ```bash
   scripts/build-core.sh
   ```

   Output: `build/out/pce_mac_core.js` and `build/out/pce_mac_core.wasm` (~350 KB).
   They are replaced only when the build succeeds.

## Tests

```bash
node tests/core/core.test.js                                  # core in Node: 19 tests, ~6 s
for t in mac_config build_script; do node tests/library/$t.test.js || break; done
```

- Core tests that need your ROM or System disk print `NOT RUN` without them.
- One test: `--only=<part of its name>`.
- `PCE_MAC_ROM=/path` and `PCE_MAC_SYSTEM_DISK=/path` use other files.
- The core tests leave screenshots in `build/out/` (`question_mark.png`, `finder.png`,
  `keyboard.png`, `mouse_menu.png`).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Missing build/out/pce_mac_core.js` | Build the core: `scripts/build-core.sh`. |
| `configure: error: C compiler cannot create executables` with `llvm-objcopy: error: '....wasm': No such file or directory` in the log | The build ran on a Windows drive under WSL with `PCE_MAC_BUILD_DIR=build`. Build without it. |
| `cannot find emcc or .../emsdk_env.sh` | emsdk is not in `~/emsdk`: install it or set `EMSDK_DIR`. |
| `configure` or `make` fail with `$'\r'` errors (Windows) | The checkout converted PCE's files to CRLF. `.gitattributes` prevents it for new checkouts; otherwise `git rm -r --cached -q third_party/pce && git checkout -- third_party/pce`. |
| Many core tests `NOT RUN` | No ROM in `roms/user/` (see above). |

## Repository layout

```text
core/
  mac_glue.c         C glue: replaces PCE's macplus main() and exports pce_mac_*
  mac_config.js      Builds the core's configuration text (Node and browser)
scripts/
  build-core.sh      Builds PCE's Mac Plus objects + mac_glue.c -> build/out/
  build_dirs.sh      Where build-core.sh works (WSL's disk for a Windows drive)
tests/
  core/              Core tests in Node and their harness
  library/           Tests of the JS modules and the build script
roms/user/           Your ROM and System disk (ignored by git)
third_party/pce/     PCE's source (copy of pce_ST's vendored PCE.js fork)
reference/pce_ST/    Read-only copy of pce_ST's source, the origin of the port
implementation/      Notes, core API, porting plan, requirements
build/               Build output (not versioned)
```

## Documentation

- `implementation/NOTES.md`: status, decisions, findings and what is left.
  **Read it before planning** and update it after every improvement.
- `implementation/CORE_API.md`: the core's functions (`pce_mac_*`).
- `implementation/PORTING.md`: how the pce_ST shell is brought over and changed for the Mac.
- `implementation/REQUIREMENTS.md`: goal, scope, risks and open questions.
- `NOTICE.md` and `COPYING`: license and attributions.

## Credits

- **Leonel Rivas**: project supervision.
- **Claude** (Anthropic), through Claude Code: programming.

The emulation core is the work of its authors (PCE by Hampa Hug, PCE.js by James
Friend); see `NOTICE.md`.

## License

GNU GPL version 2 (see `COPYING` and `NOTICE.md`).
