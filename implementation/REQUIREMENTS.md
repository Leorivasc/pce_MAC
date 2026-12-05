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

## Open questions

1. Absolute mouse (follow the host cursor, as PCE.js did) or only relative with
   Pointer Lock (as pce_ST)? Or both?
2. Keep the CRT filter (with color bleeding) for a black-and-white Mac, or a
   simpler mono CRT look?
3. RAM default: 4 MB (now) or 1 MB (as shipped)?
4. Product name and the repository's remote (GitHub Pages like pce_ST?).
5. Which ROMs to accept: only the Mac Plus (128 KB), or also the 512Ke (same ROM)?
6. A free system disk cannot be bundled. Should the page link to where users can get
   Apple's system software, or say nothing?
