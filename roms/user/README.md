# User-supplied ROM and system software

The Macintosh Plus ROM and Apple's system software are copyrighted. They are **not**
part of this repository: everything in this folder except this file is ignored by git.

The tests look here by default:

| File | What | Override |
|---|---|---|
| `macplus.rom` | Mac Plus ROM, 128 KB (checksum `4D1F8172` for revision 3) | `PCE_MAC_ROM=/path` |
| `system.image` | A bootable System floppy (DiskCopy 4.2 or raw 800K), for example "Plus System Tools v1.1" | `PCE_MAC_SYSTEM_DISK=/path` |
| `hd20-blank.img` | A SCSI hard disk (raw, 20 MB) initialized by a disk setup program: a partition map, Apple's driver and an empty HFS volume | `PCE_MAC_HARD_DISK=/path` |

Without them, the tests that need them report "not run" and the rest still run.
