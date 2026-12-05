# pce_MAC automation

A deterministic, headless way to drive the emulator from scripts, tests and AI tools
(through MCP). It runs the page's own machine wrapper (`web/js/core/mac_app.js`) with the
same WASM core, in Node, with no browser:

```text
automation/headless.js     the grouped API (system, media, input, debug, artifacts)
automation/mcp_server.js   MCP server over stdio, wrapping that API
tests/automation/          tests of both (Node, ~10 s)
```

Requirements: the core built (`scripts/build-core.sh`), Node 18+, and **your own Mac Plus
ROM**: Apple's ROM is not part of pce_MAC. By default the automation uses
`roms/user/macplus.rom` (see `roms/user/README.md`); `system.boot` also takes one.

## Determinism

The machine **only advances when an action asks for time** (`system.run`, a key `tap`,
`typeText`, `click`, `moveMouse`, `runUntil...`). The clock is fixed at 2026-01-01 12:00 UTC,
so two runs of the same script end in the same state (same `hash`). Pass `time` to `boot`
to change the clock (`"real"` for the real one).

Durations are `{ frames }`, `{ seconds }`, `{ ms }`, `{ cycles }` (7 833 600 per second),
or a string: `"2s"`, `"500ms"`, `"3frames"`, `"1000cycles"`. A frame is 130 240 cycles
(60.15 Hz). A run stops at the end of the instruction that reaches the time asked.

Times with the Mac Plus ROM: the "?" floppy at about frame 420; with "Plus System Tools"
in the internal drive, the Finder is drawn at about frame 750 and takes input after about
frame 1300 (it empties the event queue when it starts).

## From Node

```js
const { createHeadlessAutomation } = require("./automation/headless");
const auto = await createHeadlessAutomation({ cwd: process.cwd() });
const api = auto.api;
api.media.mountFloppy({ drive: "internal", path: "System Tools.image" });
await api.system.boot();                                     // roms/user/macplus.rom, 4 MB
api.system.run({ frames: 1300 });                            // the Finder
api.input.key({ key: "KeyN", modifiers: ["Command"] });      // File > New Folder (open a window first)
api.artifacts.captureScreenshot({ out: "finder.png" });
```

`confinePaths: true` restricts every path an action reads or writes to `cwd` (symbolic
links included); the MCP server turns it on by default.

## The Mac ejects its floppies itself

On a Mac the system ejects floppies (Finder: drag the icon to the Trash, File > Eject,
Command-E). Taking a floppy out from outside while the Mac uses it breaks the system. So
`media.ejectFloppy`, and `media.mountFloppy` on a drive that has a floppy, are refused with
`drive_in_use` while the machine runs, unless `force: true` (the Mac may then crash). When
the Mac ejects a floppy, it is listed in `getState().ejected`, and
`readFloppy { drive, ejected: true }` (also `listFiles`/`readFile` with `ejected: true`)
returns its last bytes, with the Mac's changes.

## Actions

| Group | Action | Arguments → result |
|---|---|---|
| system | `boot` | `{ ramKB (1024, 2048, 2560, 4096), rom: {path\|base64\|bytes}, time }` → state. Starts a new machine; the floppies and hard disks stay (hard-disk changes that wait are applied). |
| | `reset` | The reset switch (RAM is kept). Hard-disk changes that wait are applied. |
| | `run` | a duration → `{ advancedCycles, state }` |
| | `getState` | `{ booted, config, rom, clock, seconds, frame, video, hash, registers, floppies {internal, external}, hardDisks {6, 5}, ejected, keysDown }`. A hard disk is `{ name, size, modified, pending }`; `pending` is `{ action: "mount", name }` or `{ action: "unmount" }` while a change waits for a restart. |
| | `getCapabilities` | machine, formats, file systems, RAM sizes, drives, hard disks (SCSI IDs, maximum size), the action list |
| | `getLog` | the core's recent messages |
| media | `mountFloppy` | `{ drive: "internal"\|"external", path\|base64\|bytes, name, force }`. DiskCopy 4.2 (`.image`, `.dc42`) and raw 400K/800K images (`.img`, `.dsk`); a raw image without an HFS or MFS volume gets a DiskCopy header (`converted: true`). Before boot the floppy waits for the boot. |
| | `createBlankFloppy` | `{ drive, name, sizeKB: 800\|400 }`: an unformatted floppy (the Mac offers to initialize it); inserted if `drive` is given, else returned. |
| | `ejectFloppy` | `{ drive, force }` (see above). |
| | `flushFloppy` | `{ drive }`: the Mac's changes into the image now. |
| | `readFloppy` | `{ drive, out, ejected }` → image bytes (or written to `out`) with `sha256`. |
| | `listFiles` | `{ drive, folder: "A:B", ejected }` (or `{ hardDisk: 6\|5, volume, folder }` for a hard disk's HFS partition; `volume` is its index, default 0) → `{ kind: "HFS"\|"MFS", label, entries }`; an entry has `name`, `isDir`, and `items` (folder) or `size`, `resourceSize`, `type`, `creator` (file). |
| | `readFile` | `{ drive, path: "Folder:File", fork: "data"\|"resource", asText, ejected }` (or `hardDisk`, `volume` as in `listFiles`); `asText` decodes Mac Roman and turns CR into `\n`. Paths may use `:` or `/`. |
| | `mountHardDisk` | `{ id: 6\|5 (default 6), path\|base64\|bytes, name }` → `{ id, pending, hardDisk }`. A raw image of 512-byte blocks, up to 128 MB. Before the machine has run it is there at once; otherwise it waits for `reset` or `boot` (`pending: true`): the Mac only looks for hard disks when it starts. |
| | `createHardDisk` | `{ sizeMB (1-128, default 20), name, id }`: a blank disk (all zeros), mounted if `id` is given, else returned. The Mac cannot use it until a disk setup program initializes it (Apple's HD SC Setup 1.2.1 refuses PCE's disk, a patched HD SC Setup 7.3.5 works; `implementation/NOTES.md`, finding 16). |
| | `ejectHardDisk` | `{ id }` → `{ id, ejected, pending }`; waits for a restart like `mountHardDisk`. |
| | `readHardDisk` | `{ id, out }` → image bytes (or written to `out`), `sha256`, and what it holds: `state` (`blank`, `partitioned`, `volume`, `unknown`), `driver`, `volumes` (`name`, `kind`, `start`, `count` in blocks). |
| input | `key` | `{ key, action: "tap"\|"press"\|"release", modifiers: ["Command", "Shift", "Option"], hold, after }`. A key is a `KeyboardEvent.code` (`"KeyA"`, `"Enter"`), a PCE name (`"AltLeft"`), or `Command`, `Option`, `Shift`. |
| | `typeText` | `{ text, hold, gap }` (US layout; Shift is handled; a character that cannot be typed is refused before anything is typed) |
| | `mouse` | `{ dx, dy, button, after }` relative; the Mac has one button. |
| | `moveMouse` | `{ dx, dy, button }` total, in steps of 4 pixels, one per frame. The System accelerates the mouse, so the result is near, not exact. |
| | `click` | `{ double, hold, gap }` |
| | `releaseAll` | releases keys and the button |
| debug | `peek`, `poke` | `{ address, value }` |
| | `readMemory`, `writeMemory` | `{ address, length }` / `{ address, base64\|bytes }` |
| | `getRegisters`, `getStateHash` | |
| | `runUntilMemory` | `{ address, value, mask, maxFrames }` → `{ matched, frames }` |
| | `runUntilStable` | `{ stableFrames, maxFrames, minDarkPercent }`: waits for a still screen (the gray desktop is 50 % dark). The screen is black and still for a moment after power-on, and the "?" blinks: for the start-up, `run` a number of frames instead. |
| artifacts | `captureScreenshot` | `{ out }` → PNG, `width`, `height`, `sha256`, `darkPixelPercent` |
| | `captureAudio` | a duration (default 1 s), `{ out }` → WAV (22 255 Hz, mono), `samples`, `peak` |
| | `saveSnapshot`, `loadSnapshot` | `.pcemacsnap` bytes, the page's format. A snapshot needs the ROM it was taken with (`rom_mismatch`). Refused while a hard disk is mounted or waits to be (`hard_disk_mounted`). |

Errors are exceptions with a `code` (`not_booted`, `no_rom`, `bad_rom`, `bad_arguments`,
`bad_image`, `no_floppy`, `no_hard_disk`, `drive_in_use`, `no_filesystem`,
`hard_disk_mounted`, `not_found`, `path_denied`,
`rom_mismatch`, `bad_snapshot`, `core_missing`, `core_mismatch`, ...).

## MCP

```text
node automation/mcp_server.js [--cwd DIR] [--rom FILE] [--allow-any-path] [--no-boot]
```

The server speaks MCP over stdio (one JSON message per line; protocol versions
2025-11-25 to 2024-11-05) and boots the machine at start-up with `--rom` (default
`roms/user/macplus.rom`). Without a ROM it starts unbooted: call `system.boot` with
`rom { path }`. `--rom` may be outside `--cwd`. Tools:

- `get_capabilities`: versions, formats, and the list of actions per group.
- `get_system_state`: the machine summary.
- `call_automation`: `{ domain, action, args }` for any action above.

Binary results come back as `{ byteLength, base64 }`; `captureScreenshot` also returns
an image block. Tool errors set `isError` and carry `structuredContent.error.code`;
unknown domains/actions are protocol errors (-32602) that list the valid names. Calls
are queued: the machine is never driven by two at once. Paths are confined to `--cwd`
unless `--allow-any-path`.

Registering it in a client (for example Claude Code, `.mcp.json` at the project root):

```json
{ "mcpServers": { "pce-mac": { "command": "node", "args": ["automation/mcp_server.js", "--cwd", "."] } } }
```

## Not covered (yet)

Driving the page that is open in a browser (the MCP server runs its own headless
machine), breakpoints and single-stepping (PCE has a debugger the glue does not export),
writing files into the HFS volume of a floppy or a hard disk, an absolute mouse position.
