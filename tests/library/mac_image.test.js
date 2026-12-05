/* global __dirname, console, process, require */
// web/js/core/mac_image.js: DiskCopy 4.2 and raw Mac floppy images. Pure JS.
// That PCE loads what this module makes is checked in tests/core/core.test.js.
// One test reads the user's System disk (roms/user/) and prints NOT RUN without it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const MacImage = require(path.join(__dirname, "..", "..", "web", "js", "core", "mac_image.js"));

const SYSTEM_DISK = process.env.PCE_MAC_SYSTEM_DISK || path.join(__dirname, "..", "..", "roms", "user", "system.image");

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

function rawWithVolume(signature, size) {
  const b = new Uint8Array(size || MacImage.SIZE_800K);
  b[1024] = signature >> 8; b[1025] = signature & 255;
  return b;
}

test("the checksum adds 16-bit words and rotates right by one bit after each", function () {
  // sum = ror(0 + 0x0001) = 0x80000000; then ror(0x80000000 + 0x0002) = 0x40000001
  assert.equal(MacImage.checksum(new Uint8Array([0, 1, 0, 2]), 0, 4), 0x40000001);
  assert.equal(MacImage.checksum(new Uint8Array(1024), 0, 1024), 0);
});

test("a blank 800K floppy is a valid DiskCopy image: 800K format, 0x22, no tags, checksum 0", function () {
  const b = MacImage.createBlankFloppy({ name: "Blank" });
  assert.equal(b.length, 84 + 819200);
  const h = MacImage.parseDiskCopy(b);
  assert.deepEqual([h.name, h.dataSize, h.tagSize, h.diskFormat, h.formatByte, h.dataChecksum, h.dataChecksumOk],
    ["Blank", 819200, 0, 1, 0x22, 0, true]);
});

test("a 400K image gets disk format 0 and format byte 0x02", function () {
  const h = MacImage.parseDiskCopy(MacImage.createBlankFloppy({ sizeKB: 400 }));
  assert.deepEqual([h.dataSize, h.diskFormat, h.formatByte], [409600, 0, 0x02]);
});

test("createDiskCopy writes the data checksum, the tags and their checksum (first 12 tag bytes skipped)", function () {
  const data = new Uint8Array(MacImage.SIZE_800K); data[0] = 0x12; data[1] = 0x34;
  const tags = new Uint8Array(1600 * 12); tags[0] = 0xff; tags[12] = 0x00; tags[13] = 0x05;
  const b = MacImage.createDiskCopy(data, { name: "T", tags: tags });
  const h = MacImage.parseDiskCopy(b);
  assert.equal(h.dataChecksum, MacImage.checksum(data, 0, data.length));
  assert.equal(h.tagChecksum, MacImage.checksum(tags, 12, tags.length));
  assert.deepEqual([h.tagSize, h.dataChecksumOk, h.tagChecksumOk], [19200, true, true]);
});

test("a changed byte makes the data checksum wrong, and verify reports it", function () {
  const b = MacImage.createBlankFloppy();
  b[84 + 5000] = 1;
  assert.equal(MacImage.parseDiskCopy(b).dataChecksumOk, false);
  const report = MacImage.verify(b);
  assert.equal(report.valid, false);
  assert.deepEqual(report.errors, ["The data checksum does not match the data (the Mac cannot use this image)"]);
});

test("createDiskCopy refuses data that is not 400K or 800K; names are cut to 63 printable characters", function () {
  assert.throws(function () { MacImage.createDiskCopy(new Uint8Array(1000)); }, /400K or 800K/);
  const h = MacImage.parseDiskCopy(MacImage.createBlankFloppy({ name: "Ä" + "x".repeat(80) }));
  assert.equal(h.name, "?" + "x".repeat(62));
});

test("parseDiskCopy says null for files that are not DiskCopy images", function () {
  const good = MacImage.createBlankFloppy();
  const badMagic = new Uint8Array(good); badMagic[82] = 0;
  const shortFile = good.subarray(0, good.length - 1);
  assert.deepEqual([MacImage.parseDiskCopy(badMagic), MacImage.parseDiskCopy(shortFile), MacImage.parseDiskCopy(new Uint8Array(10))], [null, null, null]);
});

test("the volume signature at offset 1024 tells HFS, MFS or none", function () {
  assert.deepEqual([MacImage.volumeKind(rawWithVolume(0x4244)), MacImage.volumeKind(rawWithVolume(0xd2d7)), MacImage.volumeKind(new Uint8Array(819200))],
    ["HFS", "MFS", null]);
});

test("toLibraryFile: a DiskCopy image is kept as it is, with the .image extension", function () {
  const b = MacImage.createBlankFloppy();
  const a = MacImage.toLibraryFile("Disk.image", b);
  const c = MacImage.toLibraryFile("Disk.dc42", b);
  const d = MacImage.toLibraryFile("Disk.img", b);
  assert.deepEqual([a.name, c.name, d.name, a.bytes === b, a.converted], ["Disk.image", "Disk.dc42", "Disk.image", true, false]);
});

test("toLibraryFile: a raw image with a volume stays raw; without one it becomes a DiskCopy image", function () {
  const hfs = MacImage.toLibraryFile("Games.dsk", rawWithVolume(0x4244));
  assert.deepEqual([hfs.name, hfs.bytes.length, hfs.converted], ["Games.dsk", 819200, false]);
  const named = MacImage.toLibraryFile("Games.bin", rawWithVolume(0xd2d7, 409600));
  assert.equal(named.name, "Games.img");
  const blank = MacImage.toLibraryFile("Empty.img", new Uint8Array(819200));
  assert.deepEqual([blank.name, blank.bytes.length, blank.converted, MacImage.parseDiskCopy(blank.bytes).dataChecksumOk], ["Empty.image", 819284, true, true]);
});

test("toLibraryFile refuses a file that is not a floppy image, with its name and size", function () {
  assert.throws(function () { MacImage.toLibraryFile("notes.txt", new Uint8Array(1234)); },
    /^Error: notes.txt: not a DiskCopy 4.2 image and not a raw 400K or 800K image \(1234 bytes\)$/);
});

test("verify: a blank floppy is valid with a warning; an HFS raw image is valid without one", function () {
  const blank = MacImage.verify(MacImage.createBlankFloppy({ name: "B" }));
  assert.deepEqual([blank.valid, blank.format, blank.volume, blank.label, blank.checkedSectors, blank.warnings],
    [true, "diskcopy", null, "B", 1600, ["No HFS or MFS volume (a blank or unformatted floppy)"]]);
  const hfs = MacImage.verify(rawWithVolume(0x4244));
  assert.deepEqual([hfs.valid, hfs.format, hfs.volume, hfs.warnings], [true, "raw", "HFS", []]);
  assert.equal(MacImage.verify(new Uint8Array(5)).valid, false);
});

test("the user's System disk is a DiskCopy image with right checksums and an HFS volume", function () {
  const b = fs.readFileSync(SYSTEM_DISK);
  const h = MacImage.parseDiskCopy(b);
  assert.deepEqual([h.dataSize, h.dataChecksumOk, h.tagChecksumOk], [819200, true, true]);
  assert.equal(MacImage.verify(b).volume, "HFS");
  const rebuilt = MacImage.createDiskCopy(b.subarray(84, 84 + h.dataSize), { name: h.name, tags: h.tagSize ? b.subarray(84 + h.dataSize) : null });
  assert.equal(MacImage.parseDiskCopy(rebuilt).dataChecksum, h.dataChecksum, "the same checksum as DiskCopy wrote");
  assert.equal(MacImage.parseDiskCopy(rebuilt).tagChecksum, h.tagChecksum);
}, "disk");

(async function main() {
  const only = process.argv.find(function (a) { return a.indexOf("--only=") === 0; });
  const filter = only ? only.slice(7) : null;
  let failed = 0, passed = 0, notRun = 0;
  for (const t of tests) {
    if (filter && t.name.indexOf(filter) < 0) continue;
    if (t.needs === "disk" && !fs.existsSync(SYSTEM_DISK)) { notRun++; console.log("NOT RUN - " + t.name + " (needs the System disk; see roms/user/README.md)"); continue; }
    try { await t.fn(); passed++; } catch (err) { failed++; console.log("FAIL - " + t.name + "\n       " + err.message); }
  }
  if (failed) { console.log(passed + " passed, " + failed + " failed, " + notRun + " not run"); process.exit(1); }
  console.log("mac_image.test.js passed (" + passed + " tests" + (notRun ? ", " + notRun + " NOT RUN" : "") + ")");
})();
