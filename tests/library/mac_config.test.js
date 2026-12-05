/* global __dirname, console, process, require */
// core/mac_config.js: the configuration text for the Mac Plus core.
// Pure JS: no core needed. The core itself reads these texts in tests/core/core.test.js.

const assert = require("node:assert/strict");
const path = require("node:path");
const MacConfig = require(path.join(__dirname, "..", "..", "core", "mac_config.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

// The text of one top-level section ("name {" ... "}"), in order of appearance.
function sections(text, name) {
  const found = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== name + " {") continue;
    let depth = 0;
    const body = [];
    for (let j = i; j < lines.length; j++) {
      if (/\{$/.test(lines[j])) depth++;
      if (lines[j].trim() === "}") depth--;
      body.push(lines[j]);
      if (depth === 0) break;
    }
    found.push(body.join("\n"));
  }
  return found;
}

test("the ROM file is required", function () {
  assert.throws(function () { MacConfig.build({}); }, /romFile is required/);
});

test("defaults: Mac Plus, 68000 at real speed, 4 MB, the ROM at 0x400000, no disks", function () {
  const text = MacConfig.build({ romFile: "/mac/mac-plus.rom" });
  assert.match(sections(text, "system")[0], /model = "mac-plus"/);
  assert.match(sections(text, "cpu")[0], /speed = 1/);
  assert.match(sections(text, "ram")[0], /size = 4096K/);
  assert.equal(sections(text, "rom").length, 1);
  assert.match(sections(text, "rom")[0], /file = "\/mac\/mac-plus.rom"\n  address = 0x400000/);
  assert.equal(sections(text, "disk").length, 0);
  assert.equal(sections(text, "scsi").length, 0);
});

test("video, sound and the terminal never use a real device (null drivers)", function () {
  const text = MacConfig.build({ romFile: "/r" });
  assert.match(sections(text, "terminal")[0], /driver = "null"/);
  assert.match(sections(text, "sound")[0], /driver = "null"/);
});

test("RAM sizes: the four the Mac Plus accepts; any other is refused", function () {
  assert.deepEqual(MacConfig.RAM_SIZES, [1024, 2048, 2560, 4096]);
  assert.match(MacConfig.build({ romFile: "/r", ramKB: 1024 }), /size = 1024K/);
  assert.throws(function () { MacConfig.build({ romFile: "/r", ramKB: 512 }); }, /ramKB must be one of/);
  assert.throws(function () { MacConfig.build({ romFile: "/r", ramKB: "4096" }); }, /ramKB/);
});

test("both IWM drives are declared; only a drive with a floppy is inserted and has a disk section", function () {
  const text = MacConfig.build({ romFile: "/r", floppies: [null, "/disks/fd2.image"] });
  const iwm = sections(text, "iwm")[0];
  assert.match(iwm, /drive = 1\n    disk = 1\n    inserted = 0/);
  assert.match(iwm, /drive = 2\n    disk = 2\n    inserted = 1/);
  const disks = sections(text, "disk");
  assert.equal(disks.length, 1);
  assert.match(disks[0], /drive = 2\n  type = "auto"\n  file = "\/disks\/fd2.image"\n  optional = 0/);
});

test("more than two floppies is refused", function () {
  assert.throws(function () { MacConfig.build({ romFile: "/r", floppies: ["/a", "/b", "/c"] }); }, /up to 2/);
});

test("a hard disk is SCSI ID 6 on PCE drive 128", function () {
  const text = MacConfig.build({ romFile: "/r", hardDisk: "/disks/hd0.img" });
  assert.match(sections(text, "scsi")[0], /id = 6\n    drive = 128/);
  assert.match(sections(text, "disk")[0], /drive = 128\n  type = "auto"\n  file = "\/disks\/hd0.img"/);
});

test("scsi: true adds the SCSI controller with no device and no disk section", function () {
  const text = MacConfig.build({ romFile: "/r", scsi: true });
  assert.deepEqual(sections(text, "scsi"), ["scsi {\n}"]);
  assert.equal(sections(text, "disk").length, 0);
});

test("scsi: true with a hard disk gives one SCSI section, the one of the hard disk", function () {
  const text = MacConfig.build({ romFile: "/r", scsi: true, hardDisk: "/disks/hd0.img" });
  assert.equal(sections(text, "scsi").length, 1);
  assert.match(sections(text, "scsi")[0], /id = 6\n    drive = 128/);
});

test("the parameter RAM file has a default and can be changed", function () {
  assert.match(sections(MacConfig.build({ romFile: "/r" }), "rtc")[0], /file = "\/mac\/pram.dat"/);
  assert.match(sections(MacConfig.build({ romFile: "/r", pramFile: "/p.dat" }), "rtc")[0], /file = "\/p.dat"/);
});

test("a path with a quote or a line break is refused (it would break the text)", function () {
  assert.throws(function () { MacConfig.build({ romFile: '/a"b' }); }, /Invalid character/);
  assert.throws(function () { MacConfig.build({ romFile: "/r", floppies: ["/a\nb"] }); }, /Invalid character/);
});

(function main() {
  let failed = 0;
  for (const t of tests) {
    try { t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("mac_config.test.js passed (" + tests.length + " tests)");
})();
