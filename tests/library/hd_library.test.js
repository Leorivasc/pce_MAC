/* global __dirname, console, process, require */
// The hard-disk library (web/js/core/hd_library.js), in memory (no IndexedDB in Node).

const assert = require("node:assert/strict");
const path = require("node:path");
const HdLibrary = require(path.join(__dirname, "..", "..", "web", "js", "core", "hd_library.js"));

const MB = 1024 * 1024;
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function fresh() {
  let clock = 1000;
  return HdLibrary.create({ memory: true, now: function () { return clock++; } });
}
function image(fill, size) { return new Uint8Array(size || 1024).fill(fill); }

test("a disk is added, listed without its bytes and read back", async function () {
  const lib = fresh();
  const added = await lib.add("Work.img", image(7));

  assert.equal(added.name, "Work.img");
  assert.equal(added.size, 1024);
  assert.deepEqual(await lib.list(), [{ id: added.id, name: "Work.img", size: 1024, savedAt: added.savedAt }]);
  const got = await lib.get(added.id);
  assert.deepEqual(got.bytes, image(7));
  assert.equal(await lib.get("nope"), null);
});

test("names stay unique and the list is sorted by name", async function () {
  const lib = fresh();
  await lib.add("Work.img", image(1));
  await lib.add("Work.img", image(2));
  await lib.add("Work.img", image(3));
  await lib.add("Apps", image(4));
  await lib.add("Apps", image(5));

  assert.deepEqual((await lib.list()).map(function (d) { return d.name; }), ["Apps", "Apps (2)", "Work (2).img", "Work (3).img", "Work.img"]);
});

test("saving replaces the contents: there is no history", async function () {
  const lib = fresh();
  const d = await lib.add("Disk.img", image(1));
  const saved = await lib.save(d.id, image(9, 2048));

  assert.equal(saved.size, 2048);
  assert.ok(saved.savedAt > d.savedAt);
  assert.deepEqual((await lib.get(d.id)).bytes, image(9, 2048));
  assert.equal((await lib.list()).length, 1);
  await assert.rejects(lib.save("nope", image(1)), { code: "not_found" });
});

test("the stored bytes are a copy: changing the caller's array does not change the disk", async function () {
  const lib = fresh();
  const bytes = image(1);
  const d = await lib.add("Disk.img", bytes);
  bytes.fill(0);
  const got = await lib.get(d.id);
  got.bytes.fill(0);

  assert.deepEqual((await lib.get(d.id)).bytes, image(1));
});

test("rename keeps the name unique and keeps the bytes", async function () {
  const lib = fresh();
  const a = await lib.add("A.img", image(1));
  await lib.add("B.img", image(2));

  assert.equal((await lib.rename(a.id, "B.img")).name, "B (2).img");
  assert.equal((await lib.rename(a.id, "B (2).img")).name, "B (2).img", "its own name is not taken");
  assert.deepEqual((await lib.get(a.id)).bytes, image(1));
  await assert.rejects(lib.rename(a.id, "  "), { code: "bad_name" });
});

test("images that are not a multiple of 512 bytes, too small or over 128 MB are refused", async function () {
  const lib = fresh();

  await assert.rejects(lib.add("x", new Uint8Array(1000)), { code: "bad_image" });
  await assert.rejects(lib.add("x", new Uint8Array(512)), { code: "bad_image" });
  await assert.rejects(lib.add("x", new Uint8Array(128 * MB + 512)), { code: "bad_image" });
  await assert.rejects(lib.add("x", null), { code: "bad_image" });
  await assert.rejects(lib.add("", image(1)), { code: "bad_name" });
  await assert.rejects(lib.save("x", new Uint8Array(1000)), { code: "bad_image" });
  assert.equal((await lib.add("max", new Uint8Array(128 * MB))).size, 128 * MB, "exactly 128 MB is fine");
});

test("mounts: both units start empty and each one is filled and emptied on its own", async function () {
  const lib = fresh();
  const six = await lib.add("Six.img", image(1));
  const five = await lib.add("Five.img", image(2));

  assert.deepEqual(await lib.getMounts(), [null, null]);
  assert.deepEqual(await lib.setMount(1, five.id), [null, five.id], "SCSI ID 5 alone is fine on a Mac");
  assert.deepEqual(await lib.setMount(0, six.id), [six.id, five.id]);
  assert.deepEqual(await lib.setMount(0, null), [null, five.id], "SCSI ID 6 is emptied while ID 5 has a disk");
  assert.deepEqual(await lib.getMounts(), [null, five.id]);
});

test("mounts: a unit takes another disk in place of the one it has", async function () {
  const lib = fresh();
  const a = await lib.add("A.img", image(1));
  const b = await lib.add("B.img", image(2));
  await lib.setMount(0, a.id);

  assert.deepEqual(await lib.setMount(0, b.id), [b.id, null]);
});

test("mounts: one disk cannot be in both units, an unknown disk or unit is refused", async function () {
  const lib = fresh();
  const c = await lib.add("C.img", image(1));
  await lib.setMount(0, c.id);

  await assert.rejects(lib.setMount(1, c.id), { code: "already_mounted", message: "This hard disk is already in SCSI ID 6." });
  await assert.rejects(lib.setMount(0, "nope"), { code: "not_found" });
  await assert.rejects(lib.setMount(2, c.id), { code: "bad_unit" });
  assert.deepEqual(await lib.getMounts(), [c.id, null], "the refused calls changed nothing");
});

test("a mounted disk cannot be deleted; an unmounted one can", async function () {
  const lib = fresh();
  const c = await lib.add("C.img", image(1));
  await lib.setMount(0, c.id);

  await assert.rejects(lib.remove(c.id), { code: "mounted" });
  await lib.setMount(0, null);
  await lib.remove(c.id);
  assert.deepEqual(await lib.list(), []);
});

(async function main() {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("hd_library.test.js passed (" + tests.length + " tests)");
})();
