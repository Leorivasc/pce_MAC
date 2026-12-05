# Core: `pce_mac_*` reference

The core is `build/out/pce_mac_core.js` + `pce_mac_core.wasm`, an Emscripten module
(`MODULARIZE`, factory `PCE_MACCoreFactory`). Each instance is one machine with its own
memory. The functions are in `core/mac_glue.c`; every `pce_mac_*` name in that file is
exported automatically by `scripts/build-core.sh`. JS calls them as `Module._pce_mac_*`.

Interface version: **3** (`pce_mac_version`). Increase it when a function is added or
changes, and update the version test. 1 = phase 1; 2 = floppy functions
(`pce_mac_disk_*`); 3 = SCSI hard disks (`pce_mac_hd_*`).

## General rules

- Create the machine once with `pce_mac_init`; every other function needs it.
- Files (ROM, disks) live in Emscripten's file system (`Module.FS`). Write them
  **before** `pce_mac_init`; the configuration names their paths.
- Strings are UTF-8 pointers (`stringToUTF8` into `_malloc` memory).
- Nothing runs by itself: the caller steps the machine. Emulated time is exact.
- The machine is a **Mac Plus**: 68000 at 7 833 600 Hz, 512 x 342 monochrome at
  60.15 Hz, 22 255 Hz mono sound, IWM floppy controller, SCSI.

## Creation and reset

| Function | Description |
|---|---|
| `int pce_mac_version()` | Interface version (3). |
| `int pce_mac_init(const char *cfg)` | Creates the machine from a configuration text (`core/mac_config.js`). 0 = OK, 1 = a machine exists already, 2 = the text cannot be parsed, 3 = the machine cannot be created. The machine starts after a reset. |
| `void pce_mac_reset()` | Reset (as the reset switch). |
| `void pce_mac_set_time(double secs)` | Fixes the host clock that the Mac's RTC reads: Unix seconds at clock count 0, then it advances only with emulated time. A negative value uses the real time. Call it **before** `pce_mac_init` so that the RTC starts from it. Linked with `--wrap=time`. |

## Stepping

| Function | Description |
|---|---|
| `int pce_mac_step_cycles(double n)` | Runs at least `n` clock cycles (it stops at the end of the instruction that reaches `n`). 0 = OK, 1 = the machine stopped. |
| `int pce_mac_step_frame()` | Runs until the next vertical blank. 0 = a frame completed, 1 = stopped, -1 = no frame in 300 000 cycles (should not happen). |
| `double pce_mac_clock_count()` | Cycles since creation. |
| `unsigned pce_mac_frame_count()` | Vertical blanks since creation (the glue counts them; PCE's Mac video has no counter). |

A frame is 130 240 cycles (704 x 370 dots at 15.6672 MHz).

## Video

| Function | Description |
|---|---|
| `const unsigned char *pce_mac_video_buf()` | RGB buffer, 3 bytes per pixel, row by row. Black is 0, white 255. |
| `unsigned pce_mac_video_width()` / `_height()` | 512 and 342. |

## Audio

The queue holds signed 16-bit mono samples at 22 255 Hz. It always follows emulated
time: after every step, `audio_total == floor(clock * 22255 / 7833600)` (padded with
zeros while the Mac is silent).

| Function | Description |
|---|---|
| `const int16_t *pce_mac_audio_buf()` / `unsigned pce_mac_audio_count()` | Samples since the last clear. |
| `void pce_mac_audio_clear()` | Empties the queue (after the caller reads it). |
| `double pce_mac_audio_total()` | Samples produced since creation. |
| `unsigned pce_mac_audio_rate()` | 22255. |
| `unsigned pce_mac_audio_dropped()` | Samples lost because the queue (65 536) was full. |

Note: when the speaker turns on, PCE first writes 4096 samples of silence (a latency
buffer for real sound devices). The glue drops samples that would be more than 1024
ahead of emulated time, so this adds no latency.

## Input

| Function | Description |
|---|---|
| `void pce_mac_key(unsigned event, unsigned key)` | 1 = press, 2 = release. `key` is a PCE key code. |
| `unsigned pce_mac_key_from_name(const char *name)` | PCE key code from its name (`"a"`, `"Return"`, `"AltLeft"`...); 0 if unknown. On the Mac Plus keyboard **Command is `AltLeft`**. Hold a key for a few frames so the ROM sees it. |
| `void pce_mac_mouse(int dx, int dy, unsigned buttons)` | Relative motion and the button (bit 0). The System applies its own mouse acceleration, so large single steps move further than asked; move in small steps, one per frame. |

## Floppies

`drive` is 0 (internal) or 1 (external). Image files are in `Module.FS`.

| Function | Description |
|---|---|
| `int pce_mac_disk_insert(unsigned drive, const char *path)` | Puts the image into an empty drive; the Mac sees it at once. 0 = inserted, 1 = unknown drive, 2 = the drive has a floppy, 3 = the file cannot be opened or the IWM cannot use it. |
| `int pce_mac_disk_eject(unsigned drive)` | The host takes the floppy out (also one that the Mac already ejected). The Mac's changes are written to the file first. 0 = done, 1 = no floppy or unknown drive. |
| `int pce_mac_disk_flush(unsigned drive)` | Writes the Mac's changes to the file now, without an eject. 0 = saved or nothing changed, 1 = no floppy or the save failed, 2 = the IWM is writing to this drive (step a little and try again). An unchanged floppy keeps its file byte for byte. |
| `int pce_mac_disk_modified(unsigned drive)` | 1 if there are changes that are not in the file yet. It stays 1 after the Mac ejects the floppy, until a flush or a host eject. |
| `int pce_mac_disk_inserted(unsigned drive)` | 1 if the drive has a floppy. It goes to 0 when the Mac ejects it (Finder "Eject", for example). |

How the page uses them:

- **The Mac ejects a floppy** (`disk_inserted` goes from 1 to 0): the floppy stays in
  PCE's disk list, so the page can still `disk_flush` it and read the file. Then it calls
  `disk_eject` to take it away.
- **Save while the Mac runs:** `disk_flush`, then read the file. Retry on 2.
- **Change floppies:** `disk_eject` (it saves), read the old file, write the new one,
  `disk_insert`. The Mac Plus has no eject button: taking out a floppy that the Mac is
  using is like pulling it out by force; the Mac asks for it back.

Formats (PCE knows the format from the file's contents and its name):

- **DiskCopy 4.2** (`.image`): tested, also blank (all zeros) images.
- **Raw 400K/800K** (`.img`, `.dsk`, ...): loaded only when the image has an HFS (`BD`) or
  MFS (`0xD2D7`) signature at offset 1024. Without one (for example a blank raw image)
  PCE opens it as a plain block device, and the IWM cannot load that: insert returns 3.
  Give such images a DiskCopy header (`NOTES.md`, finding 7).

## SCSI hard disks

`unit` is 0 (SCSI ID 6) or 1 (SCSI ID 5); they are PCE's disks 128 and 129. An image is a
raw file of 512-byte blocks in `Module.FS`. PCE writes every block the Mac writes to the
file at once, so the file is always the current disk: read it, nothing needs a flush.

The configuration must have the SCSI controller: `scsi: true` in `core/mac_config.js`
(the page and the automation always give it). **Without a `scsi` section PCE builds no
SCSI controller**, and an attached disk is never seen (`NOTES.md`, finding 17).

| Function | Description |
|---|---|
| `int pce_mac_hd_attach(unsigned unit, const char *path)` | Opens the image and puts it in the unit (a disk already there is replaced). 0 = done, 1 = unknown unit or no machine, 2 = the file cannot be opened, 3 = PCE refused the disk. It resets the unit's write counter. |
| `int pce_mac_hd_detach(unsigned unit)` | Closes the unit's image (the file stays). 0 = done or already empty, 1 = unknown unit. A unit without a disk does not answer the Mac. |
| `int pce_mac_hd_attached(unsigned unit)` | 1 if the unit has a disk. |
| `unsigned long pce_mac_hd_writes(unsigned unit)` | The Mac's write commands since the attach. Linked with `--wrap=dsk_write_lba`. |
| `unsigned pce_mac_hd_activity()` | The units read or written since the last call, then clears: bit `unit * 2` = read, `unit * 2 + 1` = write. Linked with `--wrap=dsk_read_lba` and `--wrap=dsk_write_lba`. Floppies are not counted. |

The Mac only looks for SCSI disks when it starts (the ROM loads each disk's driver). So
attach or detach, then reset. A blank image (all zeros) is seen by a disk setup program
but not mounted: it has no partition map and no driver (`NOTES.md`, finding 16).

## Messages

`int pce_mac_msg(const char *msg, const char *val)` sends a PCE message (PCE's
`src/arch/macplus/msg.c`), for example `emu.reset`. 0 = accepted. For floppies use the
`pce_mac_disk_*` functions, not PCE's `disk.*` messages: those do not know about the
glue's save tracking.

## State and debugging

| Function | Description |
|---|---|
| `unsigned pce_mac_peek8(unsigned addr)` / `void pce_mac_poke8(addr, val)` | Byte access through the Mac's memory map. |
| `double pce_mac_reg(const char *name)` | CPU register by **lowercase** name (`pc`, `sr`, `sp`, `d0`-`d7`, `a0`-`a7`, `usp`, `ssp`); 0 if unknown. |
| `const char *pce_mac_state_hash()` | FNV-1a (16 hex digits) of RAM, CPU registers, frame count, clock and the video buffer. |

Memory map trap: after a reset the **ROM overlays address 0** and RAM is seen at
`0x600000`, until the ROM turns the overlay off (early in the boot). A poke to low RAM
before that lands on ROM and is lost.

Useful low-memory globals once the System runs: `Time` (`0x20C`, seconds since
1904-01-01), `MTemp`/`RawMouse`/`Mouse` (`0x828`/`0x82C`/`0x830`, y then x).

## Configuration

`core/mac_config.js` (`PCE_MACConfig.build(options)`) writes the text. Options:
`romFile` (required), `ramKB` (1024, 2048, 2560, 4096; default 4096), `floppies`
(up to 2 paths; internal and external drive), `hardDisk` (SCSI ID 6), `pramFile`
(default `/mac/pram.dat`).

- Floppies use the **IWM** (the real controller). PCE's "Sony" shortcut (a driver that
  replaces the ROM's) is not configured: with it the floppy was not seen, and the IWM
  path is the faithful one.
- PCE's extension ROM (`macplus-pcex.rom`) is **not** used: a boot from the System
  floppy gives the same state hash with and without it.
- Disk image types are detected from the file name (`type = "auto"`): `.image`
  (DiskCopy 4.2, tested), `.img` / `.raw` (raw sectors), `.psi`, `.pri` and others in
  PCE's `src/drivers/psi/psi-img.c` (not tested). The page should mount an image under
  a name with the right extension, as pce_ST does (`/disks/fd1.image`).

## What is not linked from PCE

`src/arch/macplus/main.c` (replaced by the glue) and the SDL code. The link wraps two
PCE functions: `time` (fixed clock) and `iwm_drv_save` (the glue sees every write-back of
a floppy, so it commits files only when they changed). `cmd_68k.c` (the
monitor commands) is linked but compiled **without** `EMSCRIPTEN`, because its browser
main loop needs SDL; the loop is not used.
