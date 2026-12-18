# CLAUDE.md

PCE_MAC is a Macintosh Plus emulator for the browser: PCE's Mac Plus core compiled to
WebAssembly, with the web shell of pce_ST (itself from jsA8E): disk library, snapshots,
WebDAV sync, automation. The shell is ported step by step and changed for the Mac, as was
done for pce_ST. The project started on 2026-12-05 as an independent copy; it is not
synchronized with pce_ST.

Read `implementation/NOTES.md` before planning and update it after every improvement.
`implementation/PORTING.md` is the plan to bring the shell over from `reference/pce_ST/`.
`README.md` has the setup and troubleshooting.

## Project rules

- **Everything that goes into the repository is in English**: documentation, UI
  text, messages, code comments, test names and commit messages. We may talk in
  another language.
  **Language simplicity**: use simple English as in ASD-STE100, so that explanations
  are easy to read.
- **No external dependencies** in the project's code. Use Node's standard library
  and what is already in the repo. There is no `npm install` step.
- **Compatibility fixes are generic.** Never patch for one application or game.
- **Never push or merge** unless I ask.
- Prefix for names, globals and storage keys is `PCE_MAC` / `pce_mac_`. No reference
  to jsA8E/A8E or to pce_ST/`PCE_ST` may be introduced in the code (globals, storage
  keys, UI text, comments, paths). Attribution goes in `NOTICE.md` only.
  This rule is for the files that ship and run. Developer documents (`CLAUDE.md`,
  `implementation/*.md`) may name the sibling projects.
- **Shell fixes go to all three projects.** The web shell (library, sync, proxy, worker,
  renderer, automation) also lives in the sibling projects `../pce_ST` and `../A8E`
  (`jsA8E/`). When I give you a bug in the shell, find the same code in the other two
  and say if it is affected. If it is, apply the fix there too, changed for that
  project's names and with its own regression test, `NOTES.md` entry and test run.
  Follow the rules of each project's own `CLAUDE.md`. Use the working
  project `../pce_ST`, not the read-only `reference/pce_ST/`.
- **Apple's ROMs and system software are copyrighted.** Never commit them, never put
  them in test fixtures, never download them. The user keeps them in `roms/user/`
  (ignored by git).
- `reference/pce_ST/` is a **read-only** copy of pce_ST's source, the origin of the
  port. Do not edit it, build it, serve it or test it. Copy from it into the project,
  rename and adapt, and record what was copied (`implementation/PORTING.md`).

## Project commands

Prerequisite: the core must be built (`scripts/build-core.sh`, ~30 s; needs emsdk;
PCE's source is in `third_party/pce/`; see `README.md`). Run everything from the repo
root. On Windows, build and test inside WSL (`README.md`, "On Windows"); with the repo on
a Windows drive the build works in `~/.cache/pce_mac_build/` and copies the core into
`build/out/` (`NOTES.md`, "Building on a Windows drive").

| Suite | Command | Time |
|---|---|---|
| Core in Node (36 tests) | `node tests/core/core.test.js` | ~15 s |
| Machine wrapper in Node (26 tests) | `node tests/core/mac_app.test.js` | ~5 s |
| Library (22 files) | `for t in mac_config build_script make_dist serve keymap keyboard_layout rom_library mac_image mac_hd_image hd_library hd_remote library_archive library_package disk_library snapshot_codec remote_workspace remote_library remote_library_metadata remote_library_tombstones remote_library_blob_types remote_library_safety deck_logic; do node tests/library/$t.test.js \|\| exit 1; done` | seconds |
| Automation API (21 tests) | `node tests/automation/headless.test.js` | ~5 s |
| MCP server | `node tests/automation/mcp.test.js` | ~3 s |
| Page in real Chrome (50 tests) | `node tests/browser/browser.test.js` | ~2 min |
| Neon Deck page in real Chrome (19 tests) | `node tests/browser/deck.test.js` | ~20 s |

- **One test:** `--only=<part of its name>`, for example
  `node tests/core/core.test.js --only="Finder"`.
- **Everything:** run the suites above in order; stop at the first failure.
- Core tests marked "needs the ROM" / "needs the System disk" print `NOT RUN` when
  `roms/user/` is empty (see `roms/user/README.md`). `NOT RUN` is not a pass: say so in
  your summary.
- Browser tests need Chrome or Chromium (`CHROME=/path/to/browser` if it is not on the
  `PATH`).
- New suites are added to this table as the port brings them in.

If these commands don't work or tests are missing, tell me instead of guessing.

## Core rule: leave it better than you found it

- **New code** must come with tests in the same change.
- **Code you modify** gets tests for the behavior you touched, even if it had none before.
- **Code you don't touch:** leave it alone. Do not add tests or refactor
  unrelated code unless I ask.
- **Code ported from `reference/pce_ST/`** is new code here: it comes with its tests
  (port the matching tests from `reference/pce_ST/tests/` and adapt them).
- Some things cannot be tested here (real touch devices, Firefox, Safari, the CRT
  filter on a real GPU). When your change depends on one of them, say what was not
  verified in your summary and in `NOTES.md` ("Not verified").

## Bugs: regression test first

1. Write a test that reproduces the bug and confirm it **fails**.
2. Fix the code.
3. Confirm the test passes and the rest of the suite still passes.

## Before refactoring untested code

1. First write tests that capture the **current** behavior (even if it looks odd).
2. Confirm they pass **before** changing anything.
3. Refactor and confirm they still pass.
4. If you find behavior that looks like a bug, report it. Don't silently "fix" it during a refactor.

## What a good test looks like here

- Test behaviors: happy path, edge cases (0, empty, exact limits), invalid input.
- Arrange / Act / Assert, one behavior per test, descriptive names (in English).
- Assert concrete expected values with `assert.equal(total, 180)` or
  `assert.deepEqual(...)` (`node:assert/strict`), not just truthiness.
- Use Node's built-in `assert` and the existing harnesses (`tests/core/harness.js`).
  Do not add a test framework.
- Mock only external dependencies (network, WebDAV, time). Never mock the emulator
  core to test the core. `pce_mac_set_time` gives a fixed clock.
- Make sure the test **can fail**: break the code on purpose, or check the opposite case.
- Machine tests are deterministic: advance emulated time (frames, cycles), never
  `setTimeout`/real time. State is compared with `pce_mac_state_hash()`.
- Screens are checked with pixel ratios in regions (`darkRatio`), not with exact
  hashes of the picture, so that a PCE update does not break every test.

## Hard rules

- **Never modify, delete, skip, or weaken an existing test to make it pass.**
  If you think a test is wrong, stop and explain why.
- Always run the tests before saying a task is done, and show the result.
- If existing tests are already failing before your change, tell me which ones.
  Don't fix or hide them unless asked.
- **Flaky tests:** if a test fails and you suspect timing, rerun that one test with
  `--only=`. If it passes, report it as flaky (name, the message and that it passed
  on rerun); do not call it fixed and do not change it.
