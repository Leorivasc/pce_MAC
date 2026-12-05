# PCE_MAC: goal, scope, risks and open questions

## Goal

A Macintosh Plus emulator that runs in the browser with the same shell as pce_ST:
a disk library with revisions, snapshots, WebDAV sync, a headless automation API with
an MCP server, and a page that works on desktop and phone. The emulation core is PCE's
Mac Plus, compiled to WebAssembly. The project improves the shell for the Mac step by
step, as pce_ST did for the Atari ST.

## Scope

- **Machine:** Mac Plus (68000, 128 KB ROM, up to 4 MB RAM, 800K floppies, SCSI).
  PCE also emulates the Mac SE and Mac Classic (`system.model`): not in scope until the
  Plus is complete; they would need their own ROMs and tests.
- **Media:** floppies (DiskCopy 4.2, raw), SCSI hard disk images.
- **Platforms:** desktop browsers first (Chrome, Firefox); phones through the
  existing mobile layout.
- **Out of scope for now:** networking (AppleTalk, serial), printers, color Macs.

## Constraints

- No external dependencies; Node's standard library only (as pce_ST).
- GPL v2 (PCE). Attribution in `NOTICE.md`.
- **No Apple software in the repository**, nor downloaded by the project. The user
  supplies the ROM and the system disks.

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| No free ROM | The page cannot start by itself; CI cannot boot a Mac; tests depend on files outside the repo. | ROM library with a clear first-visit flow; core and browser tests split into "needs the ROM" (reported `NOT RUN` without it) and the rest (blank ROM). |
| HFS is complex | The file view and "add files to a floppy" (pce_ST's finding 40) cost much more than FAT12. | Read-only first; writing as a separate step, maybe only for MFS/HFS floppies made by the page. |
| Mac floppy ejects are software-driven | The page and the Mac must agree on which disk is in which drive. | Study PCE's `disk.eject`/`disk.insert` and the IWM eject before the library step. |
| SCSI blank disks need a driver | "Create blank disk" may need a partition map and an Apple driver. | Try "HD SC Setup" from the System Tools floppy on a blank image first. |
| Mouse acceleration | Tests and automation that move the mouse by pixels are not exact. | Small steps; or an absolute mode through the low-memory globals. |

## Decisions (user, 2026-12-05)

These were the open questions of phase 1.

1. **Mouse:** relative only, with Pointer Lock, as pce_ST. No absolute mode.
2. **CRT filter:** a monochrome CRT look, no color bleeding. Changed the same day after
   the first version (soft glow and blur) looked poor: the sharp picture is the default,
   and the filter is optional and sharp too (flat pixels with a narrow soft edge, light
   scan lines on large screens, a little curvature, rounded corners).
3. **RAM:** the user selects it in a drop-down list in the top bar (the sizes that
   `core/mac_config.js` accepts: 1, 2, 2.5 and 4 MB). A change restarts the machine.
   The default stays 4 MB.
4. **Name:** `pce_MAC` for now. The repository's remote is set up later by the user.
5. **ROMs:** accept the Mac Plus and the Mac 512Ke ROMs (both 128 KB).
6. **System software:** the page does not say where to get it. The user finds it. This
   can be noted later.

## Open questions

(none now)
