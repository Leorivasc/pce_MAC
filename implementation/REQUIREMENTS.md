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
7. **Other Mac models: the ROM chooses the machine** (decided 2026-12-05, for a step after
   phase 2, step 4). PCE emulates `mac-128k`, `mac-512k`, `mac-plus`, `mac-se` and
   `mac-classic`. Each ROM fits one model, so there is no model selector: the page (and
   `system.boot` in the automation) identifies a loaded ROM by its checksum (the first 4
   bytes) and size, and starts the matching model. The ROM list in the top bar is in
   practice the machine selector. The RAM list shows the sizes of that model (for example
   128 KB and 512 KB for the 128K/512K, 1-4 MB for Plus, SE and Classic); a RAM size the
   new model does not have becomes the nearest one. A ROM with an unknown checksum gets
   the model its size suggests and is shown as unknown. Snapshots already need their ROM,
   so they keep their model too. Checksums to confirm with the real ROMs (from memory):

   | Size | Checksum | Model |
   |---|---|---|
   | 64 KB | `28BA61CE`, `28BA4E50` | Mac 128K, Mac 512K |
   | 128 KB | `4D1EEEE1`, `4D1EEAE1`, `4D1F8172` | Mac Plus / 512Ke (checked: `4D1F8172`) |
   | 256 KB | `B2E362A8`, `B306E171` | Mac SE, Mac SE FDHD |
   | 512 KB | `A49F9914` | Mac Classic |

   Cost: the 128K/512K are the Plus's hardware in PCE (64 KB ROMs, small RAM sizes; the
   user has the 128K bundle's MFS floppies to test with). The SE and the Classic use ADB
   for the keyboard and mouse and need their own tests with their ROM and System.

   **Not pursued (user, 2026-12-06).** The Plus stays the project's only machine. Reasons:
   - The Plus already runs the software of the 128K and 512K (their MFS floppies boot on
     it) and System 3 to 7.5.5.
   - The SE and the Classic have the same CPU, the same 4 MB maximum and the same 512 x 342
     monochrome screen. PCE has no 1.44 MB floppies (no SWIM MFM). What they would add is
     the ADB keyboard (Esc, Control) and, on the Classic, System 6 in ROM.
   - What they would cost: in PCE the model is one configuration line and the glue needs
     no change (keys and mouse go through PCE's terminal to the Plus keyboard or to ADB).
     But the ROM library (256 and 512 KB ROMs), a keymap per model, a second on-screen
     keyboard (ADB) and tests with each model's ROM and System would be needed.
   - Color Macs (Mac II, Color Classic) are not in PCE at all. Color would need another
     core (for example Basilisk II): a separate project, as pce_MAC is from pce_ST.

## Open questions

- **SCSI hard disks (phase 2, step 4):** test material found (2026-12-05), see
  `NOTES.md` finding 16. Apple HD SC Setup 1.2.1 does not accept PCE's disk; the
  patched HD SC Setup 7.3.5 initializes it. The user keeps a formatted 20 MB image in
  `roms/user/` (it holds Apple's driver, so it is never committed).
