"use strict";
// web/js/core/mac_app.js (PCE_MACApp) in Node, with the real core and no canvas.
//
// Usage:  node tests/core/mac_app.test.js [--only=<part of a test name>]
// Prerequisite: scripts/build-core.sh
//
// The app runs the machine with stepFrames (paused), so the tests are deterministic.
// Tests marked "needs the ROM" / "needs the System disk" print NOT RUN without the user's
// files (roms/user/README.md). The others use a blank ROM (0xFF bytes).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./harness.js");

const CORE = path.join(H.OUT, "pce_mac_core.js");
if (!fs.existsSync(CORE)) throw new Error("Missing " + CORE + ": run scripts/build-core.sh first");
const realFactory = require(CORE);
globalThis.PCE_MACCoreFactory = realFactory;
globalThis.PCE_MACConfig = require("../../core/mac_config.js");
globalThis.PCE_MACKeymap = require("../../web/js/core/keymap.js");
require("../../web/js/core/mac_app.js");
const MacApp = globalThis.PCE_MACApp;

const FINDER_FRAME = 1200;
const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

function romBytes() { return fs.readFileSync(H.ROM_FILE); }
function systemDisk() { return fs.readFileSync(H.SYSTEM_DISK); }

// An 800K DiskCopy 4.2 floppy. PCE checks the data checksum (header offset 72).
function blankFloppy(firstByte) {
  const data = Buffer.alloc(819200);
  data[0] = firstByte || 0;
  const header = Buffer.alloc(84);
  header[0] = 5; header.write("Blank", 1, "latin1");
  header.writeUInt32BE(819200, 64);
  let sum = 0;
  for (let i = 0; i < data.length; i += 2) {
    sum = (sum + data.readUInt16BE(i)) >>> 0;
    sum = ((sum >>> 1) | (sum << 31)) >>> 0;
  }
  header.writeUInt32BE(sum, 72);
  header[80] = 2; header[81] = 0x22; header.writeUInt16BE(0x0100, 82);
  return Buffer.concat([header, data]);
}

async function createApp(options) {
  const events = [];
  const app = await MacApp.create(Object.assign({
    rom: H.BLANK_ROM,
    coreDir: H.OUT + path.sep,
    onEvent: function (e) { events.push(e); },
  }, options || {}));
  app.events = events;
  return app;
}

function countText(bytes, text) {
  const buf = Buffer.from(bytes);
  let n = 0;
  for (let i = buf.indexOf(text); i >= 0; i = buf.indexOf(text, i + 1)) n++;
  return n;
}

// Presses keys through the app (KeyboardEvent codes), holding each for a few frames.
function chord(app, codes) {
  codes.forEach(function (c) { app.onKeyDown(c); app.stepFrames(4); });
  codes.slice().reverse().forEach(function (c) { app.onKeyUp(c); app.stepFrames(4); });
}

// ---- blank ROM ----

test("without a ROM the app exists but has no machine; start() is refused", async function () {
  const app = await createApp({ rom: null });
  const state = app.getState();
  assert.deepEqual([state.ready, state.romLoaded, state.running], [false, false, false]);
  assert.throws(function () { app.start(); }, /The machine is not ready/);
  app.dispose();
});

test("with a ROM the machine is ready: 512 x 342, 4 MB by default, no floppies", async function () {
  const app = await createApp();
  const state = app.getState();
  assert.equal(state.ready, true);
  assert.deepEqual(state.video, { width: 512, height: 342 });
  assert.deepEqual(state.config, { ramKB: 4096 });
  assert.deepEqual(state.floppies, [null, null]);
  app.dispose();
});

test("a core of another interface version is refused with a clear message", async function () {
  globalThis.PCE_MACCoreFactory = async function (o) {
    const m = await realFactory(o);
    m._pce_mac_version = function () { return 1; };
    return m;
  };
  try {
    await assert.rejects(createApp(), /does not match this page/);
  } finally {
    globalThis.PCE_MACCoreFactory = realFactory;
  }
});

test("stepFrames advances the machine while paused and is refused while it runs", async function () {
  const app = await createApp();
  assert.equal(app.stepFrames(10), true);
  assert.equal((await app.getCounters()).frames, 10);
  app.start();
  assert.throws(function () { app.stepFrames(1); }, /Pause the machine/);
  app.dispose();
});

test("stepCycles advances at least the cycles asked (within one instruction), and keeps the audio when asked", async function () {
  const app = await createApp();
  const c0 = (await app.getCounters()).clock;
  assert.deepEqual(app.stepCycles(H.CLOCK), { audio: null });
  const c1 = (await app.getCounters()).clock;
  assert.ok(c1 - c0 >= H.CLOCK && c1 - c0 < H.CLOCK + 200, "advanced " + (c1 - c0));
  const kept = app.stepCycles(H.CLOCK / 2, true);
  const c2 = (await app.getCounters()).clock;
  assert.equal(kept.audio.length, Math.floor(c2 * 22255 / H.CLOCK) - Math.floor(c1 * 22255 / H.CLOCK));
  app.start();
  assert.throws(function () { app.stepCycles(100); }, /Pause the machine/);
  app.dispose();
});

test("key takes a browser code or a PCE name and says which PCE key it pressed; unknown keys send nothing", async function () {
  const app = await createApp();
  assert.deepEqual([app.key("KeyA", true), app.key("KeyA", false)], ["a", "a"]);
  assert.deepEqual([app.key("MetaLeft", true), app.key("AltLeft", false)], ["AltLeft", "AltLeft"]);
  assert.deepEqual([app.key("Escape", true), app.key("NoSuchKey", true), app.key("", true)], [null, null, null]);
  app.dispose();
});

test("a floppy goes into a drive; flush returns a copy of its bytes", async function () {
  const app = await createApp();
  const result = app.mountFloppy(1, blankFloppy(), "Blank.image");
  assert.deepEqual(result, { ok: true, rc: 0 });
  assert.deepEqual(app.getState().floppies, [null, { name: "Blank.image", size: 819284, modified: false }]);
  const copy = app.flushFloppy(1);
  assert.equal(copy.name, "Blank.image");
  assert.ok(Buffer.from(copy.bytes).equals(blankFloppy()));
  assert.equal(app.flushFloppy(0), null);
  app.dispose();
});

test("unmount returns the floppy's bytes and empties the drive", async function () {
  const app = await createApp();
  app.mountFloppy(0, blankFloppy(), "Blank.image");
  const result = app.unmountFloppy(0);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.length, 819284);
  assert.equal(app.hasMountedFloppy(0), false);
  assert.deepEqual(app.unmountFloppy(0), { ok: true, bytes: null });
  app.dispose();
});

test("an image PCE cannot use is refused (rc 3) and the drive stays empty; bad arguments are refused", async function () {
  const app = await createApp();
  assert.deepEqual(app.mountFloppy(0, new Uint8Array(819200), "blank.img"), { ok: false, rc: 3 });
  assert.equal(app.hasMountedFloppy(0), false);
  assert.deepEqual(app.mountFloppy(2, blankFloppy(), "x.image"), { ok: false, reason: "bad-arguments" });
  assert.deepEqual(app.mountFloppy(0, null, "x.image"), { ok: false, reason: "bad-arguments" });
  app.dispose();
});

test("a second floppy in the same drive replaces the first", async function () {
  const app = await createApp();
  app.mountFloppy(0, blankFloppy(), "First.image");
  assert.equal(app.mountFloppy(0, blankFloppy(0x42), "Second.image").ok, true);
  assert.equal(app.getState().floppies[0].name, "Second.image");
  assert.equal(app.flushFloppy(0).bytes[84], 0x42);
  app.dispose();
});

test("raw image names keep a raw file name in the core, every other name is DiskCopy", function () {
  assert.deepEqual(["a.img", "B.DSK", "c.raw", "d.image", "e.dc42", "f", "g.img.zip"].map(function (n) { return MacApp.floppyFileName(0, n); }),
    ["/disks/fd0.img", "/disks/fd0.img", "/disks/fd0.img", "/disks/fd0.image", "/disks/fd0.image", "/disks/fd0.image", "/disks/fd0.image"]);
});

test("floppies stay in their drives after a power cycle and a RAM change", async function () {
  const app = await createApp();
  app.mountFloppy(0, blankFloppy(), "Blank.image");
  await app.configure({ ramKB: 1024 });
  assert.deepEqual(app.getState().config, { ramKB: 1024 });
  assert.equal(app.getState().floppies[0].name, "Blank.image");
  assert.equal(app.stepFrames(2), true);
  app.dispose();
});

test("snapshot: a restored machine has the same state, and keeps the same state as the original afterwards", async function () {
  const a = await createApp({ time: H.FIXED_TIME });
  a.mountFloppy(0, blankFloppy(0x33), "Blank.image");
  a.stepFrames(30);
  const snap = a.saveSnapshot();
  const hash = a.getStateHash();
  const b = await createApp({ time: H.FIXED_TIME + 5000 });   // another clock: the snapshot brings its own
  assert.equal(await b.loadSnapshot(snap), true);
  assert.equal(b.getStateHash(), hash);
  assert.deepEqual(b.getState().floppies, [{ name: "Blank.image", size: 819284, modified: false }, null]);
  a.stepFrames(60);
  b.stepFrames(60);
  assert.equal(b.getStateHash(), a.getStateHash());
  a.dispose(); b.dispose();
});

test("snapshot: a snapshot of another version, or of another memory size, is refused", async function () {
  const app = await createApp();
  await assert.rejects(app.loadSnapshot({ version: 2 }), /Unsupported snapshot/);
  await assert.rejects(app.loadSnapshot(null), /Unsupported snapshot/);
  await assert.rejects(app.loadSnapshot({ version: 1, config: {}, memory: new Uint8Array(1024), floppies: [] }), /memory layout/);
  app.dispose();
});

test("snapshot: the module's memory does not grow when floppies come and go", async function () {
  const app = await createApp();
  const size = app.saveSnapshot().memory.length;
  for (let i = 0; i < 20; i++) { app.mountFloppy(i & 1, blankFloppy(i), "F" + i + ".image"); app.stepFrames(2); }
  assert.equal(app.saveSnapshot().memory.length, size);
  app.dispose();
});

// ---- the real ROM ----

test("snapshot: the Finder, saved and restored in a new machine, runs on exactly as the original", async function () {
  const a = await createApp({ rom: romBytes(), time: H.FIXED_TIME });
  a.mountFloppy(0, systemDisk(), "System Tools.image");
  a.stepFrames(FINDER_FRAME);
  chord(a, ["AltLeft", "KeyA"]);
  const snap = a.saveSnapshot();
  const b = await createApp({ rom: romBytes(), time: H.FIXED_TIME });
  await b.loadSnapshot(snap);
  assert.equal(b.getStateHash(), a.getStateHash());
  // The same input afterwards: Command-O opens the selected icons in both machines.
  for (const app of [a, b]) { chord(app, ["AltLeft", "KeyO"]); app.stepFrames(300); }
  assert.equal(b.getStateHash(), a.getStateHash());
  const shot = b.captureScreenshot();
  assert.ok(H.darkRatio({ width: shot.width, height: shot.height, rgb: shot.rgb }, 0, 20, 512, 342) < 0.3, "the windows opened in the restored machine");
  a.dispose(); b.dispose();
}, "disk");

test("the RAM size chosen is the one the Mac sees (MemTop after the start-up tests)", async function () {
  const sizes = [];
  for (const kb of [1024, 4096]) {
    const app = await createApp({ rom: romBytes(), config: { ramKB: kb } });
    app.stepFrames(600);
    const b = app.readMemory(0x108, 4);   // low-memory global MemTop
    sizes.push(((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0);
    app.dispose();
  }
  assert.deepEqual(sizes, [1024 * 1024, 4096 * 1024]);
}, "rom");

test("the Mac's own eject is followed: the drive empties and the floppy comes back with its changes", async function () {
  const before = countText(systemDisk(), "Empty Folder");
  const app = await createApp({ rom: romBytes() });
  app.mountFloppy(0, systemDisk(), "System Tools.image");
  app.stepFrames(FINDER_FRAME);
  // Command-A, Command-O (open the disk), Command-N (new folder), Command-E (eject).
  for (const key of ["KeyA", "KeyO", "KeyN", "KeyE"]) { chord(app, ["AltLeft", key]); app.stepFrames(300); }
  const ejected = app.events.filter(function (e) { return e.type === "floppyEjected"; });
  assert.equal(ejected.length, 1);
  const f = ejected[0].floppy;
  assert.deepEqual([f.drive, f.name, f.modified], [0, "System Tools.image", true]);
  assert.ok(countText(f.bytes, "Empty Folder") > before, "the new folder is in the ejected floppy");
  assert.equal(app.hasMountedFloppy(0), false);
  assert.equal(app.getState().floppies[0], null);
  app.dispose();
}, "disk");

(async function main() {
  const only = process.argv.find(function (a) { return a.indexOf("--only=") === 0; });
  const filter = only ? only.slice(7) : null;
  let failed = 0, passed = 0, notRun = 0;
  for (const t of tests) {
    if (filter && t.name.indexOf(filter) < 0) continue;
    const missing = (t.needs === "rom" && !H.ROM_FILE) ? "the Mac Plus ROM"
      : (t.needs === "disk" && (!H.ROM_FILE || !H.SYSTEM_DISK)) ? "the ROM and the System disk" : null;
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
      console.log("FAIL - " + t.name + "\n       " + (err && err.stack ? err.stack.split("\n").slice(0, 3).join("\n       ") : err));
    }
  }
  console.log(passed + " passed, " + failed + " failed, " + notRun + " not run");
  process.exit(failed ? 1 : 0);
})();
