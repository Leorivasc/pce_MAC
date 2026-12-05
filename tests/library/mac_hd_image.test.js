/* global __dirname, console, process, require */
// web/js/core/mac_hd_image.js: SCSI hard-disk images (Apple partition map, HFS partitions).
// The disks are built here (no Apple software). One test reads the user's initialized hard
// disk (roms/user/hd20-blank.img) and prints NOT RUN without it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const HardDisk = require(path.join(__dirname, "..", "..", "web", "js", "core", "mac_hd_image.js"));
const Fixture = require("./mac_volume_fixture.js");

const MB = 1024 * 1024;
const USER_HARD_DISK = process.env.PCE_MAC_HARD_DISK || path.join(__dirname, "..", "..", "roms", "user", "hd20-blank.img");

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

function put16(b, o, v) { b[o] = (v >> 8) & 255; b[o + 1] = v & 255; }
function put32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
function putString(b, o, text) { for (let i = 0; i < text.length; i++) b[o + i] = text.charCodeAt(i); }

// A disk with a partition map laid out as Apple HD SC Setup does: the map in blocks 1-63,
// a driver in 64-95, then the partitions given ({ type, name, start, count, volume }).
function partitionedDisk(blocks, partitions) {
  const b = new Uint8Array(blocks * 512);
  putString(b, 0, "ER");
  put16(b, 2, 512);
  put32(b, 4, blocks);
  const entries = [
    { type: "Apple_partition_map", name: "Apple", start: 1, count: 63 },
    { type: "Apple_Driver43", name: "Macintosh", start: 64, count: 32 },
  ].concat(partitions);
  entries.forEach(function (e, i) {
    const o = (i + 1) * 512;
    putString(b, o, "PM");
    put32(b, o + 4, entries.length);
    put32(b, o + 8, e.start);
    put32(b, o + 12, e.count);
    putString(b, o + 16, e.name);
    putString(b, o + 48, e.type);
    if (e.volume) b.set(e.volume, e.start * 512);
  });
  return b;
}

function workVolume() {
  return Fixture.hfsImage({ label: "Work", files: [{ parent: 2, name: "Notes", data: Buffer.from("hello"), type: "TEXT", creator: "ttxt" }] });
}

// ---- sizes and blank disks ----

test("create makes a blank disk of the size asked, all zeros", function () {
  const disk = HardDisk.create({ sizeMB: 20 });
  assert.equal(disk.length, 20 * MB);
  assert.equal(disk.some(function (x) { return x !== 0; }), false);
});

test("create refuses sizes of 0, over the maximum and not whole megabytes", function () {
  assert.throws(function () { HardDisk.create({ sizeMB: 0 }); }, /1 to 128 MB/);
  assert.throws(function () { HardDisk.create({ sizeMB: 129 }); }, /1 to 128 MB/);
  assert.throws(function () { HardDisk.create({ sizeMB: 1.5 }); }, /1 to 128 MB/);
  assert.throws(function () { HardDisk.create({}); }, /1 to 128 MB/);
  assert.equal(HardDisk.create({ sizeMB: 1 }).length, MB);
});

test("checkSize: a multiple of 512 bytes from 1 KB to 128 MB", function () {
  assert.equal(HardDisk.checkSize(1024), null);
  assert.equal(HardDisk.checkSize(128 * MB), null);
  assert.match(HardDisk.checkSize(512), /multiple of 512 bytes, from 1 KB to 128 MB/);
  assert.match(HardDisk.checkSize(1000), /multiple of 512/);
  assert.match(HardDisk.checkSize(128 * MB + 512), /multiple of 512/);
  assert.match(HardDisk.checkSize(0), /multiple of 512/);
});

test("a blank disk is described as blank: no partitions, no driver, no volume", function () {
  assert.deepEqual(HardDisk.describe(HardDisk.create({ sizeMB: 1 })),
    { size: MB, state: "blank", driver: false, partitions: [], volumes: [] });
});

// ---- partition maps ----

test("a partitioned disk: the map entries, the driver and the HFS volume with its name", function () {
  const disk = partitionedDisk(2000, [{ type: "Apple_HFS", name: "MacOS", start: 96, count: 1600, volume: workVolume() },
    { type: "Apple_Free", name: "Extra", start: 1696, count: 304 }]);

  const info = HardDisk.describe(disk);

  assert.equal(info.state, "partitioned");
  assert.equal(info.driver, true);
  assert.deepEqual(info.partitions.map(function (p) { return [p.type, p.name, p.start, p.count]; }), [
    ["Apple_partition_map", "Apple", 1, 63], ["Apple_Driver43", "Macintosh", 64, 32],
    ["Apple_HFS", "MacOS", 96, 1600], ["Apple_Free", "Extra", 1696, 304],
  ]);
  assert.deepEqual(info.volumes, [{ start: 96, count: 1600, kind: "HFS", name: "Work" }]);
});

test("partitionMap reads block 0 (block size and count) and stops at an entry without PM", function () {
  const disk = partitionedDisk(2000, [{ type: "Apple_HFS", name: "MacOS", start: 96, count: 1600 }]);
  disk[3 * 512] = 0;                     // the third entry is damaged

  const map = HardDisk.partitionMap(disk);

  assert.equal(map.blockSize, 512);
  assert.equal(map.blockCount, 2000);
  assert.deepEqual(map.entries.map(function (e) { return e.type; }), ["Apple_partition_map", "Apple_Driver43"]);
  assert.equal(HardDisk.partitionMap(new Uint8Array(4096)), null);
  assert.equal(HardDisk.partitionMap(new Uint8Array(512)), null);
});

test("the files of the HFS partition are read through openVolume", function () {
  const disk = partitionedDisk(2000, [{ type: "Apple_HFS", name: "MacOS", start: 96, count: 1600, volume: workVolume() }]);

  const volume = HardDisk.openVolume(disk);
  const files = volume.list(volume.rootId);

  assert.equal(volume.label, "Work");
  assert.deepEqual(files.map(function (f) { return f.name; }), ["Notes"]);
  assert.equal(Buffer.from(volume.read(files[0])).toString(), "hello");
});

test("two HFS partitions are two volumes; openVolume takes the index", function () {
  const second = Fixture.hfsImage({ label: "Games" });
  const disk = partitionedDisk(3400, [{ type: "Apple_HFS", name: "A", start: 96, count: 1600, volume: workVolume() },
    { type: "Apple_HFS", name: "B", start: 1696, count: 1600, volume: second }]);

  assert.deepEqual(HardDisk.describe(disk).volumes.map(function (v) { return v.name; }), ["Work", "Games"]);
  assert.equal(HardDisk.openVolume(disk, 1).label, "Games");
  assert.equal(HardDisk.openVolume(disk, 2), null);
});

test("an HFS partition that starts after the end of the image is left out", function () {
  const disk = partitionedDisk(200, [{ type: "Apple_HFS", name: "MacOS", start: 500, count: 1600 }]);

  const info = HardDisk.describe(disk);

  assert.equal(info.state, "partitioned");
  assert.deepEqual(info.volumes, []);
  assert.equal(HardDisk.openVolume(disk), null);
});

test("a volume with no partition map is described as volume, without a driver", function () {
  const info = HardDisk.describe(workVolume());

  assert.equal(info.state, "volume");
  assert.equal(info.driver, false);
  assert.deepEqual(info.volumes, [{ start: 0, count: 1600, kind: "HFS", name: "Work" }]);
  assert.equal(HardDisk.openVolume(workVolume()).label, "Work");
});

test("other data is unknown; no image at all is refused", function () {
  const b = new Uint8Array(4096).fill(0x5a);
  assert.equal(HardDisk.describe(b).state, "unknown");
  assert.throws(function () { HardDisk.describe(null); }, /No image/);
  assert.equal(HardDisk.openVolume(null), null);
});

// ---- a real initialized disk ----

test("the user's initialized disk: a partition map with a driver and one HFS volume", function () {
  const info = HardDisk.describe(new Uint8Array(fs.readFileSync(USER_HARD_DISK)));

  assert.equal(info.state, "partitioned");
  assert.equal(info.driver, true);
  assert.equal(info.volumes.length, 1);
  assert.equal(info.volumes[0].kind, "HFS");
}, "hd");

(async function main() {
  let failed = 0, notRun = 0;
  for (const t of tests) {
    if (t.needs === "hd" && !fs.existsSync(USER_HARD_DISK)) {
      notRun++;
      console.log("NOT RUN - " + t.name + " (needs an initialized hard disk; see roms/user/README.md)");
      continue;
    }
    try { await t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("mac_hd_image.test.js passed (" + (tests.length - notRun) + " tests" + (notRun ? ", " + notRun + " not run" : "") + ")");
})();
