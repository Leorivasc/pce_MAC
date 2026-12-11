/* global console, process, require, setImmediate */

// The remote library must not be wiped (implementation/REMOTE_LIBRARY_SAFETY.md): one test
// or more for each layer of the protection.
const assert = require("node:assert/strict");
const { loadContext, startServer, makeBrowser } = require("./remote_test_support.js");
const { createFakeIndexedDB } = require("./fake_indexeddb.js");

const context = loadContext();
const remoteApi = context.window.PCE_MACRemoteWorkspace;
const packageApi = context.window.PCE_MACLibraryPackage.createApi();
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function imageBytes(seed) {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (seed * 31 + i) & 255;
  return bytes;
}

function turns(count) {
  let chain = Promise.resolve();
  for (let i = 0; i < count; i++) chain = chain.then(function () { return new Promise(setImmediate); });
  return chain;
}

/* A library over `db`, not loaded yet, as on a page load. */
function newLibrary(db, options) {
  const mounted = new Map();
  let next = 0;
  context.indexedDB = db;
  const library = context.window.PCE_MACDiskLibrary.createApi().create({
    mountDisk: function (bytes, name, slot) {
      if (options && options.mountFails && options.mountFails()) throw new Error("simulated mount error");
      const imageIndex = next++;
      mounted.set(slot, { imageIndex: imageIndex, bytes: new Uint8Array(bytes) });
      return { imageIndex: imageIndex, deviceSlot: slot };
    },
    unmountDisk: function (slot) { mounted.delete(slot); },
    getDiskImageBytes: function (imageIndex) {
      for (const item of mounted.values()) if (item.imageIndex === imageIndex) return item.bytes;
      return null;
    },
  });
  const started = library.init();
  delete context.indexedDB;
  return { library: library, loaded: started.then(function () { return library.restoreMounts(); }) };
}

async function openLibrary(db, options) {
  const opened = newLibrary(db, options);
  await opened.loaded;
  return opened.library;
}

async function setup(options) {
  const remote = await startServer(options);
  const client = remoteApi.createClient({ url: remote.url, user: "leo", password: "secret" });
  await client.connect();
  await client.mkcol("blobs/");
  const world = { remote: remote, client: client, state: {} };
  function make(api) {
    return function (library, state) {
      return api.createSync({
        client: client, library: library, state: state || {},
        save: function (saved) { world.state = saved; },
      });
    };
  }
  world.librarySync = make(context.window.PCE_MACRemoteLibrary);
  world.workspaceSync = make(remoteApi);
  return world;
}

function index(world, name) {
  const file = world.remote.files.get(name || "library.json");
  return file ? JSON.parse(file.body.toString()) : null;
}

function indexNames(world, name) {
  return index(world, name).library.map(function (entry) { return entry.name; }).sort();
}

function workspaceNames(world, name) {
  const file = world.remote.files.get(name || "workspace.pcemac");
  return packageApi.importPackage(new Uint8Array(file.body)).then(function (imported) {
    return imported.manifest.library.map(function (entry) { return entry.name; }).sort();
  });
}

function localNames(library) {
  return Array.from(library.listAllFiles()).map(function (file) { return file.name; }).sort();
}

function findByName(library, name) {
  return library.listAllFiles().find(function (file) { return file.name === name; });
}

/* One browser with a mounted disk that has synchronized once. */
async function syncedBrowser(world, scope) {
  const db = createFakeIndexedDB();
  const library = await openLibrary(db);
  const disk = await library.addFile("ONE.image", imageBytes(1));
  await library.mountFile(disk.id, 0);
  await (scope === "workspace" ? world.workspaceSync : world.librarySync)(library).sync();
  return { db: db, library: library, disk: disk };
}

// ---- Layer 1: never describe a library that is not loaded ----

test("a sync during the library load does not wipe the index", async function (world) {
  const first = await syncedBrowser(world);
  const release = first.db.hold();
  const reloaded = newLibrary(first.db);
  const syncing = world.librarySync(reloaded.library, world.state).sync();
  await turns(50);
  release();
  await syncing;
  await reloaded.loaded;
  assert.deepEqual(indexNames(world), ["ONE.image"]);
});

test("a sync during the library load does not wipe the workspace", async function (world) {
  const first = await syncedBrowser(world, "workspace");
  const release = first.db.hold();
  const reloaded = newLibrary(first.db);
  const syncing = world.workspaceSync(reloaded.library, world.state).sync();
  await turns(50);
  release();
  await syncing;
  await reloaded.loaded;
  assert.deepEqual(await workspaceNames(world), ["ONE.image"]);
});

for (const failure of ["failOpen", "failRead"]) {
  test("a library that failed to load (" + failure + ") is not synchronized", async function (world) {
    const first = await syncedBrowser(world);
    first.db[failure] = true;
    const broken = await openLibrary(first.db);
    const puts = world.remote.stats.puts;
    await assert.rejects(world.librarySync(broken, world.state).sync(), /could not be loaded/);
    await assert.rejects(world.workspaceSync(broken, {}).sync(), /could not be loaded/);
    assert.equal(world.remote.stats.puts, puts);
  });
}

test("a floppy that cannot be mounted again blocks the workspace until a mount by hand", async function (world) {
  const first = await syncedBrowser(world, "workspace");
  let fails = true;
  const reloaded = newLibrary(first.db, { mountFails: function () { return fails; } });
  await assert.rejects(reloaded.loaded, /simulated mount error/);
  const puts = world.remote.stats.puts;
  await assert.rejects(world.workspaceSync(reloaded.library, world.state).sync(), /could not be mounted again/);
  assert.equal(world.remote.stats.puts, puts);
  fails = false;
  await reloaded.library.mountFile(first.disk.id, 0);
  await world.workspaceSync(reloaded.library, world.state).sync();
  assert.deepEqual(await workspaceNames(world), ["ONE.image"]);
});

// ---- Layer 2: a browser with no data never publishes over the remote ----

test("cleared library data with kept sync settings downloads the remote index", async function (world) {
  await syncedBrowser(world);
  const cleared = await openLibrary(createFakeIndexedDB());
  const puts = world.remote.stats.puts;
  const report = await world.librarySync(cleared, world.state).sync();
  assert.equal(world.remote.stats.puts, puts);
  assert.equal(report.pushed, false);
  assert.deepEqual(localNames(cleared), ["ONE.image"]);
});

test("cleared library data with kept sync settings downloads the remote workspace", async function (world) {
  await syncedBrowser(world, "workspace");
  const cleared = await openLibrary(createFakeIndexedDB());
  const puts = world.remote.stats.puts;
  const report = await world.workspaceSync(cleared, world.state).sync();
  assert.equal(world.remote.stats.puts, puts);
  assert.equal(report.pushed, false);
  assert.deepEqual(localNames(cleared), ["ONE.image"]);
});

test("a user who deletes every disk still publishes the empty library", async function (world) {
  const first = await syncedBrowser(world);
  await first.library.deleteFile(first.disk.id);
  const report = await world.librarySync(first.library, world.state).sync();
  assert.equal(report.pushed, true);
  assert.deepEqual(indexNames(world), []);
});

test("a user who ejects every floppy still publishes the empty workspace", async function (world) {
  const first = await syncedBrowser(world, "workspace");
  await first.library.unmountFile(first.disk.id);
  const report = await world.workspaceSync(first.library, world.state).sync();
  assert.equal(report.pushed, true);
  assert.deepEqual(await workspaceNames(world), []);
});

// ---- Layer 3: back up before replacing ----

function dailyName(world, pattern) {
  return Array.from(world.remote.files.keys()).filter(function (name) { return pattern.test(name); });
}

test("each publish keeps the replaced index, and the day's first one too", async function (world) {
  const first = await syncedBrowser(world);
  const sync = world.librarySync(first.library, world.state);
  await first.library.addFile("TWO.image", imageBytes(2));
  await sync.sync();
  await first.library.addFile("THREE.image", imageBytes(3));
  await sync.sync();
  assert.deepEqual(indexNames(world, "library.bak.json"), ["ONE.image", "TWO.image"]);
  const daily = dailyName(world, /^library\.\d{4}-\d\d-\d\d\.bak\.json$/);
  assert.equal(daily.length, 1);
  assert.deepEqual(indexNames(world, daily[0]), ["ONE.image"]);
});

test("each publish keeps the replaced workspace, and the day's first one too", async function (world) {
  const first = await syncedBrowser(world, "workspace");
  const sync = world.workspaceSync(first.library, world.state);
  const two = await first.library.addFile("TWO.image", imageBytes(2));
  await first.library.mountFile(two.id, 1);
  await sync.sync();
  await first.library.unmountFile(first.disk.id);
  await sync.sync();
  assert.deepEqual(await workspaceNames(world, "workspace.bak.pcemac"), ["ONE.image", "TWO.image"]);
  const daily = dailyName(world, /^workspace\.\d{4}-\d\d-\d\d\.bak\.pcemac$/);
  assert.equal(daily.length, 1);
  assert.deepEqual(await workspaceNames(world, daily[0]), ["ONE.image"]);
});

test("an empty index is never copied over a backup", async function (world) {
  const first = await syncedBrowser(world);
  const sync = world.librarySync(first.library, world.state);
  await first.library.deleteFile(first.disk.id);
  await sync.sync(); // the index is empty now; the backup has ONE
  await first.library.addFile("TWO.image", imageBytes(2));
  await sync.sync();
  assert.deepEqual(indexNames(world, "library.bak.json"), ["ONE.image"]);
});

test("an empty workspace is never copied over a backup", async function (world) {
  const first = await syncedBrowser(world, "workspace");
  const sync = world.workspaceSync(first.library, world.state);
  await first.library.unmountFile(first.disk.id);
  await sync.sync(); // the package is empty now; the backup has ONE
  await first.library.mountFile(first.disk.id, 1);
  await sync.sync();
  assert.deepEqual(await workspaceNames(world, "workspace.bak.pcemac"), ["ONE.image"]);
});

for (const scope of ["library", "workspace"]) {
  test("a failed backup publishes nothing (" + scope + ")", async function (world, options) {
    const first = await syncedBrowser(world, scope);
    const sync = (scope === "workspace" ? world.workspaceSync : world.librarySync)(first.library, world.state);
    const name = scope === "workspace" ? "workspace.pcemac" : "library.json";
    const before = world.remote.files.get(name).etag;
    const two = await first.library.addFile("TWO.image", imageBytes(2));
    await first.library.mountFile(two.id, 1);
    options.failPut = function (file) { return file.indexOf(".bak.") >= 0; };
    await assert.rejects(sync.sync(), /500/);
    assert.equal(world.remote.files.get(name).etag, before);
  });
}

// ---- Layer 4: cleanup does not trust an empty index ----

test("cleanup removes nothing when the remote index is blank", async function (world) {
  const first = await syncedBrowser(world);
  const wiped = index(world);
  wiped.library = [];
  world.remote.files.get("library.json").body = Buffer.from(JSON.stringify(wiped));
  const cleared = await openLibrary(createFakeIndexedDB());
  const blobs = dailyName(world, /^blobs\//);
  const report = await world.librarySync(cleared, world.state).collectGarbage({ minAgeMs: 0 });
  assert.equal(report.deleted, 0);
  assert.deepEqual(dailyName(world, /^blobs\//), blobs);
  assert.ok(first);
});

// ---- Layer 5: an entry only leaves the index with a deletion record ----

test("an entry lost without a deletion record is merged back, not removed", async function (world) {
  const first = await syncedBrowser(world);
  const two = await first.library.addFile("TWO.image", imageBytes(2));
  await world.librarySync(first.library, world.state).sync();
  first.db.stores.get("entries").delete(two.id);
  const reloaded = await openLibrary(first.db);
  await reloaded.addFile("THREE.image", imageBytes(3));
  await world.librarySync(reloaded, world.state).sync();
  assert.deepEqual(indexNames(world), ["ONE.image", "THREE.image", "TWO.image"]);
  assert.deepEqual(localNames(reloaded), ["ONE.image", "THREE.image", "TWO.image"]);
});

test("an entry that the merge cannot bring back stops the sync with its name", async function (world) {
  const first = await syncedBrowser(world);
  const forgetful = Object.assign({}, first.library, {
    getManifest: function () {
      return first.library.getManifest().then(function (manifest) {
        return Object.assign({}, manifest, {
          library: manifest.library.filter(function (entry) { return entry.name !== "ONE.image"; }),
        });
      });
    },
  });
  await first.library.addFile("TWO.image", imageBytes(2));
  const before = world.remote.files.get("library.json").etag;
  await assert.rejects(world.librarySync(forgetful, world.state).sync(), /ONE\.image/);
  assert.equal(world.remote.files.get("library.json").etag, before);
});

test("two disks with the same content and other names both survive a second browser", async function (world) {
  const a = await makeBrowser(context);
  await a.addFile("Blank.image", imageBytes(7));
  await a.addFile("Blank 2.image", imageBytes(7));
  await world.librarySync(a).sync();
  const b = await makeBrowser(context);
  const syncB = world.librarySync(b);
  await syncB.sync();
  await b.addFile("NEW.image", imageBytes(8));
  await syncB.sync();
  assert.deepEqual(indexNames(world), ["Blank 2.image", "Blank.image", "NEW.image"]);
  assert.deepEqual(localNames(b), ["Blank 2.image", "Blank.image", "NEW.image"]);
});

test("the same disk added in two browsers is kept once, and publishing still works", async function (world) {
  const a = await makeBrowser(context);
  await a.addFile("SAME.image", imageBytes(9));
  await world.librarySync(a).sync();
  const b = await makeBrowser(context);
  await b.addFile("SAME.image", imageBytes(9));
  const syncB = world.librarySync(b);
  await syncB.sync();
  assert.deepEqual(localNames(b), ["SAME.image"]);
  await b.addFile("NEW.image", imageBytes(8));
  const report = await syncB.sync();
  assert.equal(report.pushed, true);
  assert.deepEqual(indexNames(world), ["NEW.image", "SAME.image"]);
});

test("a redundant copy has all the content and history, the same folder and name", function () {
  const entry = function (extra) {
    return Object.assign({ name: "A.image", folderId: "root", sha256: "s2",
      revisions: [{ sha256: "s1" }, { sha256: "s2" }] }, extra);
  };
  const same = packageApi.isRedundantCopy;
  assert.equal(same(entry(), entry()), true);
  assert.equal(same(entry(), entry({ name: "a.IMAGE" })), true);
  assert.equal(same(entry(), entry({ revisions: [{ sha256: "s2" }] })), true);
  assert.equal(same(entry({ revisions: [{ sha256: "s2" }] }), entry()), false);
  assert.equal(same(entry(), entry({ name: "B.image" })), false);
  assert.equal(same(entry(), entry({ folderId: "games" })), false);
  assert.equal(same(entry(), entry({ sha256: "s1" })), false);
});

async function main() {
  const only = (process.argv.find(function (arg) { return arg.startsWith("--only="); }) || "").slice(7);
  let failed = 0;
  for (const item of tests) {
    if (only && item.name.indexOf(only) < 0) continue;
    const options = {};
    const world = await setup(options);
    try {
      await item.fn(world, options);
      console.log("ok   " + item.name);
    } catch (err) {
      failed++;
      console.log("FAIL " + item.name + "\n     " + String(err && err.message || err).split("\n").slice(0, process.env.FULL ? 12 : 1).join("\n     "));
    } finally {
      world.remote.server.close();
    }
  }
  if (failed) {
    console.log(failed + " remote library safety test(s) failed");
    process.exit(1);
  }
  console.log("remote library safety tests passed");
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});
