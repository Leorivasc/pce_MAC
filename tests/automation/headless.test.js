/* global __dirname, console, process, require */
"use strict";
// automation/headless.js: the machine driven from Node, with no browser.
//
// Usage:  node tests/automation/headless.test.js [--only=<part of a test name>]
// Prerequisite: scripts/build-core.sh
//
// Most tests use a fake 128 KB ROM (its CPU loops forever: nothing is drawn) so they run
// everywhere. Tests marked "needs the ROM" / "needs the System disk" use the user's files
// (roms/user/README.md) and print NOT RUN without them; "needs the hard disk" also needs an
// initialized hard disk (roms/user/hd20-blank.img).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHeadlessAutomation, CLOCK_HZ, FRAME_CYCLES } = require(path.join(__dirname, "..", "..", "automation", "headless.js"));
const H = require("../core/harness.js");
const Fixture = require("../library/mac_volume_fixture.js");
const MacImage = require("../../web/js/core/mac_image.js");
const Snapshot = require("../../web/js/core/snapshot_codec.js");

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

// The 68000 takes its first stack pointer (even) and PC (0x400008, in the ROM) from the ROM;
// "BRA.S *" there loops forever. The checksum 0001ABCC is unknown: "Unknown 128 KB ROM".
const FAKE_ROM = (function () {
  const b = Buffer.alloc(131072, 0xff);
  b.set([0x00, 0x01, 0xab, 0xcc, 0x00, 0x40, 0x00, 0x08, 0x60, 0xfe], 0);
  return b;
})();

async function fakeMachine(options) {
  const auto = await createHeadlessAutomation(Object.assign({ defaultRom: null }, options || {}));
  await auto.api.system.boot({ rom: { base64: FAKE_ROM.toString("base64") } });
  return auto;
}

function sampleHfs() {
  return Fixture.hfsImage({
    label: "Auto Disk",
    dirs: [{ id: 16, parent: 2, name: "Docs" }],
    files: [
      { parent: 2, name: "Read Me", data: Array.from(Buffer.from("line one\rline two\r", "latin1")), type: "TEXT", creator: "ttxt" },
      { parent: 16, name: "Tool", data: [1, 2, 3], rsrc: [9, 9], type: "APPL", creator: "TOOL" },
    ],
  });
}

function countText(bytes, text) { return Buffer.from(bytes).toString("latin1").split(text).length - 1; }

// ---- with the fake ROM ----

test("before boot the state says so; boot without a ROM and without the default one is refused", async function () {
  const auto = await createHeadlessAutomation({ defaultRom: null });
  assert.deepEqual(auto.api.system.getState(), { booted: false, floppies: { internal: null, external: null }, hardDisks: { 6: null, 5: null } });
  await assert.rejects(auto.api.system.boot(), function (err) { return err.code === "no_rom" && /not part of pce_MAC/.test(err.message); });
  assert.throws(function () { auto.api.system.run({ frames: 1 }); }, function (err) { return err.code === "not_booted"; });
});

test("a ROM of the wrong size and a wrong RAM size are refused", async function () {
  const auto = await createHeadlessAutomation({ defaultRom: null });
  await assert.rejects(auto.api.system.boot({ rom: { bytes: Buffer.alloc(65536) } }), function (err) { return err.code === "bad_rom"; });
  await assert.rejects(auto.api.system.boot({ rom: { base64: FAKE_ROM.toString("base64") }, ramKB: 3000 }), function (err) { return err.code === "bad_arguments"; });
});

test("boot reports the machine; two runs of the same script end in the same state", async function () {
  const a = (await fakeMachine()).api, b = (await fakeMachine()).api;
  a.system.run({ frames: 120 }); b.system.run({ frames: 120 });
  const sa = a.system.getState(), sb = b.system.getState();
  assert.equal(sa.hash, sb.hash);
  assert.deepEqual([sa.booted, sa.rom, sa.config.ramKB, sa.video.width, sa.video.height], [true, "custom", 4096, 512, 342]);
  assert.equal(sa.frame, 120);
  assert.equal(sa.registers.pc & 0xffffff, 0x400008, "the fake ROM's loop");
  assert.deepEqual(sa.floppies, { internal: null, external: null });
});

test("durations: seconds, ms, frames, cycles and strings advance emulated time (within one instruction)", async function () {
  const api = (await fakeMachine()).api;
  const cases = [[{ seconds: 0.5 }, CLOCK_HZ / 2], ["100ms", Math.round(CLOCK_HZ / 10)], [{ frames: 3 }, 3 * FRAME_CYCLES], ["1000cycles", 1000], [{ cycles: 20 }, 20]];
  cases.forEach(function (c) {
    const r = api.system.run(c[0]);
    assert.ok(r.advancedCycles >= c[1] && r.advancedCycles < c[1] + 40, JSON.stringify(c[0]) + " advanced " + r.advancedCycles);
  });
  assert.throws(function () { api.system.run("soon"); }, /Bad duration/);
  assert.throws(function () { api.system.run({}); }, /Give frames, cycles, ms or seconds/);
});

test("media: an HFS floppy is inserted, listed (folders too) and read back; text is Mac text", async function () {
  const api = (await fakeMachine()).api;
  const r = api.media.mountFloppy({ drive: "internal", bytes: sampleHfs(), name: "Auto.img" });
  assert.deepEqual([r.drive, r.floppy.name, r.converted], ["internal", "Auto.img", false]);
  const root = api.media.listFiles({ drive: "internal" });
  assert.deepEqual([root.kind, root.label], ["HFS", "Auto Disk"]);
  assert.deepEqual(root.entries.map(function (e) { return e.name; }).sort(), ["Docs", "Read Me"]);
  assert.deepEqual(api.media.listFiles({ folder: "Docs" }).entries, [{ name: "Tool", isDir: false, size: 3, resourceSize: 2, type: "APPL", creator: "TOOL" }]);
  assert.equal(api.media.readFile({ path: "read me", asText: true }).text, "line one\nline two\n");
  assert.deepEqual(Array.from(api.media.readFile({ path: "Docs:Tool", fork: "resource" }).bytes), [9, 9]);
  assert.deepEqual(Array.from(api.media.readFile({ path: "Docs/Tool" }).bytes), [1, 2, 3]);
  assert.throws(function () { api.media.readFile({ path: "Nope" }); }, function (err) { return err.code === "not_found"; });
  assert.throws(function () { api.media.listFiles({ folder: "Nope" }); }, function (err) { return err.code === "not_found"; });
});

test("media: a drive the Mac has is not taken over or emptied without force; force does it", async function () {
  const api = (await fakeMachine()).api;
  api.media.mountFloppy({ drive: "internal", bytes: sampleHfs(), name: "One.img" });
  const busy = function (err) { return err.code === "drive_in_use" && /Eject it in the Mac first/.test(err.message); };
  assert.throws(function () { api.media.mountFloppy({ drive: "internal", bytes: sampleHfs(), name: "Two.img" }); }, busy);
  assert.throws(function () { api.media.ejectFloppy({ drive: "internal" }); }, busy);
  assert.equal(api.system.getState().floppies.internal.name, "One.img");
  assert.equal(api.media.mountFloppy({ drive: "external", bytes: sampleHfs(), name: "Two.img" }).drive, "external");
  assert.equal(api.media.mountFloppy({ drive: "internal", bytes: sampleHfs(), name: "Three.img", force: true }).floppy.name, "Three.img");
  assert.deepEqual(api.media.ejectFloppy({ drive: "external", force: true }), { drive: "external", ejected: true });
  assert.equal(api.system.getState().floppies.external, null);
  assert.throws(function () { api.media.mountFloppy({ drive: "middle", bytes: sampleHfs() }); }, /Drive must be internal or external/);
});

test("media: a raw image without a volume gets a DiskCopy header; a blank floppy has no file system; bad files are refused", async function () {
  const api = (await fakeMachine()).api;
  const r = api.media.mountFloppy({ drive: "internal", bytes: Buffer.alloc(819200), name: "Raw.img" });
  assert.deepEqual([r.floppy.name, r.converted], ["Raw.image", true]);
  assert.throws(function () { api.media.listFiles({}); }, function (err) { return err.code === "no_filesystem"; });
  const blank = api.media.createBlankFloppy({ drive: "external", name: "New.image" });
  assert.equal(blank.floppy.size, 819284);
  assert.equal(MacImage.parseDiskCopy(api.media.readFloppy({ drive: "external" }).bytes).dataChecksumOk, true);
  assert.throws(function () { api.media.mountFloppy({ drive: "internal", bytes: Buffer.alloc(100), name: "x.img", force: true }); }, function (err) { return err.code === "bad_image"; });
  assert.throws(function () { api.media.readFloppy({ drive: "internal", ejected: true }); }, function (err) { return err.code === "no_floppy"; });
});

test("media: floppies given before boot go in at boot, and stay in their drives across a new boot", async function () {
  const auto = await createHeadlessAutomation({ defaultRom: null });
  const api = auto.api;
  api.media.mountFloppy({ drive: "external", bytes: sampleHfs(), name: "Early.img" });
  assert.equal(api.system.getState().floppies.external.name, "Early.img");
  await api.system.boot({ rom: { bytes: FAKE_ROM } });
  assert.equal(api.system.getState().floppies.external.name, "Early.img");
  await api.system.boot({ ramKB: 1024 });
  const s = api.system.getState();
  assert.deepEqual([s.config.ramKB, s.floppies.external.name, s.frame], [1024, "Early.img", 0]);
});

test("input: keys by browser code, PCE name or Mac name; modifiers; unknown keys and characters are refused", async function () {
  const api = (await fakeMachine()).api;
  assert.deepEqual(api.input.key({ key: "Command", action: "press" }).keysDown, ["AltLeft"]);
  assert.deepEqual(api.input.key({ key: "KeyQ", action: "press" }).keysDown, ["AltLeft", "q"]);
  assert.deepEqual(api.input.releaseAll(), { ok: true });
  assert.deepEqual(api.system.getState().keysDown, []);
  assert.deepEqual(api.input.key({ key: "KeyE", modifiers: ["Command", "Shift"] }).keysDown, []);
  assert.throws(function () { api.input.key({ key: "F13" }); }, /Unknown key: F13/);
  assert.equal(api.input.typeText({ text: "Hi there!" }).typed, 9);
  const clock = api.system.getState().clock;
  assert.throws(function () { api.input.typeText({ text: "oké" }); }, /Cannot type the character/);
  assert.equal(api.system.getState().clock, clock, "nothing was typed");
});

test("debug: memory, registers, run until a byte changes", async function () {
  const api = (await fakeMachine()).api;
  // The fake ROM never turns the ROM overlay off: RAM is seen at 0x600000.
  api.debug.poke({ address: 0x610000, value: 0x5a });
  assert.deepEqual(api.debug.peek({ address: 0x610000 }), { value: 0x5a });
  api.debug.writeMemory({ address: 0x610010, bytes: [1, 2, 3] });
  assert.deepEqual(Array.from(api.debug.readMemory({ address: 0x610010, length: 3 }).bytes), [1, 2, 3]);
  assert.deepEqual(api.debug.runUntilMemory({ address: 0x610000, value: 0x5a }), { matched: true, frames: 0 });
  assert.deepEqual(api.debug.runUntilMemory({ address: 0x610000, value: 0x11, maxFrames: 5 }), { matched: false, frames: 5 });
  assert.equal(api.debug.getRegisters().pc & 0xffffff, 0x400008);
  assert.match(api.debug.getStateHash().hash, /^[0-9a-f]{16}$/);
});

test("artifacts: a 512 x 342 PNG, a WAV at 22 255 Hz that follows emulated time", async function () {
  const api = (await fakeMachine()).api;
  const shot = api.artifacts.captureScreenshot();
  assert.deepEqual([shot.width, shot.height], [512, 342]);
  assert.deepEqual(Array.from(shot.png.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c0 = api.system.getState().clock;
  const audio = api.artifacts.captureAudio({ seconds: 1 });
  const c1 = api.system.getState().clock;
  assert.equal(audio.rate, 22255);
  assert.equal(audio.samples, Math.floor(c1 * 22255 / CLOCK_HZ) - Math.floor(c0 * 22255 / CLOCK_HZ));
  assert.equal(audio.wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(audio.wav.readUInt32LE(24), 22255);
});

test("snapshots: saved, restored to the same state, in the page's format; another ROM's snapshot is refused", async function () {
  const auto = await fakeMachine();
  const api = auto.api;
  api.media.mountFloppy({ drive: "internal", bytes: sampleHfs(), name: "Snap.img" });
  api.system.run({ frames: 30 });
  const saved = await api.artifacts.saveSnapshot();
  const hash = api.system.getState().hash;
  assert.equal(Snapshot.readMeta(new Uint8Array(saved.bytes)).meta.romLabel, "custom");
  api.system.run({ frames: 30 });
  assert.notEqual(api.system.getState().hash, hash);
  const restored = await api.artifacts.loadSnapshot({ bytes: saved.bytes });
  assert.equal(restored.hash, hash);
  assert.equal(restored.floppies.internal.name, "Snap.img");
  const other = await Snapshot.encode({ config: { ramKB: 4096 }, romLabel: "Other ROM", memory: new Uint8Array(16), floppies: [] });
  await assert.rejects(api.artifacts.loadSnapshot({ bytes: other }), function (err) { return err.code === "rom_mismatch"; });
});

test("paths: with confinePaths nothing is read or written outside the working directory", async function () {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-auto-"));
  try {
    fs.writeFileSync(path.join(work, "rom.bin"), FAKE_ROM);
    const auto = await createHeadlessAutomation({ cwd: work, confinePaths: true, defaultRom: null });
    await auto.api.system.boot({ rom: { path: "rom.bin" } });
    assert.equal(auto.api.system.getState().rom, "rom");
    const denied = function (err) { return err.code === "path_denied"; };
    assert.throws(function () { auto.api.media.mountFloppy({ path: "../outside.img" }); }, denied);
    assert.throws(function () { auto.api.artifacts.captureScreenshot({ out: path.join(os.tmpdir(), "x.png") }); }, denied);
    auto.api.artifacts.captureScreenshot({ out: "inside.png" });
    assert.equal(fs.existsSync(path.join(work, "inside.png")), true);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// ---- the real ROM and System disk ----

test("the Mac Plus ROM: at frame 600 the machine shows the gray desktop of the question mark", async function () {
  // (Not runUntilStable: the screen is black and still for a while before the ROM draws,
  // and the "?" blinks afterwards.)
  const auto = await createHeadlessAutomation({ defaultRom: H.ROM_FILE });
  await auto.api.system.boot();
  auto.api.system.run({ frames: 600 });
  const shot = auto.api.artifacts.captureScreenshot();
  assert.ok(Math.abs(shot.darkPixelPercent - 50) < 3, "gray desktop: " + shot.darkPixelPercent);
  assert.equal(auto.api.system.getState().rom, "macplus");
}, "rom");

test("the Finder: a new folder, then the Mac's own eject; the ejected floppy holds the folder", async function () {
  const auto = await createHeadlessAutomation({ defaultRom: H.ROM_FILE });
  const api = auto.api;
  api.media.mountFloppy({ drive: "internal", path: H.SYSTEM_DISK, name: "System Tools.image" });
  await api.system.boot();
  api.system.run({ frames: 1300 });
  const before = countText(fs.readFileSync(H.SYSTEM_DISK), "Empty Folder");
  ["KeyA", "KeyO", "KeyN"].forEach(function (k) { api.input.key({ key: k, modifiers: ["Command"] }); api.system.run({ frames: 300 }); });
  assert.ok(api.media.listFiles({}).entries.some(function (e) { return e.name === "Empty Folder" && e.isDir; }), "the folder in the floppy's catalog");
  api.input.key({ key: "KeyE", modifiers: ["Command"] });
  api.system.run({ frames: 300 });
  const s = api.system.getState();
  assert.equal(s.floppies.internal, null);
  assert.deepEqual(s.ejected, [{ drive: "internal", name: "System Tools.image", modified: true }]);
  const ejected = api.media.readFloppy({ drive: "internal", ejected: true });
  assert.ok(countText(ejected.bytes, "Empty Folder") > before);
  assert.ok(api.media.listFiles({ ejected: true }).entries.some(function (e) { return e.name === "Empty Folder"; }));
}, "disk");

// ---- SCSI hard disks ----

// A disk with an Apple partition map: the map, a driver partition (empty here) and an HFS
// partition from block 96 that holds `volume`.
function partitionedDisk(volume) {
  const blocks = 96 + volume.length / 512;
  const b = Buffer.alloc(blocks * 512);
  b.write("ER", 0, "latin1"); b.writeUInt16BE(512, 2); b.writeUInt32BE(blocks, 4);
  [["Apple_partition_map", "Apple", 1, 63], ["Apple_Driver43", "Macintosh", 64, 32], ["Apple_HFS", "MacOS", 96, volume.length / 512]]
    .forEach(function (e, i) {
      const o = (i + 1) * 512;
      b.write("PM", o, "latin1"); b.writeUInt32BE(3, o + 4); b.writeUInt32BE(e[2], o + 8); b.writeUInt32BE(e[3], o + 12);
      b.write(e[1], o + 16, "latin1"); b.write(e[0], o + 48, "latin1");
    });
  Buffer.from(volume).copy(b, 96 * 512);
  return b;
}

test("hard disks: before boot a disk waits under its SCSI ID and goes in at boot", async function () {
  const auto = await createHeadlessAutomation({ defaultRom: null });
  const api = auto.api;

  const r = api.media.mountHardDisk({ id: 5, bytes: Buffer.alloc(4096), name: "Five.img" });

  assert.deepEqual(r, { id: 5, pending: false, hardDisk: { name: "Five.img", size: 4096, modified: false, pending: null } });
  assert.deepEqual(api.system.getState().hardDisks, { 6: null, 5: { name: "Five.img", size: 4096, modified: false, pending: null } });
  await api.system.boot({ rom: { base64: FAKE_ROM.toString("base64") } });
  assert.deepEqual(api.system.getState().hardDisks, { 6: null, 5: { name: "Five.img", size: 4096, modified: false, pending: null } });
  auto.dispose();
});

test("hard disks: on a machine that has run, mount and eject wait for reset; the disks stay across a new boot", async function () {
  const auto = await fakeMachine();
  const api = auto.api;
  api.system.run({ frames: 2 });

  assert.equal(api.media.mountHardDisk({ bytes: Buffer.alloc(2048), name: "Six.img" }).pending, true);
  assert.deepEqual(api.system.getState().hardDisks[6], { name: null, size: 0, modified: false, pending: { action: "mount", name: "Six.img" } });
  await api.system.boot();
  assert.deepEqual(api.system.getState().hardDisks[6], { name: "Six.img", size: 2048, modified: false, pending: null }, "a boot applies it");

  api.system.run({ frames: 2 });
  assert.deepEqual(api.media.ejectHardDisk({ id: 6 }), { id: 6, ejected: true, pending: true });
  assert.equal(api.system.getState().hardDisks[6].name, "Six.img");
  api.system.reset();
  assert.equal(api.system.getState().hardDisks[6], null, "a reset applies it");
  assert.deepEqual(api.media.ejectHardDisk({ id: 6 }), { id: 6, ejected: false, pending: false });
  auto.dispose();
});

test("hard disks: bad SCSI IDs and image sizes are refused; createHardDisk makes a blank disk", async function () {
  const auto = await fakeMachine();
  const api = auto.api;

  assert.throws(function () { api.media.mountHardDisk({ id: 4, bytes: Buffer.alloc(1024) }); }, function (e) { return e.code === "bad_arguments"; });
  assert.throws(function () { api.media.mountHardDisk({ bytes: Buffer.alloc(1000) }); }, function (e) { return e.code === "bad_image" && /multiple of 512/.test(e.message); });
  assert.throws(function () { api.media.mountHardDisk({}); }, function (e) { return e.code === "bad_arguments"; });
  assert.throws(function () { api.media.createHardDisk({ sizeMB: 0 }); }, function (e) { return e.code === "bad_arguments"; });
  const blank = api.media.createHardDisk({ sizeMB: 2 });
  assert.equal(blank.size, 2 * 1024 * 1024);
  const mounted = api.media.createHardDisk({ sizeMB: 1, id: 6, name: "New.img" });
  assert.deepEqual(mounted.hardDisk, { name: "New.img", size: 1024 * 1024, modified: false, pending: null });
  const read = api.media.readHardDisk({ id: 6 });
  assert.deepEqual([read.name, read.size, read.state, read.driver, read.volumes], ["New.img", 1024 * 1024, "blank", false, []]);
  assert.throws(function () { api.media.readHardDisk({ id: 5 }); }, function (e) { return e.code === "no_hard_disk"; });
  assert.throws(function () { api.media.listFiles({ hardDisk: 6 }); }, function (e) { return e.code === "no_filesystem" && /initialized/.test(e.message); });
  auto.dispose();
});

test("hard disks: the HFS partition of a hard disk is listed and read like a floppy", async function () {
  const auto = await fakeMachine();
  const api = auto.api;
  api.media.mountHardDisk({ id: 6, bytes: partitionedDisk(sampleHfs()), name: "Parts.img" });

  const info = api.media.readHardDisk({ id: 6 });
  const list = api.media.listFiles({ hardDisk: 6 });
  const file = api.media.readFile({ hardDisk: 6, path: "Read Me", asText: true });

  assert.deepEqual([info.state, info.driver, info.volumes], ["partitioned", true, [{ name: "Auto Disk", kind: "HFS", start: 96, count: 1600 }]]);
  assert.deepEqual(list.entries.map(function (e) { return e.name; }), ["Docs", "Read Me"]);
  assert.equal(list.label, "Auto Disk");
  assert.equal(file.text, "line one\nline two\n");
  assert.deepEqual(Array.from(api.media.readFile({ hardDisk: 6, path: "Docs:Tool", fork: "resource" }).bytes), [9, 9]);
  assert.throws(function () { api.media.listFiles({ hardDisk: 6, volume: 1 }); }, function (e) { return e.code === "no_filesystem"; });
  auto.dispose();
});

test("hard disks: snapshots are refused while a hard disk is mounted (hard_disk_mounted)", async function () {
  const auto = await fakeMachine();
  const api = auto.api;
  const snap = await api.artifacts.saveSnapshot();
  api.media.mountHardDisk({ bytes: Buffer.alloc(1024) });

  await assert.rejects(api.artifacts.saveSnapshot(), function (e) { return e.code === "hard_disk_mounted"; });
  await assert.rejects(api.artifacts.loadSnapshot({ bytes: snap.bytes }), function (e) { return e.code === "hard_disk_mounted"; });
  auto.dispose();
});

test("hard disks: the Mac mounts an initialized disk at start-up and the Finder writes to it", async function () {
  const auto = await createHeadlessAutomation();
  const api = auto.api;
  api.media.mountFloppy({ path: H.SYSTEM_DISK });
  api.media.mountHardDisk({ path: H.HARD_DISK });
  await api.system.boot();

  api.system.run({ frames: 1300 });

  const state = api.system.getState().hardDisks[6];
  assert.equal(state.modified, true, "the Finder wrote to it");
  const info = api.media.readHardDisk({ id: 6 });
  assert.deepEqual([info.state, info.driver, info.volumes.length], ["partitioned", true, 1]);
  assert.notEqual(info.sha256, require("node:crypto").createHash("sha256").update(fs.readFileSync(H.HARD_DISK)).digest("hex"));
  assert.equal(api.system.getState().hardDisks[6].modified, false, "reading it saved the changes");
  assert.ok(api.media.listFiles({ hardDisk: 6 }).entries.length >= 1);
  auto.dispose();
}, "hd");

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
      console.log("FAIL - " + t.name + "\n       " + (err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n       ") : err));
    }
  }
  console.log(passed + " passed, " + failed + " failed, " + notRun + " not run");
  process.exit(failed ? 1 : 0);
})();
