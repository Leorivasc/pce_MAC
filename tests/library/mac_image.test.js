/* global __dirname, console, process, require */
// web/js/core/mac_image.js: DiskCopy 4.2 and raw Mac floppy images. Pure JS.
// That PCE loads what this module makes is checked in tests/core/core.test.js.
// One test reads the user's System disk (roms/user/) and prints NOT RUN without it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const MacImage = require(path.join(__dirname, "..", "..", "web", "js", "core", "mac_image.js"));
const Fixture = require("./mac_volume_fixture.js");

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
  const hfs = MacImage.verify(Fixture.hfsImage({ label: "Disk", files: [{ name: "A", data: [1] }] }));
  assert.deepEqual([hfs.valid, hfs.format, hfs.volume, hfs.warnings, hfs.filesystemKnown, hfs.checkedFiles, hfs.label],
    [true, "raw", "HFS", [], true, 1, "Disk"]);
  assert.equal(MacImage.verify(new Uint8Array(5)).valid, false);
});

// ---- file systems ----

const TEXT = function (s) { return Array.from(Buffer.from(s, "latin1")); };

function sampleHfs() {
  return Fixture.hfsImage({
    label: "Work Disk",
    dirs: [{ id: 16, parent: 2, name: "Letters" }, { id: 17, parent: 16, name: "Old" }],
    files: [
      { parent: 2, name: "Read Me", data: TEXT("Hello, Mac!\r"), type: "TEXT", creator: "ttxt" },
      { parent: 2, name: "App", data: [0x4e, 0x75], rsrc: TEXT("CODE resources"), type: "APPL", creator: "abcd" },
      { parent: 16, name: "To Ann", data: TEXT("Dear Ann") },
      { parent: 17, name: "Empty", data: [] },
    ],
  });
}

test("HFS: the root lists folders and files with type, creator, sizes and dates", function () {
  const v = MacImage.openVolume(sampleHfs());
  assert.deepEqual([v.kind, v.label, v.rootId], ["HFS", "Work Disk", 2]);
  const root = v.list(2).map(function (e) { return [e.name, e.isDir, e.isDir ? e.items : e.size, e.type || "", e.creator || "", e.resourceSize || 0]; });
  assert.deepEqual(root.sort(), [
    ["App", false, 2, "APPL", "abcd", 14],
    ["Letters", true, 1, "", "", 0],
    ["Read Me", false, 12, "TEXT", "ttxt", 0],
  ]);
  assert.equal(v.list(2).find(function (e) { return e.name === "Read Me"; }).modified, Date.UTC(1990, 0, 1));
  assert.equal(v.list().length, 3, "no folder id: the root");
});

test("HFS: folders are listed by their id, also nested ones; an unknown id is empty", function () {
  const v = MacImage.openVolume(sampleHfs());
  const letters = v.list(2).find(function (e) { return e.name === "Letters"; });
  assert.deepEqual(v.list(letters.id).map(function (e) { return e.name; }).sort(), ["Old", "To Ann"]);
  assert.deepEqual(v.list(17).map(function (e) { return [e.name, e.size]; }), [["Empty", 0]]);
  assert.deepEqual(v.list(999), []);
});

test("HFS: read gives the data fork and readResource the resource fork, byte for byte", function () {
  const v = MacImage.openVolume(sampleHfs());
  const app = v.list(2).find(function (e) { return e.name === "App"; });
  assert.deepEqual(Array.from(v.read(app)), [0x4e, 0x75]);
  assert.equal(Buffer.from(v.readResource(app)).toString("latin1"), "CODE resources");
  const readMe = v.list(2).find(function (e) { return e.name === "Read Me"; });
  assert.equal(Buffer.from(v.read(readMe)).toString("latin1"), "Hello, Mac!\r");
  assert.equal(v.readResource(readMe).length, 0);
});

test("HFS: a file in 7 pieces is read through the extents file (pieces 4 to 7)", function () {
  const data = new Uint8Array(20 * 1024).map(function (_, i) { return (i * 13 + 7) & 255; });
  const v = MacImage.openVolume(Fixture.hfsImage({ files: [{ name: "Big", data: Array.from(data), extents: 7 }] }));
  const big = v.list(2)[0];
  assert.equal(big.extents.length, 3, "three in the catalog");
  assert.ok(Buffer.from(v.read(big)).equals(Buffer.from(data)));
});

test("HFS: a catalog of several leaf nodes is read across the links", function () {
  const files = [];
  for (let i = 0; i < 40; i++) files.push({ name: "File " + String(i).padStart(2, "0"), data: [i] });
  const v = MacImage.openVolume(Fixture.hfsImage({ files: files }));
  const names = v.list(2).map(function (e) { return e.name; }).sort();
  assert.equal(names.length, 40);
  assert.deepEqual([names[0], names[39]], ["File 00", "File 39"]);
  assert.deepEqual(Array.from(v.read(v.list(2).find(function (e) { return e.name === "File 31"; }))), [31]);
});

test("HFS: names are Mac Roman (0x8A is a-umlaut, 0xA5 a bullet, 0xF0 the Apple logo)", function () {
  const name = "M" + String.fromCharCode(0x8a) + "rz " + String.fromCharCode(0xa5) + " " + String.fromCharCode(0xf0);
  const v = MacImage.openVolume(Fixture.hfsImage({ files: [{ name: name, data: [1] }] }));
  assert.equal(v.list(2)[0].name, "März • ");
});

test("a DiskCopy image is opened through its data; an image without a volume gives null", function () {
  const dc = MacImage.createDiskCopy(sampleHfs(), { name: "Work Disk" });
  assert.equal(MacImage.openVolume(dc).list(2).length, 3);
  assert.equal(MacImage.openVolume(MacImage.createBlankFloppy()), null);
  assert.equal(MacImage.openVolume(new Uint8Array(100)), null);
});

test("MFS: every file is in the root, with its forks read through the block map", function () {
  const long = new Uint8Array(3000).map(function (_, i) { return i & 255; });
  const v = MacImage.openVolume(Fixture.mfsImage({
    label: "Old Disk",
    files: [{ name: "Note", data: TEXT("hi") }, { name: "Tool", data: Array.from(long), rsrc: [9, 8, 7], type: "APPL", creator: "TOOL" }],
  }));
  assert.deepEqual([v.kind, v.label, v.rootId], ["MFS", "Old Disk", 0]);
  assert.deepEqual(v.list(0).map(function (e) { return [e.name, e.isDir, e.size, e.resourceSize, e.type, e.creator]; }),
    [["Note", false, 2, 0, "TEXT", "ttxt"], ["Tool", false, 3000, 3, "APPL", "TOOL"]]);
  const tool = v.list(0)[1];
  assert.ok(Buffer.from(v.read(tool)).equals(Buffer.from(long)), "three blocks followed through the map");
  assert.deepEqual(Array.from(v.readResource(tool)), [9, 8, 7]);
  assert.deepEqual(v.list(5), [], "MFS has no folders");
});

test("verify reads every fork: a file whose blocks are outside the volume is an error with its path", function () {
  const img = Fixture.hfsImage({ dirs: [{ id: 16, parent: 2, name: "Docs" }], files: [{ parent: 16, name: "Bad", data: TEXT("x") }] });
  // The file's first extent (catalog record, extents at +74) is moved past the end.
  const v = MacImage.openVolume(img);
  const bad = v.list(16)[0];
  const recordStart = findCatalogRecord(img, "Bad");
  img[recordStart + 74] = 0xff; img[recordStart + 75] = 0xf0;
  const report = MacImage.verify(img);
  assert.equal(report.valid, false);
  assert.deepEqual(report.errors, ["Docs:Bad: an extent is outside the volume"]);
  assert.equal(bad.name, "Bad");
});

test("a broken catalog (a leaf link that loops) makes openVolume null and verify an error", function () {
  const img = sampleHfs();
  const catalog = 4 * 512 + 1024;            // allocation block 1 of the fixture
  img[catalog + 512] = 0; img[catalog + 513] = 0; img[catalog + 514] = 0; img[catalog + 515] = 1; // leaf 1 -> leaf 1
  assert.equal(MacImage.openVolume(img), null);
  assert.deepEqual(MacImage.verify(img).errors, ["The HFS volume cannot be read: the catalog: the leaf chain is broken"]);
});

test("a volume signature alone (the rest of the volume zeros) is not a readable volume", function () {
  const report = MacImage.verify(rawWithVolume(0x4244));
  assert.equal(report.valid, false);
  assert.deepEqual(report.errors, ["The HFS volume cannot be read: HFS: bad allocation block size"]);
});

// The offset of a file's catalog data (after its key) in a fixture image.
function findCatalogRecord(img, name) {
  const buf = Buffer.from(img);
  const key = Buffer.concat([Buffer.from([name.length]), Buffer.from(name, "latin1")]);
  const i = buf.indexOf(key, 4 * 512 + 1024);
  let p = i - 6 + buf[i - 6] + 1;
  if ((p - (4 * 512 + 1024)) & 1) p++;
  return p;
}

test("the user's System disk: the root, the System Folder, and the Finder's forks read; verify walks every file", function () {
  const b = fs.readFileSync(SYSTEM_DISK);
  const v = MacImage.openVolume(b);
  assert.equal(v.kind, "HFS");
  const root = v.list(v.rootId);
  const systemFolder = root.find(function (e) { return e.name === "System Folder" && e.isDir; });
  assert.ok(systemFolder, "a System Folder in the root: " + root.map(function (e) { return e.name; }).join(", "));
  const inside = v.list(systemFolder.id);
  const finder = inside.find(function (e) { return e.name === "Finder"; });
  const system = inside.find(function (e) { return e.name === "System"; });
  assert.deepEqual([finder.type, finder.creator, system.type, system.creator], ["FNDR", "MACS", "ZSYS", "MACS"]);
  assert.equal(v.readResource(finder).length, finder.resourceSize);
  assert.ok(finder.resourceSize > 10000, "the Finder is mostly resources: " + finder.resourceSize);
  const report = MacImage.verify(b);
  assert.deepEqual([report.valid, report.filesystemKnown, report.errors], [true, true, []]);
  assert.ok(report.checkedFiles > 5, "files checked: " + report.checkedFiles);
}, "disk");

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
