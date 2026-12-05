# Core: `pce_mac_*` reference

The core is `build/out/pce_mac_core.js` + `pce_mac_core.wasm`, an Emscripten module
(`MODULARIZE`, factory `PCE_MACCoreFactory`). Each instance is one machine with its own
memory. The functions are in `core/mac_glue.c`; every `pce_mac_*` name in that file is
exported automatically by `scripts/build-core.sh`. JS calls them as `Module._pce_mac_*`.

Interface version: **1** (`pce_mac_version`). Increase it when a function is added or
changes, and update the version test.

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
| `int pce_mac_version()` | Interface version (1). |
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

## Messages

`int pce_mac_msg(const char *msg, const char *val)` sends a PCE message (PCE's
`src/arch/macplus/msg.c`), for example `emu.reset`, `disk.eject`, `disk.insert`,
`emu.mac.insert`. 0 = accepted. Disk changes at run time are **not tested yet**.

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

`src/arch/macplus/main.c` (replaced by the glue) and the SDL code. `cmd_68k.c` (the
monitor commands) is linked but compiled **without** `EMSCRIPTEN`, because its browser
main loop needs SDL; the loop is not used.
