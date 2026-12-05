/* global __dirname, console, process, require */
// web/js/core/rom_library.js: the user's ROMs. In Node there is no IndexedDB, so the
// library works in memory (the same code path as a browser without IndexedDB). The
// IndexedDB path is tested in the browser (tests/browser/browser.test.js).
// No real ROM is used: a test ROM is 128 KB with a chosen checksum in its first 4 bytes.

const assert = require("node:assert/strict");
const path = require("node:path");
const RomLibrary = require(path.join(__dirname, "..", "..", "web", "js", "core", "rom_library.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function fakeRom(checksum) {
  const bytes = new Uint8Array(131072);
  bytes.set(Buffer.from(checksum, "hex"), 0);
  return bytes;
}

test("the three Mac Plus/512Ke revisions are named by their checksum", function () {
  assert.deepEqual(["4D1EEEE1", "4D1EEAE1", "4D1F8172"].map(function (c) { return RomLibrary.describe(fakeRom(c)).label; }), [
    "Mac Plus/512Ke ROM, revision 1",
    "Mac Plus/512Ke ROM, revision 2",
    "Mac Plus/512Ke ROM, revision 3",
  ]);
});

test("an unknown 128 KB ROM is accepted and shows its checksum", function () {
  const info = RomLibrary.describe(fakeRom("0123ABCD"));
  assert.deepEqual(info, { ok: true, checksum: "0123ABCD", known: false, label: "Unknown 128 KB ROM (checksum 0123ABCD)" });
});

test("other sizes are refused: 64 KB (Mac 128K/512K), 256 KB, 128 KB plus one byte, empty", function () {
  const sizes = [65536, 262144, 131073, 0];
  const results = sizes.map(function (n) { return RomLibrary.describe(new Uint8Array(n)).ok; });
  assert.deepEqual(results, [false, false, false, false]);
  assert.equal(RomLibrary.describe(new Uint8Array(65536)).reason,
    "A Mac Plus ROM is 128 KB (131072 bytes); this file has 65536 bytes.");
});

test("put, get and list keep a ROM (in memory without IndexedDB); list has no bytes", async function () {
  const lib = RomLibrary.create({ indexedDB: null });
  await lib.put("  Plus v3  ", fakeRom("4D1F8172"));
  const record = await lib.get("Plus v3");
  assert.equal(record.name, "Plus v3");
  assert.equal(record.size, 131072);
  assert.deepEqual(Array.from(record.bytes.subarray(0, 4)), [0x4d, 0x1f, 0x81, 0x72]);
  const list = await lib.list();
  assert.deepEqual(list.map(function (r) { return [r.name, r.size, "bytes" in r]; }), [["Plus v3", 131072, false]]);
});

test("put refuses a file of the wrong size and keeps nothing", async function () {
  const lib = RomLibrary.create({ indexedDB: null });
  await assert.rejects(lib.put("small", new Uint8Array(65536)), /128 KB/);
  assert.deepEqual(await lib.list(), []);
});

test("the library keeps a copy: changing the caller's bytes afterwards changes nothing", async function () {
  const lib = RomLibrary.create({ indexedDB: null });
  const bytes = fakeRom("4D1F8172");
  await lib.put("rom", bytes);
  bytes[0] = 0;
  assert.equal((await lib.get("rom")).bytes[0], 0x4d);
});

test("remove deletes a ROM; get of an unknown name gives null; an empty name is an error", async function () {
  const lib = RomLibrary.create({ indexedDB: null });
  await lib.put("a", fakeRom("4D1F8172"));
  await lib.remove("a");
  assert.equal(await lib.get("a"), null);
  assert.equal(await lib.get("nothing"), null);
  assert.throws(function () { lib.get("  "); }, /A ROM needs a name/);
});

(async function main() {
  const only = process.argv.find(function (a) { return a.indexOf("--only=") === 0; });
  const filter = only ? only.slice(7) : null;
  let failed = 0, passed = 0;
  for (const t of tests) {
    if (filter && t.name.indexOf(filter) < 0) continue;
    try { await t.fn(); passed++; } catch (err) { failed++; console.log("FAIL - " + t.name + "\n       " + err.message); }
  }
  if (failed) { console.log(passed + " passed, " + failed + " failed"); process.exit(1); }
  console.log("rom_library.test.js passed (" + passed + " tests)");
})();
