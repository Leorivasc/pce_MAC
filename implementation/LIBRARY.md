# The floppy library (phase 2, step 2)

The library keeps the user's floppy images in the browser, with **revisions**, **folders**,
a recoverable **trash**, **packages** (export/import) and the **workspace** (the floppies in
the two drives come back after a reload). It comes from pce_ST, which took it from jsA8E;
the library does not know the emulator, so most of it is unchanged.

## Pieces

| File | Role |
|---|---|
| `web/js/core/disk_library.js` (`PCE_MACDiskLibrary`, IndexedDB `pce_mac_disk_library`) | Entries, revisions, folders, trash, mounts, save-back of the Mac's changes, packages, tombstones and metadata (for remote sync). |
| `web/js/core/library_package.js` (`PCE_MACLibraryPackage`) | The package: `library.json` (format `pce-mac-library-export`, schema 1) and content-addressed blobs. Extension `.pcemac`. |
| `web/js/core/library_archive.js` (`PCE_MACLibraryArchive`) | ZIP (stored) codec of the package, no dependencies. |
| `web/js/core/mac_image.js` (`PCE_MACImage`) | DiskCopy 4.2 and raw images: checksums, blank floppies, conversion of uploads, verification. |
| `web/js/app/disk_library_ui.js` (`PCE_MACDiskLibraryUI`) | The panel. |
| `web/js/core/snapshot_codec.js` (`PCE_MACSnapshot`), `web/js/app/snapshot_ui.js` (`PCE_MACSnapshotUI`, IndexedDB `pce_mac_snapshots`) | Snapshot files (`.pcemacsnap`) and the snapshot panel. |
| `web/js/core/mac_hd_image.js` (`PCE_MACHardDisk`) | SCSI hard-disk images: blank disks, the Apple partition map, HFS partitions (read with `PCE_MACImage`). |
| `web/js/core/hd_library.js` (`PCE_MACHardDiskLibrary`, IndexedDB `pce_mac_hd_library`), `web/js/app/harddisk_ui.js` (`PCE_MACHardDiskUI`), `web/js/app/hd_remote.js` (`PCE_MACHardDiskRemote`) | The hard-disk library (one copy per disk, no revisions; the disks in SCSI ID 6 and 5), its panel, and disks on the WebDAV server by hand (folder `harddisks/`). See `NOTES.md`, finding 17. |

## What changed from pce_ST

- **Formats:** the entry types are the file extensions `image` and `dc42` (DiskCopy 4.2), and
  `img` and `dsk` (raw). All are mounted as they are. The page converts uploads with
  `PCE_MACImage.toLibraryFile`: a DiskCopy image gets the `.image` extension, a raw image
  with an HFS or MFS volume stays raw, a raw image without one (PCE cannot load it,
  `NOTES.md` finding 7) becomes a DiskCopy image; any other file is refused with its name
  and size. `.st`, `.stx`, `.msa` and `.prg` are gone.
- **Blank floppy:** an 800K DiskCopy image of zeros (`Blank.image`, `Blank 2.image`, ...).
  The Mac sees an unreadable disk and offers to initialize it; the Mac formats it, not
  the page.
- **Drives:** slot 0 is the internal drive ("Int.") and slot 1 the external drive ("Ext.").
  In packages the workspace devices are `"1"` and `"2"` (the IWM's drive numbers).
- **Verify:** `PCE_MACImage.verify` checks the DiskCopy header and checksums, the size, and
  walks the HFS or MFS file system, reading every fork of every file.
- **Contents view** (step 2d): a folder button on every entry opens a read-only view of
  the floppy's HFS or MFS volume: folders (open, up), size of both forks, type and
  creator, a preview (text for `TEXT` files, with CR line ends and Mac Roman; a hex dump
  otherwise), and downloads of the data fork and of the resource fork (`name.rsrc`).
- **Not ported (FAT12 only in pce_ST):** building a floppy from loose files or a folder, and
  adding files to a floppy. Writing files into HFS is a later step of its own.
- **Not ported yet:** the drive activity LEDs (the core does not report IWM activity yet).
- The archive contract fixture (`tests/library/fixtures/library_archive_contract.hex`) was
  made again with Mac names, after checking that the ported writer gives pce_ST's fixture
  byte for byte from pce_ST's inputs.

## The page and the Mac

- **The Mac ejects, the page never does** (`NOTES.md`, finding 13). While there is a
  machine, the library cannot take out a floppy the Mac has or insert over one: insert,
  take out, a new revision and delete of a floppy in a drive are refused with a message
  that says how to eject it in the Mac (drag its icon to the Trash, or File > Eject). The
  panel has no "take out" button; a drive check box only inserts into a free drive. The
  toolbar button uses a free drive.

- **Save-back:** the worker reports `modified` while the Mac has unsaved changes; the page
  waits 1.5 s and calls `library.onDiskMediaChanged(slot)`, which pulls the image
  (`flushFloppy`) and keeps it as a new revision (only when the bytes changed). The library
  also pulls before it takes a floppy out, downloads, exports or replaces it.
- **The Mac's own eject:** the worker sends `floppyEjected` with the last bytes; the page
  gives those bytes to the library (the drive is already empty, so `flushFloppy` has
  nothing) and calls `unmountFile`. The entry becomes a new revision and is shown out of
  the drive.
- **Toolbar floppy button:** the file goes into the library's top folder (a new entry, or
  a new revision of the entry with the same name, when that entry is in no drive) and
  into a free drive (the internal one first); with both drives full it says to eject one.
- **Layouts:** *Work* (the library in a column beside the screen, the default, with a
  splitter) and *Emulation* (the screen alone). The choice and the column width are kept
  (`pce_mac_layout_scheme`, `pce_mac_layout_column_ratio`). Below 980 px the tools go under
  the screen. The phone sheet of pce_ST is not ported.
- **Snapshots:** the core module's memory (17 MB) and the floppies in the drives. A
  snapshot needs the ROM it was taken with (by name). After a restore no library entry is
  in a drive (the snapshot's own floppies are).

## Remote sync (WebDAV)

Ported from pce_ST unchanged except names (`PCE_MACRemoteWorkspace`, `PCE_MACRemoteLibrary`,
`PCE_MACRemoteSyncUI`; identity file `.pce-mac-remote.json`, format `pce-mac-remote`;
workspace file `workspace.pcemac`; settings in `localStorage` `pce_mac.remoteWorkspace.v1`).
Two scopes: the floppies in the drives (one `workspace.pcemac`) or the whole library
(`library.json` plus content-addressed `blobs/<sha256>.<type>`, incremental, with
tombstones for deletions). Blob types are the image extensions; when a blob is missing under
the type the manifest names, the other types are tried (an entry renamed from `.img` to
`.image` keeps revisions stored as `.img`). The library panel's title bar has the sync
button (LED) and the settings button. A sync never describes a library that is not loaded,
never publishes from a blank browser, keeps `.bak` copies of what it replaces and never drops
an entry without a deletion record (`REMOTE_LIBRARY_SAFETY.md`). Tests: `tests/library/remote_*.test.js` against a
mock WebDAV server (`remote_test_support.js`), and one browser test.

## Tests

- Node: `tests/library/{mac_image,library_archive,library_package,disk_library,snapshot_codec}.test.js`;
  `tests/core/mac_app.test.js` (snapshots with the real core: same state hash after a
  restore, and the same hash after the same input; memory size); `tests/core/core.test.js`
  (PCE loads the images `mac_image.js` makes).
- Chrome: the layouts and their memory, the library button, upload/insert/search/trash, the
  conversion of a raw image and the refusal of other files, the toolbar button and
  revisions, the workspace after a reload, the splitter, package export/import, the
  snapshot panel, and with the user's files: the Finder's new folder saved into the
  library by itself, and the Mac's eject.
