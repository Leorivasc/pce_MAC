/* global __dirname, console, process, require */
// scripts/serve.js: the development server. It serves only what the page needs and
// never the user's ROM or System disks.

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { start, isAllowed } = require(path.join(__dirname, "..", "..", "scripts", "serve.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function get(port, urlPath) {
  return new Promise(function (resolve, reject) {
    http.get({ host: "127.0.0.1", port: port, path: urlPath }, function (res) {
      const chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); });
    }).on("error", reject);
  });
}

async function withServer(fn) {
  const server = await start(0);
  try { await fn(server.address().port); } finally { server.close(); }
}

test("the page, the configuration script and the build output are allowed", function () {
  assert.deepEqual(
    ["/web/index.html", "/web/js/core/mac_app.js", "/core/mac_config.js", "/build/out/pce_mac_core.wasm"].map(isAllowed),
    [true, true, true, true]);
});

test("the user's ROM and disks, the reference folder and other files are not allowed", function () {
  assert.deepEqual(
    ["/roms/user/macplus.rom", "/roms/", "/reference/web/index.html", "/core/mac_glue.c", "/scripts/serve.js", "/webx/a.js"].map(isAllowed),
    [false, false, false, false, false, false]);
});

test("the root redirects to the page", async function () {
  await withServer(async function (port) {
    const r = await get(port, "/");
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, "/web/index.html");
  });
});

test("an allowed file is served with its type, no caching and the isolation headers", async function () {
  await withServer(async function (port) {
    const r = await get(port, "/core/mac_config.js");
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["cross-origin-opener-policy"], "same-origin");
    assert.equal(r.headers["cross-origin-embedder-policy"], "require-corp");
    assert.match(r.body.toString(), /PCE_MACConfig/);
  });
});

test("a ROM in roms/user/ gives 404, and so does a path that climbs out of an allowed folder", async function () {
  await withServer(async function (port) {
    assert.equal((await get(port, "/roms/user/macplus.rom")).status, 404);
    assert.equal((await get(port, "/web/../roms/user/macplus.rom")).status, 404);
    assert.equal((await get(port, "/web/%2e%2e/roms/user/macplus.rom")).status, 404);
  });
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
  console.log("serve.test.js passed (" + passed + " tests)");
})();
