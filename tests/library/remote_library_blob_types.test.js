/* global console, process, require */

// A blob is stored as `blobs/<sha>.<type>`, the type being the entry's extension. When an
// entry changes type (renamed from .img to .image), its older revisions keep their bytes, and
// the manifest names them with the new type: `<sha>.image`, while the first uploader stored
// `<sha>.img`. A third browser must still be able to pull them (the hash decides).
const assert = require("node:assert/strict");
const { loadContext, startServer, makeBrowser } = require("./remote_test_support.js");

function imageBytes(seed) {
  const bytes = new Uint8Array(64);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (seed * 31 + i) & 255;
  return bytes;
}

async function main() {
  const context = loadContext();
  const api = context.window.PCE_MACRemoteWorkspace;
  const remote = await startServer();
  try {
    const client = api.createClient({ url: remote.url, user: "leo", password: "secret" });
    await client.connect();
    const makeSync = function (library) {
      return context.window.PCE_MACRemoteLibrary.createSync({ client: client, library: library, state: {} });
    };
    const first = await makeBrowser(context);
    const second = await makeBrowser(context);
    const third = await makeBrowser(context);

    // The first browser publishes a raw image: blobs/<sha>.img.
    const syncFirst = makeSync(first);
    await syncFirst.prepare();
    await first.addFile("Games.img", imageBytes(1));
    await syncFirst.sync();
    const imgBlobs = Array.from(remote.files.keys()).filter(function (name) { return name.endsWith(".img"); });
    assert.equal(imgBlobs.length, 1);

    // The second browser pulls it, renames it to a DiskCopy name with new bytes, and syncs.
    const syncSecond = makeSync(second);
    await syncSecond.sync();
    const entry = second.listAllFiles()[0];
    await second.replaceFile(entry.id, "Games.image", imageBytes(2));
    await syncSecond.sync();

    // The manifest names the first revision as .image, which the remote only has as .img.
    const manifest = JSON.parse(remote.files.get("library.json").body.toString());
    const paths = manifest.library[0].revisions.map(function (revision) { return revision.path; });
    assert.ok(paths.some(function (p) { return p.endsWith(".image") && !remote.files.has(p) && remote.files.has(p.replace(/\.image$/, ".img")); }),
      "a revision named .image that the remote stores as .img: " + paths.join(", "));

    // A third browser pulls everything, the old revision included.
    const report = await makeSync(third).sync();
    assert.equal(report.pulled, true);
    const pulled = third.listAllFiles();
    assert.equal(pulled.map(function (f) { return f.name; }).join(","), "Games.image");
    assert.equal(third.listRevisions(pulled[0].id).length, 2);
    console.log("remote_library_blob_types.test.js passed");
  } finally {
    remote.server.close();
  }
  process.exit(0);
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
