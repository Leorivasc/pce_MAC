"use strict";
// Core tests (build/out/pce_mac_core.js) in Node.
//
// Usage:  node tests/core/core.test.js [--only=<part of a test name>]
// Prerequisite: scripts/build-core.sh
//
// Tests marked "needs the ROM", "needs the System disk" or "needs the hard disk" use files the user supplies
// (Apple's copyright; see roms/user/README.md). Without them they are reported as
// "not run" and do not count as passed. The other tests use a blank ROM (0xFF bytes):
// the machine is built and clocked, but the CPU only takes exceptions.
//
// Each test creates its own module instance (independent memory), with the time fixed so
// that runs are reproducible.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./harness.js");

const QUESTION_MARK_FRAME = 600;   // the "?" floppy is on screen from about frame 420
const FINDER_FRAME = 1200;         // the Finder is complete at about frame 750
const MAC_EPOCH_OFFSET = 2082844800; // seconds from 1904-01-01 (Mac) to 1970-01-01 (Unix)

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

function romBytes() { return fs.readFileSync(H.ROM_FILE); }
function systemDisk() { return fs.readFileSync(H.SYSTEM_DISK); }

async function bootToFinder() {
  const core = await H.createCore({ rom: romBytes(), floppies: [systemDisk()] });
  assert.equal(core.rc, 0);
  assert.equal(core.stepFrames(FINDER_FRAME), 0);
  return core;
}

function peak(samples) {
  let p = 0;
  for (const s of samples) if (Math.abs(s) > p) p = Math.abs(s);
  return p;
}

// ---- the machine, with a blank ROM ----

test("the core reports its interface version", async function () {
  const core = await H.createCore();
  assert.equal(core.version(), 3);
});

test("the machine is created, and a second init on the same instance is refused", async function () {
  const core = await H.createCore();
  assert.equal(core.rc, 0);
  assert.equal(core.init(require("../../core/mac_config.js").build({ romFile: "/mac/mac-plus.rom" })), 1);
});

test("a configuration text that cannot be parsed is refused", async function () {
  const core = await H.createCore({ configText: "ram { size = " });
  assert.equal(core.rc, 2);
});

test("the screen is 512 x 342", async function () {
  const core = await H.createCore();
  const screen = core.screen();
  assert.deepEqual([screen.width, screen.height, screen.rgb.length], [512, 342, 512 * 342 * 3]);
});

test("stepping by cycles advances at least the cycles asked, and stops within one instruction", async function () {
  const core = await H.createCore();
  const before = core.clock();
  assert.equal(core.stepCycles(100000), 0);
  const advanced = core.clock() - before;
  assert.ok(advanced >= 100000 && advanced < 100400, "advanced " + advanced);
});

test("a video frame lasts 130 240 clock cycles (60.15 Hz)", async function () {
  const core = await H.createCore();
  core.stepFrames(2);
  const c0 = core.clock();
  const f0 = core.frame();
  assert.equal(core.stepFrames(60), 0);
  assert.equal(core.frame() - f0, 60);
  const perFrame = (core.clock() - c0) / 60;
  assert.ok(Math.abs(perFrame - H.FRAME_CYCLES) < 10, "cycles per frame " + perFrame);
});

test("audio follows emulated time exactly while the machine is silent", async function () {
  const core = await H.createCore();
  core.stepFrames(120);
  assert.equal(core.audioRate(), 22255);
  assert.equal(core.audioTotal(), Math.floor(core.clock() * 22255 / H.CLOCK));
  const samples = core.audio();
  assert.equal(samples.length, core.audioTotal());
  assert.equal(peak(samples), 0);
  assert.equal(core.audioDropped(), 0);
});

test("after a reset the ROM overlays address 0 and RAM is seen at 0x600000", async function () {
  // The Mac Plus maps the ROM at 0 until the ROM turns the overlay off; the blank ROM never does.
  const core = await H.createCore();
  core.poke8(0x610000, 0x5a);
  core.poke8(0x010000, 0x5a);
  assert.equal(core.peek8(0x610000), 0x5a);
  assert.equal(core.peek8(0x010000), 0xff, "a write to the overlaid ROM is lost");
  assert.equal(core.peek8(0x400000), 0xff);
});

test("registers are read by lowercase name; the PC starts at the reset vector; unknown names give 0", async function () {
  const core = await H.createCore({ rom: Buffer.from(H.BLANK_ROM).fill(0x12, 4, 8) });
  assert.equal(core.reg("pc") & 0xffffff, 0x121212, "the reset vector (ROM offset 4) is 0x12121212");
  assert.equal(core.reg("PC"), 0);
  assert.equal(core.reg("nosuch"), 0);
});

test("an unknown PCE message is refused", async function () {
  const core = await H.createCore();
  assert.notEqual(core.msg("no.such.message", "1"), 0);
});

test("key names are resolved (Command is AltLeft), an unknown name gives 0", async function () {
  const core = await H.createCore();
  assert.notEqual(core.keyCode("a"), 0);
  assert.notEqual(core.keyCode("AltLeft"), 0);
  assert.notEqual(core.keyCode("a"), core.keyCode("AltLeft"));
  assert.equal(core.keyCode("NoSuchKey"), 0);
});

test("every key name of the page's keymap (web/js/core/keymap.js) is a key the core knows", async function () {
  const Keymap = require("../../web/js/core/keymap.js");
  const core = await H.createCore();
  const unknown = Object.keys(Keymap.MAP).filter(function (code) { return core.keyCode(Keymap.MAP[code]) === 0; });
  assert.deepEqual(unknown, []);
});

test("two machines with the same input end in the same state (blank ROM)", async function () {
  const a = await H.createCore();
  const b = await H.createCore();
  a.stepFrames(120);
  b.stepFrames(120);
  assert.equal(a.hash(), b.hash());
  b.poke8(0x610000, 1);
  assert.notEqual(a.hash(), b.hash(), "the hash sees a change in RAM");
});

// ---- floppies at run time, with a blank ROM ----

// An 800K DiskCopy 4.2 floppy (84-byte header, 1600 blocks of 512 bytes, no tags).
function blankFloppy(fill) {
  const data = Buffer.alloc(819200, fill || 0);
  const header = Buffer.alloc(84);
  header[0] = 5; header.write("Blank", 1, "latin1");
  header.writeUInt32BE(data.length, 64);
  let sum = 0;
  for (let i = 0; i < data.length; i += 2) {
    sum = (sum + data.readUInt16BE(i)) >>> 0;
    sum = ((sum >>> 1) | (sum << 31)) >>> 0;
  }
  header.writeUInt32BE(sum, 72);
  header[80] = 2; header[81] = 0x22; header.writeUInt16BE(0x0100, 82);
  return Buffer.concat([header, data]);
}

test("disk: a floppy named in the configuration is in its drive, the other drive is empty", async function () {
  const core = await H.createCore({ floppies: [blankFloppy()] });
  assert.deepEqual([core.diskInserted(0), core.diskInserted(1), core.diskInserted(2)], [1, 0, 0]);
});

test("disk: a floppy inserted at run time goes into the empty drive", async function () {
  const core = await H.createCore();
  core.writeFile("/disks/fd2.image", blankFloppy());
  assert.equal(core.diskInsert(1, "/disks/fd2.image"), 0);
  assert.deepEqual([core.diskInserted(0), core.diskInserted(1)], [0, 1]);
});

test("disk: insert is refused for an unknown drive (1), a full drive (2) and a file that is not a floppy (3)", async function () {
  const core = await H.createCore({ floppies: [blankFloppy()] });
  core.writeFile("/disks/fd2.image", blankFloppy());
  core.writeFile("/disks/small.img", Buffer.alloc(1000));
  assert.equal(core.diskInsert(2, "/disks/fd2.image"), 1);
  assert.equal(core.diskInsert(0, "/disks/fd2.image"), 2);
  assert.equal(core.diskInsert(1, "/disks/no-such-file.image"), 3);
  assert.equal(core.diskInsert(1, "/disks/small.img"), 3);
  assert.deepEqual([core.diskInserted(0), core.diskInserted(1)], [1, 0]);
});

test("disk: a raw 800K image without an HFS or MFS volume is refused (PCE's block path cannot load it)", async function () {
  // Raw images with a volume signature at offset 1024 use PCE's Mac reader and load.
  // Without one PCE opens them as plain block devices, and the IWM cannot load those.
  // The page must give such images (for example a blank floppy) a DiskCopy header.
  const core = await H.createCore();
  const raw = Buffer.alloc(819200);
  core.writeFile("/disks/blank.img", raw);
  assert.equal(core.diskInsert(0, "/disks/blank.img"), 3);
  raw.write("BD", 1024, "latin1");
  core.writeFile("/disks/hfs.img", raw);
  assert.equal(core.diskInsert(0, "/disks/hfs.img"), 0);
});

test("disk: the images web/js/core/mac_image.js makes load in PCE (blank 800K and 400K, a converted raw image)", async function () {
  const MacImage = require("../../web/js/core/mac_image.js");
  const core = await H.createCore();
  core.writeFile("/disks/b800.image", MacImage.createBlankFloppy({ sizeKB: 800 }));
  core.writeFile("/disks/b400.image", MacImage.createBlankFloppy({ sizeKB: 400 }));
  const converted = MacImage.toLibraryFile("old.img", Buffer.alloc(819200, 0x5a));
  core.writeFile("/disks/conv.image", converted.bytes);
  assert.equal(core.diskInsert(0, "/disks/b800.image"), 0);
  assert.equal(core.diskInsert(1, "/disks/b400.image"), 0);
  assert.equal(core.diskEject(0), 0);
  assert.equal(core.diskInsert(0, "/disks/conv.image"), 0);
});

test("disk: eject from the host empties the drive, and a new floppy can go in", async function () {
  const core = await H.createCore({ floppies: [blankFloppy()] });
  core.writeFile("/disks/other.image", blankFloppy(0x55));
  assert.equal(core.diskEject(0), 0);
  assert.equal(core.diskInserted(0), 0);
  assert.equal(core.diskEject(0), 1, "the drive is empty now");
  assert.equal(core.diskEject(5), 1, "unknown drive");
  assert.equal(core.diskInsert(0, "/disks/other.image"), 0);
  assert.equal(core.diskInserted(0), 1);
});

test("disk: flush of an unchanged floppy keeps its file; flush of an empty or unknown drive is refused", async function () {
  const core = await H.createCore({ floppies: [blankFloppy(0xa5)] });
  core.stepFrames(60);
  assert.equal(core.diskModified(0), 0);
  assert.equal(core.diskFlush(0), 0);
  assert.ok(core.readFile(core.floppyFiles[0]).equals(blankFloppy(0xa5)), "the file is the same");
  assert.equal(core.diskFlush(1), 1);
  assert.equal(core.diskFlush(2), 1);
  assert.equal(core.diskModified(1), 0);
});

// ---- the real Mac Plus ROM ----

test("without a disk the Mac Plus shows the gray desktop and the question-mark floppy", async function () {
  const core = await H.createCore({ rom: romBytes() });
  assert.equal(core.stepFrames(QUESTION_MARK_FRAME), 0);
  const screen = core.screen();
  H.savePng(path.join(H.OUT, "question_mark.png"), screen);
  const desktop = H.darkRatio(screen, 0, 0, 200, 342);
  const icon = H.darkRatio(screen, 236, 150, 276, 190);
  assert.ok(Math.abs(desktop - 0.5) < 0.02, "the desktop is a 50 % gray pattern: " + desktop);
  assert.ok(icon < 0.45, "the floppy icon in the center is mostly white: " + icon);
}, "rom");

test("the startup beep is heard in the first second, then the machine is silent", async function () {
  const core = await H.createCore({ rom: romBytes() });
  core.stepFrames(60);
  const beep = core.audio();
  core.stepFrames(QUESTION_MARK_FRAME - 60);
  core.audio();
  core.stepFrames(60);
  const later = core.audio();
  assert.ok(peak(beep) > 1000, "beep peak " + peak(beep));
  assert.equal(peak(later), 0);
  assert.equal(core.audioTotal(), Math.floor(core.clock() * 22255 / H.CLOCK));
}, "rom");

test("the Mac's clock starts at the fixed time and follows emulated time", async function () {
  const a = await H.createCore({ rom: romBytes() });
  const b = await H.createCore({ rom: romBytes(), time: H.FIXED_TIME + 1000 });
  a.stepFrames(900);
  b.stepFrames(900);
  const timeA = a.peek32(0x20c); // low-memory global "Time": seconds since 1904
  const timeB = b.peek32(0x20c);
  const elapsed = timeA - (H.FIXED_TIME + MAC_EPOCH_OFFSET);
  assert.ok(elapsed >= 14 && elapsed <= 16, "seconds elapsed in the Mac: " + elapsed);
  assert.equal(timeB - timeA, 1000);
}, "rom");

test("the same input gives the same state, stepping by frames or by cycles", async function () {
  const a = await H.createCore({ rom: romBytes() });
  const b = await H.createCore({ rom: romBytes() });
  a.stepFrames(300);
  b.stepCycles(a.clock());
  assert.equal(b.clock(), a.clock());
  assert.equal(b.frame(), a.frame());
  assert.equal(b.hash(), a.hash());
}, "rom");

test("booting from the System floppy reaches the Finder (menu bar over the gray desktop)", async function () {
  const core = await bootToFinder();
  const screen = core.screen();
  H.savePng(path.join(H.OUT, "finder.png"), screen);
  const menuBar = H.darkRatio(screen, 0, 1, 512, 19);
  const desktop = H.darkRatio(screen, 0, 40, 400, 300);
  assert.ok(menuBar < 0.2, "the menu bar is white with black text: " + menuBar);
  assert.ok(Math.abs(desktop - 0.5) < 0.02, "the desktop is gray: " + desktop);
}, "disk");

test("the keyboard reaches the Finder: Command-A and Command-O open the disk and Trash windows", async function () {
  const core = await bootToFinder();
  const before = H.darkRatio(core.screen(), 0, 20, 512, 342);
  const command = core.keyCode("AltLeft");
  core.key(1, command); core.stepFrames(3); core.tap("a"); core.key(2, command); core.stepFrames(30);
  core.key(1, command); core.stepFrames(3); core.tap("o"); core.key(2, command); core.stepFrames(300);
  const screen = core.screen();
  H.savePng(path.join(H.OUT, "keyboard.png"), screen);
  const after = H.darkRatio(screen, 0, 20, 512, 342);
  assert.ok(before > 0.45, "before: gray desktop " + before);
  assert.ok(after < 0.3, "after: two white windows cover the desktop " + after);
}, "disk");

test("the mouse opens a menu while its button is held, and the menu closes on release", async function () {
  const core = await bootToFinder();
  const area = function () { return H.darkRatio(core.screen(), 70, 25, 180, 150); };
  assert.ok(area() > 0.45, "no menu at first");
  core.moveMouse(60, 0, 0);
  core.mouse(0, 0, 1);
  core.stepFrames(20);
  const open = area();
  H.savePng(path.join(H.OUT, "mouse_menu.png"), core.screen());
  core.mouse(0, 0, 0);
  core.stepFrames(30);
  const closed = area();
  assert.ok(open < 0.25, "a white menu below the menu bar: " + open);
  assert.ok(closed > 0.45, "the gray desktop again: " + closed);
}, "disk");

// ---- floppies at run time, with the real ROM and the System disk ----

function countText(bytes, text) {
  let n = 0;
  for (let i = bytes.indexOf(text); i >= 0; i = bytes.indexOf(text, i + 1)) n++;
  return n;
}

test("disk: the System floppy inserted at the question mark boots to the Finder", async function () {
  const core = await H.createCore({ rom: romBytes() });
  core.stepFrames(QUESTION_MARK_FRAME);
  core.writeFile("/disks/fd1.image", systemDisk());
  assert.equal(core.diskInsert(0, "/disks/fd1.image"), 0);
  core.stepFrames(FINDER_FRAME);
  const screen = core.screen();
  H.savePng(path.join(H.OUT, "insert_boot.png"), screen);
  assert.ok(H.darkRatio(screen, 0, 1, 512, 19) < 0.2, "menu bar");
  assert.ok(Math.abs(H.darkRatio(screen, 0, 40, 400, 300) - 0.5) < 0.02, "gray desktop");
}, "disk");

// The Finder names a new folder "Empty Folder"; the name is also in the Finder's own
// resources, so the test counts the copies of the name in the image. How many copies the
// catalog gets depends on the user's disk (with "Plus System Tools v1.1": two, in two
// catalog nodes), so the tests check that there are more than before.
// "New Folder" needs an open window: Command-A and Command-O open the disk's window first.
async function bootAndMakeFolder() {
  const core = await bootToFinder();
  const command = core.keyCode("AltLeft");
  for (const key of ["a", "o", "n"]) {
    core.key(1, command); core.stepFrames(3); core.tap(key); core.key(2, command);
    core.stepFrames(300);
  }
  return core;
}

test("disk: a folder made in the Finder reaches the floppy's file after a flush", async function () {
  const before = countText(systemDisk(), "Empty Folder");
  const core = await bootAndMakeFolder();
  assert.equal(core.diskModified(0), 1, "the Mac wrote to the floppy");
  let rc = core.diskFlush(0);
  for (let i = 0; rc === 2 && i < 100; i++) { core.stepFrames(1); rc = core.diskFlush(0); }
  assert.equal(rc, 0);
  assert.equal(core.diskModified(0), 0);
  const after = countText(core.readFile(core.floppyFiles[0]), "Empty Folder");
  assert.ok(after > before, "copies of the name: " + before + " before, " + after + " after");
  assert.equal(core.diskInserted(0), 1, "a flush does not eject");
}, "disk");

test("disk: an eject from the host writes the Mac's changes to the floppy's file", async function () {
  const before = countText(systemDisk(), "Empty Folder");
  const core = await bootAndMakeFolder();
  assert.equal(core.diskModified(0), 1);
  assert.equal(core.diskEject(0), 0);
  assert.deepEqual([core.diskInserted(0), core.diskModified(0)], [0, 0]);
  const after = countText(core.readFile(core.floppyFiles[0]), "Empty Folder");
  assert.ok(after > before, "copies of the name: " + before + " before, " + after + " after");
}, "disk");

test("disk: the Mac's own eject (Finder, Command-E) empties the drive and saves the floppy", async function () {
  const before = countText(systemDisk(), "Empty Folder");
  const core = await bootAndMakeFolder();
  const command = core.keyCode("AltLeft");
  core.key(1, command); core.stepFrames(3); core.tap("e"); core.key(2, command);
  core.stepFrames(300);
  H.savePng(path.join(H.OUT, "eject.png"), core.screen());
  assert.equal(core.diskInserted(0), 0, "the Mac ejected the floppy");
  assert.equal(countText(core.readFile(core.floppyFiles[0]), "Empty Folder"), before, "not in the file before the flush");
  assert.equal(core.diskModified(0), 1, "the changes wait for a flush");
  assert.equal(core.diskFlush(0), 0, "the ejected floppy can still be saved to its file");
  assert.equal(core.diskModified(0), 0);
  const after = countText(core.readFile(core.floppyFiles[0]), "Empty Folder");
  assert.ok(after > before, "copies of the name: " + before + " before, " + after + " after");
  assert.equal(core.diskEject(0), 0, "the host takes the ejected floppy away");
  assert.equal(core.diskFlush(0), 1);
}, "disk");

// ---- SCSI hard disks ----

test("hard disks: attach and detach give their result codes, and a unit counts no writes at first", async function () {
  const core = await H.createCore({ scsi: true });
  core.writeFile("/disks/hd.img", new Uint8Array(1024 * 1024));

  assert.equal(core.hdAttached(0), 0);
  assert.equal(core.hdAttach(0, "/disks/hd.img"), 0);
  assert.equal(core.hdAttached(0), 1);
  assert.equal(core.hdAttached(1), 0);
  assert.equal(core.hdWrites(0), 0);
  assert.equal(core.hdAttach(2, "/disks/hd.img"), 1, "no such unit");
  assert.equal(core.hdAttach(1, "/disks/missing.img"), 2, "no such file");
  assert.equal(core.hdAttached(1), 0);
  assert.equal(core.hdDetach(0), 0);
  assert.equal(core.hdAttached(0), 0);
  assert.equal(core.hdDetach(0), 0, "an empty unit is already detached");
  assert.equal(core.hdDetach(5), 1);
});

test("hard disks: an attached disk is replaced by the next attach to the same unit", async function () {
  const core = await H.createCore({ scsi: true });
  core.writeFile("/disks/a.img", new Uint8Array(512 * 4));
  core.writeFile("/disks/b.img", new Uint8Array(512 * 8));

  assert.equal(core.hdAttach(1, "/disks/a.img"), 0);
  assert.equal(core.hdAttach(1, "/disks/b.img"), 0);
  assert.equal(core.hdAttached(1), 1);
  assert.equal(core.hdAttached(0), 0);
});

test("hard disks: the Mac mounts a disk in SCSI ID 6 at start-up and writes to it", async function () {
  const core = await H.createCore({ rom: romBytes(), floppies: [systemDisk()], scsi: true });
  core.writeFile("/disks/hd0.img", fs.readFileSync(H.HARD_DISK));
  assert.equal(core.hdAttach(0, "/disks/hd0.img"), 0);

  assert.equal(core.stepFrames(FINDER_FRAME), 0);

  assert.equal(core.volumes().length, 2, "the System floppy and the hard disk: " + core.volumes().join(", "));
  assert.ok(core.hdWrites(0) > 0, "the Finder writes to the hard disk");
  assert.equal(core.hdActivity() & 3, 3, "unit 0 was read and written");
  assert.equal(core.hdActivity(), 0, "reading the activity clears it");
  const file = core.readFile("/disks/hd0.img");
  assert.equal(file.length, fs.statSync(H.HARD_DISK).size);
  assert.notDeepEqual(file, fs.readFileSync(H.HARD_DISK), "the Mac's writes are in the file at once");
}, "hd");

test("hard disks: a disk in SCSI ID 5 is mounted too, and a detached unit is not seen", async function () {
  const core = await H.createCore({ rom: romBytes(), floppies: [systemDisk()], scsi: true });
  core.writeFile("/disks/hd0.img", fs.readFileSync(H.HARD_DISK));
  assert.equal(core.hdAttach(1, "/disks/hd0.img"), 0);
  assert.equal(core.hdAttach(0, "/disks/hd0.img"), 0);
  assert.equal(core.hdDetach(0), 0);

  assert.equal(core.stepFrames(FINDER_FRAME), 0);

  assert.equal(core.volumes().length, 2, core.volumes().join(", "));
  assert.ok(core.hdWrites(1) > 0);
  assert.equal(core.hdWrites(0), 0);
}, "hd");

test("hard disks: with the SCSI controller and no disk the Mac mounts only the System floppy", async function () {
  const core = await H.createCore({ rom: romBytes(), floppies: [systemDisk()], scsi: true });
  assert.equal(core.stepFrames(FINDER_FRAME), 0);
  assert.equal(core.volumes().length, 1, core.volumes().join(", "));
  assert.equal(core.hdActivity(), 0);
}, "disk");

(async function main() {
  const only = process.argv.find(function (a) { return a.indexOf("--only=") === 0; });
  const filter = only ? only.slice(7) : null;
  let failed = 0, passed = 0, notRun = 0;
  for (const t of tests) {
    if (filter && t.name.indexOf(filter) < 0) continue;
    const missing = (t.needs === "rom" && !H.ROM_FILE) ? "the Mac Plus ROM"
      : (t.needs === "disk" && (!H.ROM_FILE || !H.SYSTEM_DISK)) ? "the ROM and the System disk"
      : (t.needs === "hd" && (!H.ROM_FILE || !H.SYSTEM_DISK || !H.HARD_DISK)) ? "the ROM, the System disk and an initialized hard disk" : null;
    if (missing) {
      notRun++;
      console.log("NOT RUN - " + t.name + " (needs " + missing + "; see roms/user/README.md)");
      continue;
    }
    const t0 = Date.now();
    try {
      await t.fn();
      passed++;
      console.log("ok   - " + t.name + " (" + (Date.now() - t0) + " ms)");
    } catch (err) {
      failed++;
      console.log("FAIL - " + t.name + "\n       " + (err && err.message ? err.message : err));
    }
  }
  console.log(passed + " passed, " + failed + " failed, " + notRun + " not run");
  process.exit(failed ? 1 : 0);
})();
