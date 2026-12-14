/* global __dirname, console, process, require */
"use strict";
// automation/mcp_server.js over stdio, as an MCP client talks to it. It uses a fake 128 KB
// ROM (the CPU loops; nothing is drawn), so it runs without the user's files.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const Fixture = require("../library/mac_volume_fixture.js");
const { createMcpSession } = require("../../automation/mcp_server.js");

const SERVER = path.join(__dirname, "..", "..", "automation", "mcp_server.js");
const FAKE_ROM = (function () {
  const b = Buffer.alloc(131072, 0xff);
  b.set([0x00, 0x01, 0xab, 0xcc, 0x00, 0x40, 0x00, 0x08, 0x60, 0xfe], 0);
  return b;
})();

// Talks to the real server over stdio, like an MCP client would.
function client(args) {
  const child = spawn(process.execPath, [SERVER].concat(args || []), { stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  const waiting = new Map();
  let nextId = 1;
  child.stdout.on("data", function (chunk) {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      const msg = JSON.parse(line);
      if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  const c = {
    request: function (method, params) {
      const id = nextId++;
      return new Promise(function (resolve, reject) {
        const timer = setTimeout(function () { reject(new Error("timeout waiting for " + method)); }, 60000);
        waiting.set(id, function (m) { clearTimeout(timer); resolve(m); });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: id, method: method, params: params }) + "\n");
      });
    },
    notify: function (method) { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: method }) + "\n"); },
    call: function (domain, action, args) { return c.request("tools/call", { name: "call_automation", arguments: { domain: domain, action: action, args: args } }); },
    close: function () { child.stdin.end(); return new Promise(function (r) { child.on("exit", r); }); },
  };
  return c;
}

(async function main() {
  // Without a ROM the session starts unbooted (it does not fail), and says so.
  const noRom = await createMcpSession({ cwd: os.tmpdir(), rom: path.join(os.tmpdir(), "no-such-rom.rom") });
  assert.deepEqual(noRom.api.system.getState().booted, false);
  noRom.dispose();

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-mcp-"));
  fs.writeFileSync(path.join(work, "fake.rom"), FAKE_ROM);
  const c = client(["--cwd", work, "--rom", path.join(work, "fake.rom")]);
  try {
    // Before initialize, calls are refused.
    const early = await c.request("tools/list");
    assert.equal(early.error.code, -32002);
    const bad = await c.request("initialize", { protocolVersion: "1999-01-01" });
    assert.equal(bad.error.code, -32602);
    const init = await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } });
    assert.equal(init.result.serverInfo.name, "pce_MAC MCP");
    assert.match(init.result.instructions, /Macintosh Plus/);
    c.notify("notifications/initialized");
    const list = await c.request("tools/list");
    assert.deepEqual(list.result.tools.map(function (t) { return t.name; }), ["get_capabilities", "get_system_state", "call_automation"]);

    const caps = (await c.request("tools/call", { name: "get_capabilities", arguments: {} })).result;
    assert.equal(caps.isError, false);
    assert.equal(caps.structuredContent.result.machine, "Macintosh Plus");
    assert.ok(caps.structuredContent.result.actions.media.indexOf("mountFloppy") >= 0);

    // The server booted the machine with --rom; time advances only when asked.
    const before = (await c.request("tools/call", { name: "get_system_state", arguments: {} })).result.structuredContent.result;
    assert.deepEqual([before.booted, before.rom, before.clock], [true, "fake", 0]);
    const run = (await c.call("system", "run", { seconds: 1 })).result.structuredContent.result;
    assert.ok(run.state.seconds >= 1 && run.state.seconds < 1.001, "seconds " + run.state.seconds);

    // Screenshot: an image block plus a description; the file goes where asked.
    const shot = (await c.call("artifacts", "captureScreenshot", {})).result;
    assert.equal(shot.content[0].type, "image");
    assert.equal(shot.content[0].mimeType, "image/png");
    assert.equal(Buffer.from(shot.content[0].data, "base64")[1], 0x50);
    const file = (await c.call("artifacts", "captureScreenshot", { out: "shot.png" })).result;
    assert.ok(fs.existsSync(path.join(work, "shot.png")));
    assert.equal(file.structuredContent.result.width, 512);

    // Media by path, results as base64.
    fs.writeFileSync(path.join(work, "t.img"), Fixture.hfsImage({ files: [{ name: "Note", data: Array.from(Buffer.from("from mcp")) }] }));
    const mount = (await c.call("media", "mountFloppy", { drive: "internal", path: "t.img" })).result;
    assert.equal(mount.isError, false);
    const read = (await c.call("media", "readFile", { path: "Note" })).result.structuredContent.result;
    assert.equal(Buffer.from(read.bytes.base64, "base64").toString(), "from mcp");

    // Errors: tool errors carry isError and a code, protocol errors carry codes.
    const missing = (await c.call("media", "readFile", { path: "Nope" })).result;
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.error.code, "not_found");
    const busy = (await c.call("media", "ejectFloppy", { drive: "internal" })).result;
    assert.equal(busy.structuredContent.error.code, "drive_in_use", "the Mac ejects its floppies itself");
    const unknown = await c.call("media", "explode", {});
    assert.equal(unknown.error.code, -32602);
    assert.ok(unknown.error.data.actions.indexOf("mountFloppy") >= 0, "the error lists the valid actions");
    const domain = await c.call("hostfs", "list", {});
    assert.equal(domain.error.code, -32602);

    // Paths cannot leave the working directory.
    const escape = (await c.call("media", "mountFloppy", { drive: "external", path: "../../etc/passwd" })).result;
    assert.equal(escape.isError, true);
    assert.equal(escape.structuredContent.error.code, "path_denied");
    const escapeOut = (await c.call("artifacts", "captureScreenshot", { out: "/tmp/outside.png" })).result;
    assert.equal(escapeOut.structuredContent.error.code, "path_denied");
    fs.symlinkSync("/etc", path.join(work, "link"));
    const viaLink = (await c.call("media", "mountFloppy", { drive: "external", path: "link/hostname" })).result;
    assert.equal(viaLink.structuredContent.error.code, "path_denied", "a symlink does not lead out");

    // Calls queued back to back run one at a time and keep their order.
    const [r1, r2] = await Promise.all([c.call("system", "run", { frames: 5 }), c.call("system", "getState", {})]);
    assert.equal(r1.result.isError, false);
    assert.equal(r2.result.isError, false);
    assert.equal((await c.request("ping")).result && true, true);
  } finally {
    await c.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
  // The end of the input: the calls that wait are answered before the server stops.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-mcp-end-"));
    fs.writeFileSync(path.join(dir, "fake.rom"), FAKE_ROM);
    const child = spawn(process.execPath, [SERVER, "--cwd", dir, "--rom", path.join(dir, "fake.rom")], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", function (chunk) { out += chunk; });
    const done = new Promise(function (r) { child.on("close", r); });
    child.stdin.end([
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "call_automation", arguments: { domain: "system", action: "boot", args: {} } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "call_automation", arguments: { domain: "artifacts", action: "captureScreenshot", args: {} } } },
    ].map(function (m) { return JSON.stringify(m) + "\n"; }).join(""));
    await done;
    fs.rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(out.trim().split("\n").map(function (line) { return JSON.parse(line).id; }), [1, 2, 3]);
  }
  console.log("mcp.test.js passed");
})().catch(function (err) { console.error(err); process.exit(1); });
