"use strict";
// Tests of web/index.html in a real (headless) Chrome.
//
// Usage:  node tests/browser/browser.test.js [--only=text]
// Requirements: scripts/build-core.sh already run and Chrome/Chromium installed
// (or CHROME=/path/to/browser). It starts its own server on a free port.
//
// The page exposes the machine as window.PCE_MAC_APP (the proxy from
// js/core/app_proxy.js). The video is drawn on the worker's OffscreenCanvas and
// cannot be read from the main thread, so tests read it with
// PCE_MAC_APP.captureScreenshot().
//
// There is no free Mac ROM. Tests marked "needs the ROM" / "needs the System disk" give
// the page the user's files from roms/user/ through the file pickers (as a user does)
// and print NOT RUN without them. The other tests use a fake 128 KB ROM with an unknown
// checksum: the page accepts it and the CPU runs a loop forever, so nothing is drawn.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { start } = require("../../scripts/serve.js");
const { launch } = require("./cdp.js");
const H = require("../core/harness.js");

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

let base = "";
let chrome = null;

// The 68000 reads its first stack pointer (the 4 checksum bytes: 0001ABCC, even) and its
// first PC (0x400008: the ROM) from the ROM; at 0x400008 "BRA.S *" loops forever.
const FAKE_ROM = (function () {
  const b = Buffer.alloc(131072, 0xff);
  b.set([0x00, 0x01, 0xab, 0xcc, 0x00, 0x40, 0x00, 0x08, 0x60, 0xfe], 0);
  return b;
})();

function romBytes() { return fs.readFileSync(H.ROM_FILE); }
function systemDisk() { return fs.readFileSync(H.SYSTEM_DISK); }

// In-page helpers: screenshots and comparisons without moving the whole buffer out.
const PAGE_HELPERS = `
  window.__shot = async function () { window.__last = await PCE_MAC_APP.captureScreenshot(); return [window.__last.width, window.__last.height]; };
  window.__dark = function (x0, y0, x1, y1) {
    const s = window.__last; let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (s.rgb[(y * s.width + x) * 3] < 128) n++;
    return n / ((x1 - x0) * (y1 - y0));
  };
  window.__click = function (id) { document.getElementById(id).click(); return true; };
  window.__select = function (id, value) { var s = document.getElementById(id); s.value = value; s.dispatchEvent(new Event('change')); return true; };
  window.__u16 = async function (addr) { const b = await PCE_MAC_APP.readMemory(addr, 2); return (b[0] << 8) | b[1]; };
  window.__u32 = async function (addr) { const b = await PCE_MAC_APP.readMemory(addr, 4); return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; };
  true;
`;

// Pages open with the CRT filter off ("?crt=0") unless a test asks for it. Headless
// Chrome renders WebGL in software, where a CRT-filtered frame costs more than
// emulating it.
// Pages a test leaves open (because it failed) are closed by the runner, so that their
// storage does not leak into the next test.
const openPages = new Set();

async function openPage(query) {
  const page = await chrome.openPage(base + "/web/index.html" + (query === undefined ? "?crt=0" : query));
  openPages.add(page);
  const close = page.close;
  page.close = function (keepData) { openPages.delete(page); return close(keepData); };
  await page.waitFor("window.PCE_MAC_APP && document.readyState === 'complete'", 20000, "page loaded");
  await page.waitFor("PCE_MAC_APP.ready.then(function () { return true; })", 30000, "worker ready");
  await page.evaluate(PAGE_HELPERS);
  return page;
}

function pickFile(inputId, bytes, name) {
  return "(function(){var b=Uint8Array.from(atob('" + Buffer.from(bytes).toString("base64") + "'),function(c){return c.charCodeAt(0);});" +
    "var dt=new DataTransfer();dt.items.add(new File([b]," + JSON.stringify(name) + "));var i=document.getElementById('" + inputId + "');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()";
}

// Gives the page a ROM through the ROM file picker and waits for the machine to run.
async function loadRom(page, bytes, name) {
  await page.evaluate(pickFile("romInput", bytes, name || "Mac Plus.rom"));
  await page.waitFor("PCE_MAC_APP.isRunning()", 30000, "machine running");
}

async function insertFloppy(page, bytes, name) {
  await page.evaluate(pickFile("disk1", bytes, name));
  await page.waitFor("PCE_MAC_APP.hasMountedFloppy(0)", 15000, "floppy inserted");
}

// Turbo until the condition is true, then back to real time.
async function turboUntil(page, expression, label) {
  await page.evaluate("__click('btnTurbo')");
  try {
    await page.waitFor(expression, 60000, label);
  } finally {
    await page.evaluate("__click('btnTurbo')");
  }
}

const QUESTION_MARK = "(async function(){ await __shot(); return Math.abs(__dark(0,0,200,342) - 0.5) < 0.02 && __dark(236,150,276,190) < 0.45; })()";
const FINDER = "(async function(){ await __shot(); return __dark(0,1,512,19) < 0.2 && __dark(0,1,512,19) > 0.02 && Math.abs(__dark(0,40,400,300) - 0.5) < 0.02; })()";

// The Finder draws its desktop (~frame 750) before it is ready for input: when it starts
// it empties the event queue, and keys typed before that are lost. Like the core tests,
// wait for frame 1300 too (the floppy goes in a moment after the ROM, near frame 0).
async function bootToFinder(page) {
  await loadRom(page, romBytes());
  await insertFloppy(page, systemDisk(), "System Tools.image");
  await turboUntil(page, "PCE_MAC_APP.getCounters().then(function (c) { return c.frames >= 1300 && " + FINDER + "; })", "the Finder");
}

async function noPageErrors(page) {
  const bad = page.console.filter(function (l) { return /EXCEPTION|error:/i.test(l); });
  assert.deepEqual(bad, [], "errors in the console");
}

async function lockPointer(page) {
  const box = await page.evaluate("(function(){var r=document.getElementById('screen').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  await page.mouse("mouseMoved", box.x, box.y);
  await page.mouse("mousePressed", box.x, box.y, "left");
  await page.mouse("mouseReleased", box.x, box.y, "left");
  await page.waitFor("document.pointerLockElement === document.getElementById('screen')", 5000, "pointer captured");
  return box;
}

// Presses keys like a person: each event some frames apart, released in reverse order.
async function chord(page, keys) {
  for (const k of keys) { await page.key("rawKeyDown", k.code, k.key, k.vk); await page.sleep(100); }
  for (const k of keys.slice().reverse()) { await page.key("keyUp", k.code, k.key, k.vk); await page.sleep(100); }
}
const COMMAND = { code: "AltLeft", key: "Alt", vk: 18 };

// ---- without a ROM, and with a fake ROM ----

test("without a ROM the page explains that the user's ROM is needed, and nothing runs", async function () {
  const page = await openPage();
  await page.waitFor("!document.getElementById('romNotice').hidden", 10000, "ROM notice");
  const ui = await page.evaluate(`({
    title: document.getElementById('romNoticeTitle').textContent,
    message: document.getElementById('romNoticeMessage').textContent,
    romName: document.getElementById('romName').textContent,
    led: document.getElementById('romStatus').classList.contains('loaded'),
    startDisabled: document.getElementById('btnStart').disabled,
    resetDisabled: document.getElementById('btnReset').disabled,
    ready: PCE_MAC_APP.isReady(), running: PCE_MAC_APP.isRunning(),
    hint: document.querySelector('.romNoticeHint').textContent.replace(/\\s+/g, ' '),
  })`);
  assert.equal(ui.title, "Macintosh ROM required");
  assert.equal(ui.message, "Load a Mac Plus or Mac 512Ke ROM image (128 KB) to start the emulator.");
  assert.match(ui.hint, /Apple's copyright/);
  assert.equal(ui.romName, "No ROM");
  assert.deepEqual([ui.led, ui.startDisabled, ui.resetDisabled, ui.ready, ui.running], [false, true, true, false, false]);
  await noPageErrors(page);
  await page.close();
});

test("the interface is in English, titled pce_MAC, with the RAM list in the top bar", async function () {
  const page = await openPage();
  const ui = await page.evaluate(`({
    title: document.title, lang: document.documentElement.lang,
    ram: Array.from(document.querySelectorAll('#ramSelect option')).map(function (o) { return o.value + '=' + o.textContent; }),
    ramValue: document.getElementById('ramSelect').value,
    inTopBar: !!document.querySelector('.topbar .controlsPrimary #ramSelect'),
    text: document.body.innerText,
  })`);
  assert.equal(ui.title, "pce_MAC");
  assert.equal(ui.lang, "en");
  assert.deepEqual(ui.ram, ["1024=1 MB", "2048=2 MB", "2560=2.5 MB", "4096=4 MB"]);
  assert.equal(ui.ramValue, "4096");
  assert.equal(ui.inTopBar, true);
  assert.ok(!/\b(Iniciar|Pausa|Reiniciar|Velocidad|Guardar|Montar|Memoria)\b/.test(ui.text), "unexpected non-English text");
  assert.ok(!/\b(Atari|TOS|EmuTOS|PCE_ST)\b/i.test(ui.text), "unexpected reference to the Atari ST");
  await page.close();
});

test("layout: the screen fills the page with the Mac's square pixels; the ROM notice covers the page", async function () {
  const page = await openPage();
  await page.waitFor("!document.getElementById('romNotice').hidden", 10000, "ROM notice");
  const box = await page.evaluate(`(function () {
    var c = document.getElementById('screen').getBoundingClientRect();
    var n = getComputedStyle(document.getElementById('romNotice'));
    var input = document.getElementById('romInput').getBoundingClientRect();
    return { w: c.width, h: c.height, noticePosition: n.position, inputWidth: input.width, winH: window.innerHeight };
  })()`);
  assert.ok(box.w > 900, "the screen is large in a 1200 x 900 window: " + box.w);
  assert.ok(Math.abs(box.w / box.h - 512 / 342) < 0.01, "aspect " + (box.w / box.h));
  assert.ok(box.h < box.winH, "the screen fits in the window");
  assert.equal(box.noticePosition, "fixed");
  assert.equal(box.inputWidth, 0, "the file inputs are hidden behind their buttons");
  await page.close();
});

test("a file of the wrong size is refused with a clear message and is not kept", async function () {
  const page = await openPage();
  await page.evaluate(pickFile("romInput", Buffer.alloc(65536), "mac128k.rom"));
  await page.waitFor("/65536 bytes/.test(document.getElementById('romNoticeMessage').textContent)", 10000, "refusal message");
  const ui = await page.evaluate(`(async function () { return {
    message: document.getElementById('romNoticeMessage').textContent,
    visible: !document.getElementById('romNotice').hidden,
    stored: (await PCE_MACRomLibrary.create().list()).length,
    ready: PCE_MAC_APP.isReady(),
  }; })()`);
  assert.equal(ui.message, "mac128k.rom: A Mac Plus ROM is 128 KB (131072 bytes); this file has 65536 bytes.");
  assert.deepEqual([ui.visible, ui.stored, ui.ready], [true, 0, false]);
  await page.close();
});

test("a 128 KB ROM starts the machine, is kept in the browser and is used again after a reload", async function () {
  let page = await openPage();
  await loadRom(page, FAKE_ROM, "My ROM.rom");
  const first = await page.evaluate(`({
    name: document.getElementById('romName').textContent,
    led: document.getElementById('romStatus').classList.contains('loaded'),
    notice: document.getElementById('romNotice').hidden,
    choices: Array.from(document.querySelectorAll('#romSelect option')).map(function (o) { return o.value; }),
  })`);
  assert.deepEqual(first, { name: "My ROM", led: true, notice: true, choices: ["", "My ROM"] });
  await page.close(true);
  page = await openPage();
  await page.waitFor("PCE_MAC_APP.isRunning()", 30000, "the machine starts by itself");
  assert.equal(await page.evaluate("document.getElementById('romName').textContent"), "My ROM");
  assert.equal(await page.evaluate("document.getElementById('romNotice').hidden"), true);
  await page.close();
});

test("the remove button takes the ROM out of the browser", async function () {
  let page = await openPage();
  await loadRom(page, FAKE_ROM, "Old.rom");
  await page.evaluate("__click('btnControlsCollapse'); __click('btnRemoveRom')");
  await page.waitFor("PCE_MACRomLibrary.create().list().then(function (l) { return l.length === 0; })", 10000, "ROM removed");
  await page.close(true);
  page = await openPage();
  await page.waitFor("!document.getElementById('romNotice').hidden", 10000, "the ROM notice again");
  await page.close();
});

test("the pause button stops the clock and resuming restarts it", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("__click('btnStart')");
  await page.waitFor("PCE_MAC_APP.isRunning() === false", 5000, "paused");
  await page.sleep(600);
  const c1 = await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){return c.clock;})");
  await page.sleep(600);
  const c2 = await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){return c.clock;})");
  assert.equal(c1, c2, "the clock does not advance while paused");
  await page.evaluate("__click('btnStart')");
  await page.waitFor("PCE_MAC_APP.isRunning() === true", 5000, "resumes");
  await page.sleep(600);
  const c3 = await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){return c.clock;})");
  assert.ok(c3 > c2, "the clock advances after resuming");
  await page.close();
});

test("turbo runs faster than real time and goes back to real time", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("__click('btnTurbo')");
  assert.equal(await page.evaluate("PCE_MAC_APP.getTurbo()"), true);
  await page.sleep(1500);
  const turbo = await page.evaluate("PCE_MAC_APP.getStats().speed");
  await page.evaluate("__click('btnTurbo')");
  await page.sleep(2500);
  const back = await page.evaluate("PCE_MAC_APP.getStats().speed");
  assert.ok(turbo > 2, "turbo speed " + turbo);
  assert.ok(back > 0.9 && back < 1.1, "back to real time: " + back);
  await page.close();
});

test("the CRT filter is off at first (sharp picture); its button turns it on with WebGL2 and the choice is remembered", async function () {
  let page = await openPage("");
  await loadRom(page, FAKE_ROM);
  const before = await page.evaluate("({ crt: PCE_MAC_APP.getCrtEnabled(), backend: PCE_MAC_APP.getRendererBackend(), pressed: document.getElementById('btnCrt').getAttribute('aria-pressed') })");
  assert.deepEqual(before, { crt: false, backend: "webgl2", pressed: "false" });
  await page.evaluate("__click('btnCrt')");
  assert.equal(await page.evaluate("PCE_MAC_APP.getCrtEnabled()"), true);
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_crt_enabled')"), "true");
  await page.close(true);
  page = await openPage("");
  assert.equal(await page.evaluate("PCE_MAC_APP.getCrtEnabled()"), true);
  await page.evaluate("__click('btnCrt')");
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_crt_enabled')"), "false");
  await noPageErrors(page);
  await page.close();
});

test("the RAM list restarts the machine with the chosen memory and remembers it", async function () {
  let page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.waitFor("PCE_MAC_APP.getCounters().then(function(c){return c.clock > 7833600;})", 10000, "one emulated second");
  const clockBefore = await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){return c.clock;})");
  await page.evaluate("__select('ramSelect', '1024')");
  await page.waitFor("PCE_MAC_APP.getConfig().ramKB === 1024 && PCE_MAC_APP.isRunning()", 20000, "restarted with 1 MB");
  const clockAfter = await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){return c.clock;})");
  assert.ok(clockAfter < clockBefore, "a new machine: the clock started again (" + clockBefore + " -> " + clockAfter + ")");
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_ram_kb')"), "1024");
  await page.close(true);
  page = await openPage();
  await page.waitFor("PCE_MAC_APP.isRunning()", 30000, "running");
  assert.deepEqual(await page.evaluate("[document.getElementById('ramSelect').value, PCE_MAC_APP.getConfig().ramKB]"), ["1024", 1024]);
  await page.close();
});

test("an image the Mac cannot use is refused with a message; the drive stays empty", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate(pickFile("disk1", Buffer.alloc(1000), "small.img"));
  try {
    await page.waitFor("/cannot use small.img/.test(document.getElementById('statusLine').textContent)", 10000, "refusal");
  } catch (err) {
    throw new Error(err.message + "; status line: " + await page.evaluate("document.getElementById('statusLine').textContent") +
      "; console: " + page.console.join(" / "));
  }
  assert.equal(await page.evaluate("PCE_MAC_APP.hasMountedFloppy(0)"), false);
  assert.equal(await page.evaluate("document.getElementById('btnSaveFloppy').disabled"), true);
  await page.close();
});

// ---- the real ROM ----

test("the Mac Plus ROM runs in real time (~60 fps, 1.0x), with audio at 22 255 Hz, to the question mark", async function () {
  const page = await openPage();
  await loadRom(page, romBytes());
  await page.waitFor("PCE_MAC_APP.getStats()", 15000, "statistics");
  await page.sleep(3500);
  const st = await page.evaluate("({ state: PCE_MAC_APP.getState(), stats: PCE_MAC_APP.getStats(), audio: PCE_MAC_APP.getAudioStatus(), status: document.getElementById('statusLine').textContent })");
  assert.equal(st.state.running, true);
  assert.deepEqual(st.state.video, { width: 512, height: 342 });
  assert.ok(st.stats.speed > 0.9 && st.stats.speed < 1.1, "speed " + st.stats.speed);
  assert.ok(st.stats.fps > 54 && st.stats.fps < 66, "fps " + st.stats.fps);
  assert.equal(st.audio.contextState, "running");
  assert.equal(st.audio.sampleRate, 22255);
  assert.ok(st.audio.underruns <= 8, "audio underruns " + st.audio.underruns);   // allows for a loaded machine
  assert.match(st.status, /512x342/);
  await page.waitFor(QUESTION_MARK, 20000, "the question-mark floppy");
  await noPageErrors(page);
  await page.close();
}, "rom");

test("the RAM chosen in the list is the memory the Mac finds (MemTop)", async function () {
  const page = await openPage();
  await loadRom(page, romBytes());
  await page.evaluate("__select('ramSelect', '2048')");
  await page.waitFor("PCE_MAC_APP.getConfig().ramKB === 2048 && PCE_MAC_APP.isRunning()", 20000, "restarted");
  await turboUntil(page, QUESTION_MARK, "the question mark");
  assert.equal(await page.evaluate("__u32(0x108)"), 2048 * 1024);
  await page.close();
}, "rom");

test("a System floppy from the file picker boots to the Finder; Save returns the image", async function () {
  const page = await openPage();
  await bootToFinder(page);
  const info = await page.evaluate("PCE_MAC_APP.getFloppyInfo(0)");
  assert.equal(info.name, "System Tools.image");
  assert.equal(await page.evaluate("document.getElementById('btnSaveFloppy').disabled"), false);
  const size = await page.evaluate("PCE_MAC_APP.flushFloppy(0).then(function (f) { return f.bytes.length; })");
  assert.equal(size, systemDisk().length);
  await noPageErrors(page);
  await page.close();
}, "disk");

test("the real keyboard (Chrome events) reaches the Finder: Command-A and Command-O open two windows", async function () {
  const page = await openPage();
  await bootToFinder(page);
  await page.evaluate("document.getElementById('screen').focus(); true");
  await chord(page, [COMMAND, { code: "KeyA", key: "a", vk: 65 }]);
  await page.sleep(500);
  await chord(page, [COMMAND, { code: "KeyO", key: "o", vk: 79 }]);
  await page.waitFor("(async function(){ await __shot(); return __dark(0,20,512,342) < 0.3; })()", 15000, "two white windows");
  await page.close();
}, "disk");

test("clicking the screen captures the mouse, and moving it moves the Mac's cursor", async function () {
  const page = await openPage();
  await bootToFinder(page);
  const box = await lockPointer(page);
  await page.waitFor("document.getElementById('btnMouse').classList.contains('active')", 5000, "the mouse button shows the capture");
  const x0 = await page.evaluate("__u16(0x832)");   // low-memory global Mouse: y at 0x830, x at 0x832
  for (let i = 0; i < 10; i++) {
    await page.mouse("mouseMoved", box.x + 4 * (i + 1), box.y);
    await page.sleep(40);
  }
  await page.waitFor("__u16(0x832).then(function (x) { return x > " + x0 + " + 10; })", 5000, "the cursor moved right");
  await page.close();
}, "disk");

test("the Mac's own eject (Command-E) is shown, and Save still downloads the ejected floppy", async function () {
  const page = await openPage();
  await bootToFinder(page);
  await page.evaluate("document.getElementById('screen').focus(); true");
  await chord(page, [COMMAND, { code: "KeyE", key: "e", vk: 69 }]);
  await page.waitFor("!PCE_MAC_APP.hasMountedFloppy(0)", 15000, "the Mac ejected the floppy");
  await page.waitFor("/The Mac ejected System Tools.image/.test(document.getElementById('statusLine').textContent)", 5000, "message");
  assert.equal(await page.evaluate("document.getElementById('btnSaveFloppy').disabled"), false);
  assert.match(await page.evaluate("document.getElementById('btnSaveFloppy').title"), /ejected \(System Tools.image\)/);
  await page.close();
}, "disk");

(async function main() {
  const only = process.argv.find(function (a) { return a.indexOf("--only=") === 0; });
  const filter = only ? only.slice(7) : null;
  const server = await start(0);
  base = "http://127.0.0.1:" + server.address().port;
  chrome = await launch({ width: 1200, height: 900 });
  let failed = 0, passed = 0, notRun = 0;
  try {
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
        console.log("FAIL - " + t.name + "\n       " + (err && err.message ? err.message : err));
      }
      for (const page of Array.from(openPages)) await page.close().catch(function () { /* already gone */ });
    }
  } finally {
    await chrome.close();
    server.close();
  }
  console.log(passed + " passed, " + failed + " failed, " + notRun + " not run");
  process.exit(failed ? 1 : 0);
})();
