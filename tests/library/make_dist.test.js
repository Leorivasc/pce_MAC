/* global __dirname, console, process, require */
// scripts/make-dist.sh: the static site in dist/. The script is run on a small copy of the
// project (fake core files, the real web/ folder) in a temporary directory, so the real
// build/out/ and dist/ are never touched and no compiler is needed. Needs bash (Linux or
// WSL, like the build).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..", "..");
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}

// A copy of what make-dist.sh reads: scripts, web/, core/mac_config.js, COPYING,
// NOTICE.md, and (unless withoutCore) two fake core files.
function project(options) {
  const o = options || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-dist-"));
  fs.mkdirSync(path.join(dir, "scripts"));
  for (const f of ["make-dist.sh", "dist.htaccess"]) fs.copyFileSync(path.join(ROOT, "scripts", f), path.join(dir, "scripts", f));
  copyDir(path.join(ROOT, "web"), path.join(dir, "web"));
  fs.mkdirSync(path.join(dir, "core"));
  fs.copyFileSync(path.join(ROOT, "core", "mac_config.js"), path.join(dir, "core", "mac_config.js"));
  for (const f of ["COPYING", "NOTICE.md"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  if (!o.withoutCore) {
    fs.mkdirSync(path.join(dir, "build", "out"), { recursive: true });
    fs.writeFileSync(path.join(dir, "build", "out", "pce_mac_core.js"), "/* fake core */\n");
    fs.writeFileSync(path.join(dir, "build", "out", "pce_mac_core.wasm"), Buffer.from([0, 0x61, 0x73, 0x6d]));
  }
  // The user's files never belong in the site, even when the project has them.
  fs.mkdirSync(path.join(dir, "roms", "user"), { recursive: true });
  fs.writeFileSync(path.join(dir, "roms", "user", "macplus.rom"), Buffer.alloc(16));
  return dir;
}

function run(dir) {
  return spawnSync("bash", [path.join(dir, "scripts", "make-dist.sh")], {
    env: { PATH: process.env.PATH, HOME: os.homedir() }, encoding: "utf8",
  });
}

function files(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p).split(path.sep).join("/"));
    }
  })(dir);
  return out.sort();
}

test("dist/ has the page, the core, the configuration builder, the notices and the redirect", function () {
  const dir = project();
  const r = run(dir);

  assert.equal(r.status, 0, r.stderr);
  const dist = path.join(dir, "dist");
  const list = files(dist);
  ["index.html", ".htaccess", "COPYING", "NOTICE.md", "core/mac_config.js", "build/out/pce_mac_core.js",
    "build/out/pce_mac_core.wasm", "web/index.html", "web/emulator_worker.js", "web/style.css"]
    .forEach(function (f) { assert.ok(list.indexOf(f) >= 0, "missing " + f); });
  assert.match(fs.readFileSync(path.join(dist, "index.html"), "utf8"), /url=web\/index\.html/);
  assert.match(fs.readFileSync(path.join(dist, ".htaccess"), "utf8"), /AddType application\/wasm \.wasm/);
  assert.deepEqual(list.filter(function (f) { return /^(roms|tests|automation|third_party|reference|implementation)\//.test(f); }), [],
    "only what the page needs");
  assert.match(r.stdout, /dist\/ ready/);
});

test("every file the page and the worker load is in dist/ (relative paths, as on a subpath)", function () {
  const dir = project();
  assert.equal(run(dir).status, 0);
  const dist = path.join(dir, "dist");
  const html = fs.readFileSync(path.join(dist, "web", "index.html"), "utf8");
  const refs = [];
  html.replace(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g, function (m, ref) { if (!/^data:/.test(ref)) refs.push(ref); return m; });
  const worker = fs.readFileSync(path.join(dist, "web", "emulator_worker.js"), "utf8");
  const imports = /importScripts\(([\s\S]*?)\);/.exec(worker)[1].match(/"([^"]+)"/g).map(function (s) { return s.slice(1, -1); });

  assert.ok(refs.length > 10, "the page has its scripts and styles: " + refs.length);
  refs.concat(imports).forEach(function (ref) {
    assert.ok(!/^(\/|https?:)/.test(ref), "a relative path: " + ref);
    assert.ok(fs.existsSync(path.join(dist, "web", ref.split("?")[0])), "in dist/: " + ref);
  });
  assert.ok(imports.indexOf("../build/out/pce_mac_core.js") >= 0 && imports.indexOf("../core/mac_config.js") >= 0);
});

test("without the core it stops with a message and makes no dist/", function () {
  const dir = project({ withoutCore: true });
  const r = run(dir);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /build\/out\/pce_mac_core\.js is missing: run scripts\/build-core\.sh first/);
  assert.equal(fs.existsSync(path.join(dir, "dist")), false);
});

test("a ROM or a disk image inside the site stops it, and the partial dist/ is removed", function () {
  const dir = project();
  fs.writeFileSync(path.join(dir, "web", "assets", "macplus.rom"), Buffer.alloc(16));
  fs.writeFileSync(path.join(dir, "web", "System Tools.image"), Buffer.alloc(16));
  const r = run(dir);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /must not hold ROMs or disk images/);
  assert.match(r.stderr, /web\/assets\/macplus\.rom/);
  assert.match(r.stderr, /web\/System Tools\.image/);
  assert.equal(fs.existsSync(path.join(dir, "dist")), false);
});

test("PCE_MAC_DIST_DIR chooses another output folder; an old dist/ there is replaced", function () {
  const dir = project();
  const out = path.join(dir, "elsewhere");
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "old.txt"), "old");
  const r = spawnSync("bash", [path.join(dir, "scripts", "make-dist.sh")], {
    env: { PATH: process.env.PATH, HOME: os.homedir(), PCE_MAC_DIST_DIR: out }, encoding: "utf8",
  });

  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(out, "old.txt")), false);
  assert.equal(fs.existsSync(path.join(out, "web", "index.html")), true);
  assert.equal(fs.existsSync(path.join(dir, "dist")), false);
});

(async function main() {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("make_dist.test.js passed (" + tests.length + " tests)");
})();
