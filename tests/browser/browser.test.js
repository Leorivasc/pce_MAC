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
// There is no free Mac ROM. Tests marked "needs the ROM" / "needs the System disk" /
// "needs the hard disk" give the page the user's files from roms/user/ (through the file
// pickers, as a user does, or through the hard-disk library) and print NOT RUN without them. The other tests use a fake 128 KB ROM with an unknown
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
  // The library puts back the floppies of the last visit in the background: wait for it,
  // or it could insert over what a test inserts.
  await page.waitFor("window.PCE_MAC_LIBRARY && PCE_MAC_LIBRARY.isRestored()", 15000, "library restored");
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

// Center of an element in page coordinates, to use it with real mouse events.
async function centerOf(page, selector) {
  return page.evaluate("(function(){var e=document.querySelector(" + JSON.stringify(selector) + ");e.scrollIntoView({block:'center'});var r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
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
    credits: document.querySelector('.brandTooltip .tt-credits').textContent,
    text: document.body.innerText,
  })`);
  assert.equal(ui.title, "pce_MAC");
  assert.equal(ui.lang, "en");
  assert.deepEqual(ui.ram, ["1024=1 MB", "2048=2 MB", "2560=2.5 MB", "4096=4 MB"]);
  assert.equal(ui.ramValue, "4096");
  assert.equal(ui.inTopBar, true);
  assert.equal(ui.credits, "Project supervision: Leonel Rivas. Programming: Claude (Anthropic), through Claude Code.");
  assert.ok(!/\b(Iniciar|Pausa|Reiniciar|Velocidad|Guardar|Montar|Memoria)\b/.test(ui.text), "unexpected non-English text");
  assert.ok(!/\b(Atari|TOS|EmuTOS|PCE_ST)\b/i.test(ui.text), "unexpected reference to the Atari ST");
  await page.close();
});

test("layout: in the Emulation layout the screen fills the page with the Mac's square pixels; the ROM notice covers the page", async function () {
  const page = await openPage();
  await page.waitFor("!document.getElementById('romNotice').hidden", 10000, "ROM notice");
  await page.evaluate("__click('btnLayoutEmulation')");
  await page.waitFor("document.getElementById('diskLibraryPanel').hidden", 5000, "library hidden");
  await page.sleep(300);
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

// ---- the floppy library ----

const MacImage = require("../../web/js/core/mac_image.js");

function blankImage(name) { return Buffer.from(MacImage.createBlankFloppy({ name: name || "Blank" })); }

// Gives files to the library panel's upload input.
function uploadFiles(files) {
  return "(function(){var dt=new DataTransfer();" + files.map(function (f) {
    return "dt.items.add(new File([Uint8Array.from(atob('" + Buffer.from(f.bytes).toString("base64") + "'),function(c){return c.charCodeAt(0);})]," + JSON.stringify(f.name) + "));";
  }).join("") + "var i=document.querySelector('.disklib-upload-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()";
}

const LIBRARY_NAMES = "PCE_MAC_LIBRARY.listAllFiles().map(function (f) { return f.name; }).sort().join(',')";

test("library: a first visit opens the Work layout with the library beside the screen; the choice is remembered", async function () {
  let page = await openPage();
  const first = await page.evaluate(`(function () {
    var lib = document.getElementById('diskLibraryPanel').getBoundingClientRect();
    var screen = document.getElementById('screen').getBoundingClientRect();
    return { scheme: document.querySelector('main.layout').dataset.layoutScheme, hidden: document.getElementById('diskLibraryPanel').hidden,
      libraryLeftOfScreen: lib.right <= screen.left + 1, aspect: screen.width / screen.height,
      work: document.getElementById('btnLayoutWork').getAttribute('aria-pressed') };
  })()`);
  assert.equal(first.scheme, "work");
  assert.equal(first.hidden, false);
  assert.equal(first.libraryLeftOfScreen, true);
  assert.equal(first.work, "true");
  assert.ok(Math.abs(first.aspect - 512 / 342) < 0.01, "aspect " + first.aspect);
  await page.evaluate("__click('btnLayoutEmulation')");
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_layout_scheme')"), "emulation");
  await page.close(true);
  page = await openPage();
  assert.deepEqual(await page.evaluate("[document.querySelector('main.layout').dataset.layoutScheme, document.getElementById('diskLibraryPanel').hidden]"), ["emulation", true]);
  await page.close();
});

test("library: the library button hides the panel, and it stays hidden when the screen is clicked", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("__click('btnDiskLibrary')");
  assert.equal(await page.evaluate("document.getElementById('diskLibraryPanel').hidden"), true);
  const box = await page.evaluate("(function(){var r=document.getElementById('screen').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  await page.mouse("mouseMoved", box.x, box.y);
  await page.mouse("mousePressed", box.x, box.y, "left");
  await page.mouse("mouseReleased", box.x, box.y, "left");
  await page.sleep(300);
  assert.equal(await page.evaluate("document.getElementById('diskLibraryPanel').hidden"), true);
  await page.evaluate("__click('btnDiskLibrary')");
  assert.equal(await page.evaluate("document.getElementById('diskLibraryPanel').hidden"), false);
  await page.close();
});

test("library: upload, insert in the internal drive from its check box, search, trash", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate(uploadFiles([{ name: "Games.image", bytes: blankImage("Games") }, { name: "Work.image", bytes: blankImage("Work") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Games.image,Work.image'", 10000, "two entries");
  await page.waitFor("document.querySelectorAll('.disklib-list .disklib-row').length === 2", 5000, "two rows");
  // The first drive check box of the "Games" row inserts it in the internal drive.
  await page.evaluate("(function(){var row=Array.from(document.querySelectorAll('.disklib-list .disklib-row')).find(function(r){return /Games/.test(r.textContent);});row.querySelectorAll('.disklib-drive-chk')[0].click();return true;})()");
  await page.waitFor("PCE_MAC_APP.getFloppyInfo(0) && PCE_MAC_APP.getFloppyInfo(0).name === 'Games.image'", 10000, "inserted in the internal drive");
  await page.waitFor("/Int\\.\\s*Library \\/ Games.image/.test(document.querySelector('.disklib-mounted-list').textContent)", 5000, "shown as in the internal drive");
  await page.evaluate("(function(){var s=document.querySelector('.disklib-search-input');s.value='work';s.dispatchEvent(new Event('input'));return true;})()");
  assert.equal(await page.evaluate("document.querySelectorAll('.disklib-list .disklib-row').length"), 1);
  await page.evaluate("(function(){var s=document.querySelector('.disklib-search-input');s.value='';s.dispatchEvent(new Event('input'));return true;})()");
  await page.evaluate("window.confirm = function () { return true; }; true");
  await page.evaluate("(function(){var row=Array.from(document.querySelectorAll('.disklib-list .disklib-row')).find(function(r){return /Work/.test(r.textContent);});row.querySelector('.disklib-btn-danger').click();return true;})()");
  await page.waitFor(LIBRARY_NAMES + " === 'Games.image'", 5000, "moved to the trash");
  assert.deepEqual(await page.evaluate("PCE_MAC_LIBRARY.listTrash().map(function (f) { return f.name; })"), ["Work.image"]);
  await noPageErrors(page);
  await page.close();
});

test("library: a raw image without a volume is given a DiskCopy header; a file that is not a floppy is refused", async function () {
  const page = await openPage();
  await page.evaluate(uploadFiles([{ name: "Old.img", bytes: Buffer.alloc(819200) }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Old.image'", 10000, "converted entry");
  await page.waitFor("/Added Old.image \\(given a DiskCopy header\\)/.test(document.querySelector('.disklib-status').textContent)", 5000, "the message");
  await page.evaluate(uploadFiles([{ name: "notes.image", bytes: Buffer.alloc(1000) }]));
  await page.waitFor("/notes.image: not a DiskCopy 4.2 image/.test(document.querySelector('.disklib-status').textContent)", 10000, "refusal");
  assert.equal(await page.evaluate(LIBRARY_NAMES), "Old.image");
  await page.close();
});

test("library: the floppy button adds the file to the library and inserts it; the same name again is a new revision, but not while it is in a drive", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate(uploadFiles([{ name: "Disk.image", bytes: blankImage("Disk") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Disk.image'", 10000, "in the library, in no drive");
  const second = MacImage.createDiskCopy(Buffer.alloc(819200, 0x11), { name: "Disk" });
  await page.evaluate(pickFile("disk1", second, "Disk.image"));
  await page.waitFor("PCE_MAC_LIBRARY.listRevisions(PCE_MAC_LIBRARY.listAllFiles()[0].id).length === 2", 10000, "a second revision");
  assert.equal(await page.evaluate(LIBRARY_NAMES), "Disk.image");
  await page.waitFor("PCE_MAC_APP.flushFloppy(0).then(function (f) { return f && f.bytes[84] === 0x11; })", 10000, "the new revision is in the drive");
  // Now the Mac has it: the same name again would take it out from under the Mac.
  const third = MacImage.createDiskCopy(Buffer.alloc(819200, 0x22), { name: "Disk" });
  await page.evaluate(pickFile("disk1", third, "Disk.image"));
  await page.waitFor("/Eject it in the Mac first/.test(document.getElementById('statusLine').textContent)", 10000, "refused");
  assert.equal(await page.evaluate("PCE_MAC_LIBRARY.listRevisions(PCE_MAC_LIBRARY.listAllFiles()[0].id).length"), 2);
  assert.equal(await page.evaluate("PCE_MAC_APP.flushFloppy(0).then(function (f) { return f.bytes[84]; })"), 0x11);
  await page.close();
});

// ---- the contents view (HFS and MFS, read only) ----

const Fixture = require("../library/mac_volume_fixture.js");

function sampleHfs() {
  return Fixture.hfsImage({
    label: "Work Disk",
    dirs: [{ id: 16, parent: 2, name: "Letters" }],
    files: [
      { parent: 2, name: "Read Me", data: Array.from(Buffer.from("Hello, Mac!\rSecond line\r", "latin1")), type: "TEXT", creator: "ttxt" },
      { parent: 2, name: "App", data: [0x4e, 0x75], rsrc: [1, 2, 3], type: "APPL", creator: "abcd" },
      { parent: 16, name: "To Ann", data: Array.from(Buffer.from("Dear Ann", "latin1")) },
    ],
  });
}

const CONTENTS_ROWS = "Array.from(document.querySelectorAll('.disklib-atr-list .disklib-atr-row')).map(function (r) {" +
  " return Array.from(r.children).map(function (c) { return c.textContent.trim(); }).filter(Boolean).join(' '); })";

async function openContentsOf(page, name) {
  await page.evaluate("(function(){var row=Array.from(document.querySelectorAll('.disklib-list .disklib-row')).find(function(r){return r.textContent.indexOf(" + JSON.stringify(name) + ")>=0;});row.querySelector('[aria-label=\"View the files on the floppy\"]').click();return true;})()");
  await page.waitFor("!document.querySelector('.disklib-atr-view').hidden", 10000, "contents view");
}

function clickContentsButton(name, label) {
  return "(function(){var row=Array.from(document.querySelectorAll('.disklib-atr-list .disklib-atr-row')).find(function(r){return r.textContent.indexOf(" + JSON.stringify(name) + ")>=0;});" +
    "row.querySelector('[aria-label^=\"" + label + "\"]').click();return true;})()";
}

test("contents: an HFS floppy shows its files with type and creator; folders open; text and hex previews", async function () {
  const page = await openPage();
  await page.evaluate(uploadFiles([{ name: "Work.img", bytes: sampleHfs() }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Work.img'", 10000, "entry");
  await openContentsOf(page, "Work.img");
  assert.match(await page.evaluate("document.querySelector('.disklib-atr-info').textContent"), /^HFS {2}\| {2}Volume: Work Disk/);
  assert.deepEqual(await page.evaluate(CONTENTS_ROWS), ["Letters 1 item Folder", "App 5 B APPL abcd", "Read Me 24 B TEXT ttxt"]);
  await page.evaluate(clickContentsButton("Read Me", "Preview"));
  assert.equal(await page.evaluate("document.querySelector('.disklib-atr-preview-text').textContent"), "Hello, Mac!\nSecond line\n");
  await page.evaluate(clickContentsButton("App", "Preview"));
  assert.match(await page.evaluate("document.querySelector('.disklib-atr-preview-text').textContent"), /^000000 {2}4e 75/);
  assert.equal(await page.evaluate("!!document.querySelector('[aria-label=\"Download the resource fork of App\"]')"), true);
  assert.equal(await page.evaluate("!!document.querySelector('[aria-label=\"Download the resource fork of Read Me\"]')"), false);
  await page.evaluate(clickContentsButton("Letters", "Open"));
  assert.deepEqual(await page.evaluate(CONTENTS_ROWS), ["To Ann 8 B TEXT ttxt"]);
  assert.match(await page.evaluate("document.querySelector('.disklib-atr-title').textContent"), /Work.img {2}\/ {2}Letters/);
  await page.evaluate("document.querySelector('.disklib-atr-up-btn').click()");
  assert.equal((await page.evaluate(CONTENTS_ROWS)).length, 3);
  await page.evaluate("document.querySelector('.disklib-atr-back-btn').click()");
  assert.equal(await page.evaluate("document.querySelector('.disklib-atr-view').hidden"), true);
  await noPageErrors(page);
  await page.close();
});

test("contents: an MFS floppy lists its files; a blank floppy says it has no volume", async function () {
  const page = await openPage();
  const mfs = Fixture.mfsImage({ label: "Old", files: [{ name: "Note", data: Array.from(Buffer.from("hi", "latin1")) }] });
  await page.evaluate(uploadFiles([{ name: "Old.img", bytes: mfs }, { name: "Empty.image", bytes: blankImage("Empty") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Empty.image,Old.img'", 10000, "entries");
  await openContentsOf(page, "Old.img");
  assert.match(await page.evaluate("document.querySelector('.disklib-atr-info').textContent"), /^MFS {2}\| {2}Volume: Old/);
  assert.deepEqual(await page.evaluate(CONTENTS_ROWS), ["Note 2 B TEXT ttxt"]);
  await page.evaluate("document.querySelector('.disklib-atr-back-btn').click()");
  await openContentsOf(page, "Empty.image");
  assert.match(await page.evaluate("document.querySelector('.disklib-atr-info').textContent"), /^No HFS or MFS volume on this image/);
  await page.close();
});

test("contents: the user's System disk shows its System Folder, and verify walks every file", async function () {
  const page = await openPage();
  await page.evaluate(uploadFiles([{ name: "System Tools.image", bytes: systemDisk() }]));
  await page.waitFor(LIBRARY_NAMES + " === 'System Tools.image'", 10000, "entry");
  await openContentsOf(page, "System Tools.image");
  await page.evaluate(clickContentsButton("System Folder", "Open"));
  const rows = await page.evaluate(CONTENTS_ROWS);
  assert.ok(rows.some(function (r) { return /^Finder .* FNDR MACS$/.test(r); }), rows.join(" / "));
  assert.ok(rows.some(function (r) { return /^System .* ZSYS MACS$/.test(r); }), rows.join(" / "));
  await page.evaluate("document.querySelector('.disklib-atr-back-btn').click()");
  await page.evaluate("(function(){document.querySelector('.disklib-list .disklib-row [aria-label=\"Verify the floppy image\"]').click();return true;})()");
  await page.waitFor("/Integrity OK: System Tools.image/.test(document.querySelector('.disklib-status').textContent)", 15000, "verified");
  await page.close();
}, "disk");

// The Mac ejects its floppies itself (Finder: drag the icon to the Trash, or File > Eject).
// Taking a floppy out from the page while the Mac has it is like pulling it out of a real
// Mac: the system breaks. The page must never do it while there is a machine.
const EJECT_IN_MAC = /The Mac is using the floppy in the internal drive\. Eject it in the Mac first/;

async function twoEntriesOneInDrive(page) {
  await page.evaluate(uploadFiles([{ name: "A.image", bytes: blankImage("A") }, { name: "B.image", bytes: blankImage("B") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'A.image,B.image'", 10000, "two entries");
  await page.evaluate("window.__id = function (n) { return PCE_MAC_LIBRARY.listFiles('root').find(function (f) { return f.name === n; }).id; }; true");
  await page.evaluate("PCE_MAC_LIBRARY.mountFile(__id('A.image'), 0).then(function () { return true; })");
  await page.waitFor("PCE_MAC_APP.getFloppyInfo(0) && PCE_MAC_APP.getFloppyInfo(0).name === 'A.image'", 10000, "A in the internal drive");
}

async function rejectionOf(page, expression) {
  return page.evaluate("(" + expression + ").then(function () { return 'done'; }, function (e) { return e.message; })");
}

test("library: a floppy the Mac has is never taken out from the page (insert over it, take it out, new revision, delete)", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await twoEntriesOneInDrive(page);
  assert.match(await rejectionOf(page, "PCE_MAC_LIBRARY.mountFile(__id('B.image'), 0)"), EJECT_IN_MAC);
  assert.match(await rejectionOf(page, "PCE_MAC_LIBRARY.unmountFile(__id('A.image'))"), EJECT_IN_MAC);
  assert.match(await rejectionOf(page, "PCE_MAC_LIBRARY.mountFile(__id('A.image'), 1)"), EJECT_IN_MAC);
  assert.match(await rejectionOf(page, "PCE_MAC_LIBRARY.replaceFile(__id('A.image'), 'A.image', new Uint8Array(" + JSON.stringify(Array.from(blankImage("A2").subarray(0, 4))) + "))"), EJECT_IN_MAC);
  assert.match(await rejectionOf(page, "PCE_MAC_LIBRARY.deleteFile(__id('A.image'))"), EJECT_IN_MAC);
  assert.equal(await page.evaluate("PCE_MAC_APP.getFloppyInfo(0).name"), "A.image");
  assert.equal(await page.evaluate("PCE_MAC_APP.hasMountedFloppy(1)"), false);
  assert.equal(await page.evaluate("PCE_MAC_LIBRARY.listFiles('root').find(function (f) { return f.name === 'A.image'; }).mountedSlot"), 0);
  await noPageErrors(page);
  await page.close();
});

test("library: the panel offers no way to take out a floppy that is in a drive, and says how to eject it", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await twoEntriesOneInDrive(page);
  await page.waitFor("/Int\\./.test(document.querySelector('.disklib-mounted-list').textContent)", 5000, "the drive list");
  const ui = await page.evaluate(`(function () {
    var rows = Array.from(document.querySelectorAll('.disklib-list .disklib-row'));
    var a = rows.find(function (r) { return /A\\.image/.test(r.textContent); }).querySelectorAll('.disklib-drive-chk');
    var b = rows.find(function (r) { return /B\\.image/.test(r.textContent); }).querySelectorAll('.disklib-drive-chk');
    return { buttons: document.querySelectorAll('.disklib-mounted-list button').length,
      hint: document.querySelector('.disklib-mounted-list').textContent,
      aInt: a[0].disabled, aExt: a[1].disabled, bInt: b[0].disabled, bExt: b[1].disabled, aTitle: a[0].title };
  })()`);
  assert.equal(ui.buttons, 0, "no button takes a floppy out");
  assert.match(ui.hint, /eject it in the Mac/i);
  assert.deepEqual([ui.aInt, ui.aExt, ui.bInt, ui.bExt], [true, true, true, false], "only B into the free external drive");
  assert.match(ui.aTitle, /drag its icon to the Trash/);
  await page.close();
});

test("library: the floppy button uses a free drive; with both drives in use it says to eject one in the Mac", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await insertFloppy(page, blankImage("One"), "One.image");
  await page.evaluate(pickFile("disk1", blankImage("Two"), "Two.image"));
  await page.waitFor("PCE_MAC_APP.getFloppyInfo(1) && PCE_MAC_APP.getFloppyInfo(1).name === 'Two.image'", 10000, "the second floppy in the external drive");
  assert.equal(await page.evaluate("PCE_MAC_APP.getFloppyInfo(0).name"), "One.image");
  await page.evaluate(pickFile("disk1", blankImage("Three"), "Three.image"));
  await page.waitFor("/Both drives have a floppy\\. Eject one in the Mac first/.test(document.getElementById('statusLine').textContent)", 10000, "the message");
  assert.deepEqual(await page.evaluate("[PCE_MAC_APP.getFloppyInfo(0).name, PCE_MAC_APP.getFloppyInfo(1).name]"), ["One.image", "Two.image"]);
  await page.close();
});

test("library: the floppies in the drives come back after a reload", async function () {
  let page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate(uploadFiles([{ name: "A.image", bytes: blankImage("A") }, { name: "B.image", bytes: blankImage("B") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'A.image,B.image'", 10000, "two entries");
  await page.evaluate("(function(){var f=PCE_MAC_LIBRARY.listAllFiles();var a=f.find(function(x){return x.name==='A.image';}),b=f.find(function(x){return x.name==='B.image';});return PCE_MAC_LIBRARY.mountFile(a.id,0).then(function(){return PCE_MAC_LIBRARY.mountFile(b.id,1);}).then(function(){return true;});})()");
  await page.waitFor("PCE_MAC_APP.hasMountedFloppy(0) && PCE_MAC_APP.hasMountedFloppy(1)", 10000, "both inserted");
  await page.close(true);
  page = await openPage();
  await page.waitFor("PCE_MAC_APP.getFloppyInfo(0) && PCE_MAC_APP.getFloppyInfo(1)", 15000, "both back");
  assert.deepEqual(await page.evaluate("[PCE_MAC_APP.getFloppyInfo(0).name, PCE_MAC_APP.getFloppyInfo(1).name]"), ["A.image", "B.image"]);
  await page.close();
});

test("library: the splitter resizes the library column, and the width is remembered", async function () {
  const page = await openPage();
  await page.evaluate("__click('romNoticeClose')");   // without a ROM the notice covers the page
  const before = await page.evaluate("document.getElementById('diskLibraryPanel').getBoundingClientRect().width");
  const s = await centerOf(page, "#layoutSplitter");
  await page.mouse("mouseMoved", s.x, s.y);
  await page.mouse("mousePressed", s.x, s.y, "left");
  await page.mouse("mouseMoved", s.x + 120, s.y);
  await page.mouse("mouseReleased", s.x + 120, s.y, "left");
  const after = await page.evaluate("document.getElementById('diskLibraryPanel').getBoundingClientRect().width");
  assert.ok(after > before + 80, "the column grew: " + before + " -> " + after);
  assert.ok(Number(await page.evaluate("localStorage.getItem('pce_mac_layout_column_ratio')")) > 0.34);
  await page.close();
});

test("library: a library exported as a package is imported again through the panel", async function () {
  const page = await openPage();
  await page.evaluate(uploadFiles([{ name: "Keep.image", bytes: blankImage("Keep") }]));
  await page.waitFor(LIBRARY_NAMES + " === 'Keep.image'", 10000, "entry");
  const pkg = await page.evaluate("PCE_MAC_LIBRARY.exportPackage({ fileName: 'library.pcemac' }).then(function (r) { return btoa(Array.from(new Uint8Array(r.buffer), function (b) { return String.fromCharCode(b); }).join('')); })");
  await page.evaluate("PCE_MAC_LIBRARY.deleteFile(PCE_MAC_LIBRARY.listAllFiles()[0].id).then(function () { return PCE_MAC_LIBRARY.purgeAllTrash(); }).then(function () { return true; })");
  assert.equal(await page.evaluate(LIBRARY_NAMES), "");
  await page.evaluate("window.confirm = function () { return true; }; true");
  await page.evaluate("(function(){var dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('" + pkg + "'),function(c){return c.charCodeAt(0);})],'library.pcemac'));var i=document.querySelector('.disklib-import-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()");
  await page.waitFor(LIBRARY_NAMES + " === 'Keep.image'", 15000, "imported again");
  await page.close();
});

// ---- remote sync (WebDAV) ----

test("remote sync: the panel connects to a WebDAV server and uploads the library", async function () {
  const { startServer } = require("../library/remote_test_support.js");
  const remote = await startServer({ cors: true });
  const page = await openPage();
  try {
    await page.evaluate("__click('romNoticeClose')");
    assert.equal(await page.evaluate("document.querySelector('.disklib-remote-label').textContent"), "Configure");
    await page.evaluate(uploadFiles([{ name: "Remote.image", bytes: blankImage("Remote") }]));
    await page.waitFor(LIBRARY_NAMES + " === 'Remote.image'", 10000, "entry");
    await page.evaluate("document.querySelector('.disklib-remote-btn').click()");
    assert.equal(await page.evaluate("document.querySelector('.remoteSyncDialog').open"), true, "the connection dialog opens");
    await page.evaluate("(function(){var d=document.querySelector('.remoteSyncDialog');" +
      "function set(c,v){var e=d.querySelector(c);e.value=v;e.dispatchEvent(new Event('input'));}" +
      "set('.remote-url','" + remote.url + "');set('.remote-user','leo');set('.remote-password','secret');" +
      "var sc=d.querySelector('.remote-scope');sc.value='library';sc.dispatchEvent(new Event('change'));" +
      "d.querySelector('.remote-connect').click();return true;})()");
    await page.waitFor("document.querySelector('.disklib-remote-label').textContent === 'Sync'", 15000, "connected");
    // The first sync happens on connect; wait for the manifest to appear on the server.
    let found = false;
    for (let i = 0; i < 30 && !found; i++) { found = remote.files.has("library.json"); if (!found) await page.sleep(500); }
    if (!found) {
      await page.evaluate("document.querySelector('.disklib-remote-btn').click()");
      for (let i = 0; i < 30 && !found; i++) { found = remote.files.has("library.json"); if (!found) await page.sleep(500); }
    }
    assert.ok(found, "library.json reached the server");
    const manifest = JSON.parse(remote.files.get("library.json").body.toString());
    assert.equal(manifest.format, "pce-mac-library-export");
    assert.ok(manifest.library.some(function (e) { return e.name === "Remote.image"; }), "the floppy is in the remote manifest");
    assert.ok(Array.from(remote.files.keys()).some(function (n) { return /^blobs\/[0-9a-f]{64}\.image$/.test(n); }), "its content is a blob");
    assert.ok(remote.files.has(".pce-mac-remote.json"), "the identity file");
  } finally {
    await page.close();
    remote.server.close();
  }
});

// ---- snapshots ----

test("the snapshot panel saves and restores the whole machine (quick slot and file); another ROM's snapshot is refused", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM, "My ROM.rom");
  await page.evaluate("__click('btnSnapshots')");
  assert.equal(await page.evaluate("document.getElementById('snapshotPanel').hidden"), false);
  // The fake ROM never turns the ROM overlay off: RAM is seen at 0x600000.
  const peek = "PCE_MAC_APP.readMemory(0x610000, 4).then(function(b){return Array.from(b);})";
  await page.evaluate("PCE_MAC_APP.writeMemory(0x610000, [1, 2, 3, 4])");
  await page.evaluate("document.querySelector('.snapshot-save-btn').click()");
  await page.waitFor("document.querySelector('.snapshot-status').textContent.indexOf('saved')>=0", 15000, "snapshot saved");
  assert.equal(await page.evaluate("document.querySelector('.snapshot-slot-state').textContent"), "Saved");
  assert.match(await page.evaluate("document.querySelector('.snapshot-slot-meta').textContent"), /ROM My ROM {2}\| {2}4 MB RAM/);
  await page.evaluate("PCE_MAC_APP.writeMemory(0x610000, [9, 9, 9, 9])");
  assert.deepEqual(await page.evaluate(peek), [9, 9, 9, 9]);
  await page.evaluate("document.querySelector('.snapshot-load-btn').click()");
  await page.waitFor("document.querySelector('.snapshot-status').textContent.indexOf('restored')>=0", 15000, "snapshot restored");
  assert.deepEqual(await page.evaluate(peek), [1, 2, 3, 4], "the quick slot restores the memory");
  // File round trip: encode what the panel would export and import it through the input.
  await page.evaluate("PCE_MAC_APP.writeMemory(0x610000, [5, 6, 7, 8])");
  await page.evaluate("(async function(){var s=await PCE_MAC_APP.saveSnapshot();window.__file=await PCE_MACSnapshot.encode({config:s.config,romLabel:'My ROM',memory:s.memory,floppies:s.floppies});return true;})()");
  await page.evaluate("PCE_MAC_APP.writeMemory(0x610000, [0, 0, 0, 0])");
  await page.evaluate("(function(){var dt=new DataTransfer();dt.items.add(new File([window.__file],'x.pcemacsnap'));var i=document.querySelector('.snapshot-import-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()");
  await page.waitFor("document.querySelector('.snapshot-status').textContent.indexOf('imported')>=0", 15000, "snapshot imported");
  assert.deepEqual(await page.evaluate(peek), [5, 6, 7, 8], "the file restores the memory");
  // A snapshot from another ROM is refused with a clear message.
  await page.evaluate("(async function(){var s=await PCE_MAC_APP.saveSnapshot();window.__other=await PCE_MACSnapshot.encode({config:s.config,romLabel:'Other ROM',memory:s.memory,floppies:s.floppies});return true;})()");
  await page.evaluate("(function(){var dt=new DataTransfer();dt.items.add(new File([window.__other],'y.pcemacsnap'));var i=document.querySelector('.snapshot-import-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()");
  await page.waitFor("document.querySelector('.snapshot-status').textContent.indexOf('needs the ROM')>=0", 15000, "ROM mismatch message");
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

// Counts "Empty Folder" in the current bytes of the library entry (the Finder's new folder).
const LIBRARY_FOLDER_COUNT = "PCE_MAC_LIBRARY.downloadFile(PCE_MAC_LIBRARY.listAllFiles()[0].id).then(function (r) {" +
  " var s = Array.from(new Uint8Array(r.buffer), function (b) { return String.fromCharCode(b); }).join('');" +
  " return s.split('Empty Folder').length - 1; })";

async function makeFolderInFinder(page) {
  await page.evaluate("document.getElementById('screen').focus(); true");
  for (const k of [{ code: "KeyA", key: "a", vk: 65 }, { code: "KeyO", key: "o", vk: 79 }, { code: "KeyN", key: "n", vk: 78 }]) {
    await chord(page, [COMMAND, k]);
    await page.sleep(1500);
  }
}

test("library: a folder the Finder makes on the floppy reaches the library as a new revision", async function () {
  const page = await openPage();
  await bootToFinder(page);
  const before = await page.evaluate(LIBRARY_FOLDER_COUNT);
  await makeFolderInFinder(page);
  // Without asking the library for the bytes (a download pulls them from the machine by
  // itself): the page must save the Mac's writes on its own.
  // (The first new revision comes from the start: the Mac writes when it mounts the volume.)
  const stored = "(function () { var b = PCE_MAC_LIBRARY.listAllFiles()[0].bytes;" +
    " var s = ''; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s.split('Empty Folder').length - 1; })()";
  await page.waitFor(stored + " > " + before, 20000, "the new folder in the library's stored bytes");
  assert.ok(await page.evaluate("PCE_MAC_LIBRARY.listRevisions(PCE_MAC_LIBRARY.listAllFiles()[0].id).length") >= 2);
  await page.close();
}, "disk");

test("library: the Mac's own eject takes the floppy out of the library's drive and keeps its changes", async function () {
  const page = await openPage();
  await bootToFinder(page);
  const before = await page.evaluate(LIBRARY_FOLDER_COUNT);
  await makeFolderInFinder(page);
  await chord(page, [COMMAND, { code: "KeyE", key: "e", vk: 69 }]);
  await page.waitFor("PCE_MAC_LIBRARY.listFiles('root')[0].mountedSlot === -1", 20000, "out of the drive in the library");
  assert.equal(await page.evaluate("PCE_MAC_APP.hasMountedFloppy(0)"), false);
  assert.ok(await page.evaluate(LIBRARY_FOLDER_COUNT) > before, "the folder is in the library");
  await page.close();
}, "disk");

// ---- the on-screen keyboard ----

async function clickAt(page, p) {
  await page.mouse("mouseMoved", p.x, p.y);
  await page.mouse("mousePressed", p.x, p.y, "left");
  await page.mouse("mouseReleased", p.x, p.y, "left");
}
// Records every key event the page sends to the machine, in window.__keys.
const RECORD_KEYS = `
  window.__keys = [];
  (function () {
    const down = PCE_MAC_APP.onKeyDown, up = PCE_MAC_APP.onKeyUp;
    PCE_MAC_APP.onKeyDown = function (c) { window.__keys.push('down:' + c); return down.call(PCE_MAC_APP, c); };
    PCE_MAC_APP.onKeyUp = function (c) { window.__keys.push('up:' + c); return up.call(PCE_MAC_APP, c); };
  })();
  true;
`;
function keySel(code) { return '#macKeyboard [data-code="' + code + '"]'; }
// Shows the keyboard and waits until the screen has made room for it (the keys move up when
// the screen shrinks, one frame later): click positions are only right after that.
const KEYBOARD_SETTLED = "(function(){var s=document.getElementById('screen').getBoundingClientRect(),k=document.getElementById('keyboardPanel').getBoundingClientRect();" +
  "return k.height > 100 && k.top >= s.bottom - 1 && k.bottom <= window.innerHeight + 1 && s.height > 100;})()";
async function showKeyboard(page) {
  await page.evaluate("__click('btnKeyboard')");
  await page.waitFor(KEYBOARD_SETTLED, 5000, "keyboard in place");
  await page.sleep(100);
}

test("the on-screen keyboard shows and hides, and every key maps to a Mac Plus key", async function () {
  const page = await openPage();
  assert.equal(await page.evaluate("document.getElementById('keyboardPanel').hidden"), true, "hidden at first");
  await page.evaluate("__click('btnKeyboard')");
  assert.equal(await page.evaluate("document.getElementById('keyboardPanel').hidden"), false);
  assert.equal(await page.evaluate("document.getElementById('btnKeyboard').classList.contains('active')"), true);
  const info = await page.evaluate(`(function () {
    var keys = Array.from(document.querySelectorAll('#macKeyboard button.macKey'));
    return {
      total: keys.length,
      disabled: keys.filter(function (k) { return k.disabled; }).map(function (k) { return k.getAttribute('aria-label'); }),
      unmapped: keys.filter(function (k) { return k.dataset.code && !PCE_MACKeymap.pceKeyName(k.dataset.code); }).map(function (k) { return k.dataset.code; }),
      missing: ['Enter','Space','ShiftLeft','ControlLeft','AltLeft','CapsLock','Backspace','Tab','Backquote','Backslash','ArrowUp','ArrowLeft','NumLock','Numpad0','NumpadEnter'].filter(function (c) { return !document.querySelector('#macKeyboard [data-code="' + c + '"]'); }),
      command: document.querySelector('#macKeyboard [data-code="AltLeft"]').getAttribute('aria-label'),
    };
  })()`);
  assert.equal(info.total, 77, "keys on the keyboard");
  assert.deepEqual(info.unmapped, [], "keys with no Mac Plus key");
  assert.deepEqual(info.missing, [], "expected keys are missing");
  assert.deepEqual(info.disabled, ["Keypad ="], "the keypad = is drawn but disabled");
  assert.equal(info.command, "Command");
  // The screen makes room for the keyboard in both layouts: the keyboard is below the
  // screen, nothing overlaps, and both fit in the window.
  const FITS = "(function(){var s=document.getElementById('screen').getBoundingClientRect(),k=document.getElementById('keyboardPanel').getBoundingClientRect();" +
    "return k.height > 100 && k.top >= s.bottom - 1 && k.bottom <= window.innerHeight + 1 && s.height > 100;})()";
  const BOXES = "(function(){var s=document.getElementById('screen').getBoundingClientRect(),k=document.getElementById('keyboardPanel').getBoundingClientRect();return JSON.stringify({screen:[s.top,s.bottom],kb:[k.top,k.bottom],win:window.innerHeight});})()";
  for (const layout of ["btnLayoutWork", "btnLayoutEmulation"]) {
    await page.evaluate("__click('" + layout + "')");
    try { await page.waitFor(FITS, 5000, "keyboard below the screen (" + layout + ")"); }
    catch (err) { throw new Error(err.message + " " + await page.evaluate(BOXES)); }
  }
  await page.evaluate("__click('btnKeyboard')");
  assert.equal(await page.evaluate("document.getElementById('keyboardPanel').hidden"), true);
  await noPageErrors(page);
  await page.close();
});

test("on-screen modifiers: one tap holds until the next key, a double tap locks, a tap unlocks", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);           // without a ROM its notice covers the page
  await showKeyboard(page);
  await page.evaluate(RECORD_KEYS);
  const shift = await centerOf(page, keySel("ShiftLeft"));
  const a = await centerOf(page, keySel("KeyA"));
  const state = function () { return page.evaluate("PCE_MAC_KEYBOARD.getModifierState('ShiftLeft')"); };

  // One tap: held (amber), released after the next ordinary key.
  await clickAt(page, shift);
  assert.equal(await state(), "latched");
  assert.equal(await page.evaluate("document.querySelector('" + keySel("ShiftLeft").replace(/'/g, "\\'") + "').classList.contains('latched')"), true);
  await clickAt(page, a); await page.sleep(100);
  assert.equal(await state(), "off", "released after the key");
  assert.deepEqual(await page.evaluate("window.__keys"), ["down:ShiftLeft", "down:KeyA", "up:KeyA", "up:ShiftLeft"]);

  // Double tap: locked (red); it survives ordinary keys. A later single tap unlocks it.
  await page.evaluate("window.__keys = []; true");
  await page.mouse("mouseMoved", shift.x, shift.y);
  for (let i = 0; i < 2; i++) { await page.mouse("mousePressed", shift.x, shift.y, "left"); await page.mouse("mouseReleased", shift.x, shift.y, "left"); }
  assert.equal(await state(), "locked");
  await clickAt(page, a); await page.sleep(100);
  assert.equal(await state(), "locked", "still locked after a key");
  await page.sleep(500);
  await clickAt(page, shift);
  assert.equal(await state(), "off");
  assert.deepEqual(await page.evaluate("window.__keys"), ["down:ShiftLeft", "down:KeyA", "up:KeyA", "up:ShiftLeft"]);

  // Hiding the keyboard lets go of anything still held.
  await page.evaluate("window.__keys = []; true");
  await clickAt(page, shift);
  await page.evaluate("__click('btnKeyboard')");
  assert.deepEqual(await page.evaluate("window.__keys"), ["down:ShiftLeft", "up:ShiftLeft"]);
  await page.close();
});

test("on-screen caps lock stays down until the next tap, like the Mac Plus's locking key", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);           // without a ROM its notice covers the page
  await showKeyboard(page);
  await page.evaluate(RECORD_KEYS);
  const caps = await centerOf(page, keySel("CapsLock"));
  const a = await centerOf(page, keySel("KeyA"));

  await clickAt(page, caps);
  await clickAt(page, a); await page.sleep(100);
  assert.equal(await page.evaluate("PCE_MAC_KEYBOARD.isToggleDown('CapsLock')"), true);
  assert.deepEqual(await page.evaluate("[document.querySelector('#macKeyboard [data-code=\"CapsLock\"]').classList.contains('locked'), document.querySelector('#macKeyboard [data-code=\"CapsLock\"]').getAttribute('aria-pressed')]"), [true, "true"]);
  await clickAt(page, caps);

  assert.equal(await page.evaluate("PCE_MAC_KEYBOARD.isToggleDown('CapsLock')"), false);
  assert.deepEqual(await page.evaluate("window.__keys"), ["down:CapsLock", "down:KeyA", "up:KeyA", "up:CapsLock"]);
  await page.close();
});

test("a key held on the real keyboard lights its on-screen key", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await showKeyboard(page);
  await page.evaluate("document.getElementById('screen').focus(); true");
  await page.key("rawKeyDown", "KeyQ", "q", 81);
  await page.waitFor("document.querySelector('" + keySel("KeyQ").replace(/'/g, "\\'") + "').classList.contains('pressed')", 3000, "lit");
  await page.key("keyUp", "KeyQ", "q", 81);
  await page.waitFor("!document.querySelector('" + keySel("KeyQ").replace(/'/g, "\\'") + "').classList.contains('pressed')", 3000, "dark again");
  await page.close();
});

test("on-screen keys reach the Finder: command then A, command then O open two windows", async function () {
  const page = await openPage();
  await bootToFinder(page);
  await showKeyboard(page);
  const command = await centerOf(page, keySel("AltLeft"));
  for (const code of ["KeyA", "KeyO"]) {
    await clickAt(page, command);
    const p = await centerOf(page, keySel(code));
    await page.mouse("mouseMoved", p.x, p.y);
    await page.mouse("mousePressed", p.x, p.y, "left"); await page.sleep(150);
    await page.mouse("mouseReleased", p.x, p.y, "left"); await page.sleep(500);
  }
  await page.waitFor("(async function(){ await __shot(); return __dark(0,20,512,342) < 0.3; })()", 15000, "two white windows");
  await page.close();
}, "disk");

// ---- the published site ----

test("the site from make-dist.sh works under a subpath, as on GitHub Pages: redirect, core, a running machine", async function () {
  const os = require("node:os");
  const http = require("node:http");
  const { spawnSync } = require("node:child_process");
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-site-"));
  const made = spawnSync("bash", [path.join(__dirname, "..", "..", "scripts", "make-dist.sh")],
    { env: Object.assign({}, process.env, { PCE_MAC_DIST_DIR: dist }), encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  // A plain static server, like Pages: the site under /pce_MAC/, no special headers.
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png",
    ".woff2": "font/woff2", ".glsl": "text/plain", ".svg": "image/svg+xml" };
  const requested = [];
  const server = http.createServer(function (req, res) {
    const url = decodeURIComponent(req.url.split("?")[0]);
    requested.push(url);
    if (url.indexOf("/pce_MAC/") !== 0) { res.writeHead(404); res.end(); return; }
    let file = path.join(dist, url.slice("/pce_MAC/".length));
    if (file.endsWith(path.sep) || url === "/pce_MAC/") file = path.join(file, "index.html");
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
  await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
  const page = await chrome.openPage("http://127.0.0.1:" + server.address().port + "/pce_MAC/");
  openPages.add(page);
  try {
    await page.waitFor("location.pathname === '/pce_MAC/web/index.html' && window.PCE_MAC_APP && document.readyState === 'complete'", 20000, "redirected to the page");
    await page.waitFor("PCE_MAC_APP.ready.then(function () { return true; })", 30000, "worker ready");
    await page.evaluate(PAGE_HELPERS);
    await loadRom(page, FAKE_ROM);
    await page.sleep(500);
    assert.ok(await page.evaluate("PCE_MAC_APP.getCounters().then(function(c){ return c.clock > 0; })"), "the machine runs");
    assert.deepEqual(requested.filter(function (u) { return u.indexOf("/pce_MAC/") !== 0 && u !== "/favicon.ico"; }), [], "nothing outside the subpath");
    assert.ok(requested.indexOf("/pce_MAC/build/out/pce_mac_core.wasm") >= 0, "the core came from the site");
    await noPageErrors(page);
  } finally {
    openPages.delete(page);
    await page.close();
    server.close();
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

// ---- SCSI hard disks ----

const HD_LIST = "PCE_MAC_HD_LIBRARY.list().then(function(l){return l.map(function(d){return d.name;});})";
function hdItemButton(name, cls) {
  return "Array.from(document.querySelectorAll('#hardDiskPanel .hd-item')).filter(function(li){return li.querySelector('.hd-item-name').textContent===" + JSON.stringify(name) + ";})[0].querySelector('." + cls + "')";
}
function bytesExpr(bytes) { return "Uint8Array.from(atob('" + Buffer.from(bytes).toString("base64") + "'),function(c){return c.charCodeAt(0);})"; }
function userHardDisk() { return fs.readFileSync(H.HARD_DISK); }
const REFUSED = "function(p){ return p.then(function(){ return 'accepted'; }, function(e){ return e.message; }); }";

test("hard disks: a disk mounted on the running machine waits for a restart, then it is attached", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);

  const r = await page.evaluate("PCE_MAC_APP.mountHardDisk(0, new Uint8Array(1024 * 1024), 'web.img')");

  assert.deepEqual(r, { ok: true, pending: true });
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(0)"), { disk: null, pending: { action: "mount", name: "web.img" } });
  await page.evaluate("PCE_MAC_APP.powerCycle()");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(0).disk !== null", 10000, "disk applied");
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(0)"), { disk: { name: "web.img", size: 1024 * 1024, modified: false, writes: 0 }, pending: null });
  await noPageErrors(page);
  await page.close();
});

test("hard disks: flushHardDisk returns the image, and an unmounted disk is handed back at the restart", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("PCE_MAC_APP.mountHardDisk(1, new Uint8Array(4096).fill(0x42), 'back.img').then(function(){ return PCE_MAC_APP.reset(); })");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(1).disk !== null", 10000, "disk applied");
  const flushed = await page.evaluate("PCE_MAC_APP.flushHardDisk(1).then(function(h){ return { name: h.name, size: h.bytes.length, head: Array.from(h.bytes.subarray(0, 2)) }; })");
  assert.deepEqual(flushed, { name: "back.img", size: 4096, head: [0x42, 0x42] });

  await page.evaluate("window.__released = []; PCE_MAC_APP.onHardDiskReleased(function(e){ window.__released.push({ unit: e.unit, name: e.name, size: e.bytes.length }); }); true");
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.unmountHardDisk(1)"), { ok: true, pending: true });
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(1).pending"), { action: "unmount" });
  await page.evaluate("PCE_MAC_APP.reset()");
  await page.waitFor("window.__released.length === 1", 10000, "released event");
  assert.deepEqual(await page.evaluate("window.__released[0]"), { unit: 1, name: "back.img", size: 4096 });
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(1)"), { disk: null, pending: null });
  await page.close();
});

test("hard disks: snapshots are refused while a hard disk is mounted or about to be", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("PCE_MAC_APP.saveSnapshot().then(function(s){ window.__snap = s; return true; })");
  await page.evaluate("PCE_MAC_APP.mountHardDisk(0, new Uint8Array(1024), 'snap.img')");

  assert.match(await page.evaluate("(" + REFUSED + ")(PCE_MAC_APP.saveSnapshot())"), /hard disk is mounted/, "pending mount");
  await page.evaluate("PCE_MAC_APP.reset()");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(0).disk !== null", 10000, "disk applied");
  assert.match(await page.evaluate("(" + REFUSED + ")(PCE_MAC_APP.saveSnapshot())"), /hard disk is mounted/, "mounted");
  const hash = await page.evaluate("PCE_MAC_APP.pause().then(function(){ return PCE_MAC_APP.getStateHash(); })");
  assert.match(await page.evaluate("(" + REFUSED + ")(PCE_MAC_APP.loadSnapshot(window.__snap))"), /hard disk is mounted/, "loading too");
  assert.equal(await page.evaluate("PCE_MAC_APP.getStateHash()"), hash, "the refused load left the machine alone");
  await page.close();
});

test("the hard-disk panel: a blank disk is created, mounting asks to restart, and either unit can be used", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("__click('btnHardDisks')");
  assert.equal(await page.evaluate("document.getElementById('hardDiskPanel').hidden"), false);
  await page.evaluate("(function(){var p=document.getElementById('hardDiskPanel');p.querySelector('.hd-new-name').value='Work.img';p.querySelector('.hd-size').value='20';p.querySelector('.hd-create').click();return true;})()");
  await page.waitFor(hdItemButton("Work.img", "hd-mount-6") + " !== undefined", 5000, "the disk is listed");
  assert.deepEqual(await page.evaluate(HD_LIST), ["Work.img"]);
  assert.equal(await page.evaluate("PCE_MAC_HD_LIBRARY.list().then(function(l){return l[0].size;})"), 20 * 1024 * 1024);
  assert.match(await page.evaluate("document.querySelector('#hardDiskPanel .hd-status').textContent"), /blank\). Mount it and initialize it in the Mac/);
  assert.equal(await page.evaluate(hdItemButton("Work.img", "hd-mount-5") + ".disabled"), false, "SCSI ID 5 is offered with ID 6 empty");

  await page.evaluate(hdItemButton("Work.img", "hd-mount-5") + ".click()");
  await page.waitFor("document.querySelector('#hardDiskPanel .hd-restart-dialog').open", 5000, "the restart dialog");
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(1).pending"), { action: "mount", name: "Work.img" });
  assert.match(await page.evaluate("document.querySelector('#hardDiskPanel .hd-restart-text').textContent"), /SCSI ID 5 when the machine restarts/);
  await page.evaluate("document.querySelector('#hardDiskPanel .hd-restart-now').click()");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(1).disk && PCE_MAC_APP.getHardDiskInfo(1).disk.name === 'Work.img'", 15000, "ID 5 after the restart");
  assert.equal(await page.evaluate("document.querySelector('#hardDiskPanel .hd-restart-dialog').open"), false);
  assert.equal(await page.evaluate("document.querySelector('#hardDiskPanel .hd-unit[data-unit=\"1\"] .hd-unit-name').textContent"), "Work.img");
  assert.equal(await page.evaluate(hdItemButton("Work.img", "hd-mount-6") + ".disabled"), true, "one disk is not in both units");

  // Later leaves the change waiting; the unit can be emptied (no order between the units).
  await page.evaluate("document.querySelector('#hardDiskPanel .hd-unit[data-unit=\"1\"] .hd-unmount').click()");
  await page.waitFor("document.querySelector('#hardDiskPanel .hd-restart-dialog').open", 5000, "the restart dialog again");
  await page.evaluate("document.querySelector('#hardDiskPanel .hd-restart-later').click()");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(1).pending !== null", 5000, "waits");
  assert.deepEqual(await page.evaluate("PCE_MAC_APP.getHardDiskInfo(1).pending"), { action: "unmount" });
  assert.match(await page.evaluate("document.querySelector('#hardDiskPanel .hd-unit[data-unit=\"1\"] .hd-unit-meta').textContent"), /removed after a restart/);

  // The snapshot panel explains why it cannot save.
  await page.evaluate("__click('btnSnapshots')");
  await page.evaluate("document.querySelector('#snapshotPanel .snapshot-save-btn').click()");
  await page.waitFor("/hard disk/.test(document.querySelector('#snapshotPanel .snapshot-status').textContent)", 5000, "snapshot refused");
  await noPageErrors(page);
  await page.close();
});

test("the hard-disk panel: an upload that is not a Mac hard disk is kept, with a note on why the Mac cannot use it", async function () {
  const page = await openPage();
  await page.evaluate("__click('romNoticeClose')");
  await page.evaluate("__click('btnHardDisks')");
  await page.evaluate("(function(){var b=new Uint8Array(4096).fill(0x5a);var dt=new DataTransfer();dt.items.add(new File([b],'Odd.img'));" +
    "var i=document.querySelector('#hardDiskPanel .hd-upload-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()");
  await page.waitFor("/Added Odd.img/.test(document.querySelector('#hardDiskPanel .hd-status').textContent)", 5000, "added");
  assert.equal(await page.evaluate("document.querySelector('#hardDiskPanel .hd-status').textContent"), "Added Odd.img; it does not look like a Mac hard disk.");
  await page.evaluate("(function(){var dt=new DataTransfer();dt.items.add(new File([new Uint8Array(1000)],'Bad.img'));" +
    "var i=document.querySelector('#hardDiskPanel .hd-upload-input');i.files=dt.files;i.dispatchEvent(new Event('change'));return true;})()");
  await page.waitFor("/multiple of 512 bytes/.test(document.querySelector('#hardDiskPanel .hd-status').textContent)", 5000, "refused");
  assert.deepEqual(await page.evaluate(HD_LIST), ["Odd.img"]);
  await page.close();
});

test("hard disks in both units come back after a reload, attached before the machine starts", async function () {
  const page = await openPage();
  await loadRom(page, FAKE_ROM);
  await page.evaluate("(async function(){var L=PCE_MAC_HD_LIBRARY;var a=await L.add('Keep 6.img',new Uint8Array(2048));var b=await L.add('Keep 5.img',new Uint8Array(4096));" +
    "await PCE_MAC_HD_UI.mount(0,a.id);await PCE_MAC_HD_UI.mount(1,b.id);return true;})()");
  assert.deepEqual(await page.evaluate("PCE_MAC_HD_LIBRARY.getMounts().then(function(m){return m.map(Boolean);})"), [true, true]);
  await page.sleep(300);                       // let IndexedDB finish
  await page.close(true);

  const again = await openPage();
  await again.waitFor("PCE_MAC_APP.getHardDiskInfo(0).disk !== null && PCE_MAC_APP.getHardDiskInfo(1).disk !== null", 15000, "both back");
  assert.deepEqual(await again.evaluate("[PCE_MAC_APP.getHardDiskInfo(0).disk.name, PCE_MAC_APP.getHardDiskInfo(1).disk.name, PCE_MAC_APP.getHardDiskInfo(0).pending, PCE_MAC_APP.getHardDiskInfo(1).pending]"),
    ["Keep 6.img", "Keep 5.img", null, null], "attached at once, no restart pending");
  await again.close();
});

test("the SCSI ID 6 light shows the Mac reading its disk at start-up and goes off; ID 5 stays dark", async function () {
  const page = await openPage();
  const led = function (u) { return "document.querySelector('#hardDiskPanel .hd-led[data-unit=\"" + u + "\"]')"; };
  await page.evaluate("window.__hda=[];PCE_MAC_APP.onHardDiskActivity(function(a){window.__hda.push(a.unit+a.operation);});" +
    "window.__lit5=false;new MutationObserver(function(){if(" + led(1) + ".classList.contains('active'))window.__lit5=true;}).observe(" + led(1) + ",{attributes:true});true");
  assert.equal(await page.evaluate(led(0) + ".className"), "disklib-mounted-activity hd-led", "dark before any disk");
  await page.evaluate("PCE_MAC_HD_LIBRARY.add('HD20.img', " + bytesExpr(userHardDisk()) + ").then(function(d){ return PCE_MAC_HD_UI.mount(0, d.id); })");

  await loadRom(page, romBytes());

  await page.waitFor(led(0) + ".classList.contains('active') && " + led(0) + ".classList.contains('disklib-activity-read')", 15000, "ID 6 light reading");
  assert.equal(await page.evaluate(led(0) + ".title"), "Reading");
  await page.waitFor("!" + led(0) + ".classList.contains('active')", 15000, "the light goes off once the Mac stops reading");
  assert.equal(await page.evaluate("window.__hda.indexOf('0read') >= 0"), true, "the proxy reported reads on unit 0");
  assert.equal(await page.evaluate("window.__hda.some(function(a){return a.charAt(0)==='1';})"), false, "nothing on unit 1");
  assert.equal(await page.evaluate("window.__lit5"), false, "the ID 5 light never lit");
  await noPageErrors(page);
  await page.close();
}, "hd");

test("hard disks: the Finder's writes to the hard disk are saved in the library once the Mac is quiet", async function () {
  const page = await openPage();
  await page.evaluate("PCE_MAC_HD_LIBRARY.add('HD20.img', " + bytesExpr(userHardDisk()) + ").then(function(d){ window.__hid = d.id; window.__saved = d.savedAt; return PCE_MAC_HD_UI.mount(0, d.id); })");

  await bootToFinder(page);

  await page.waitFor("PCE_MAC_HD_LIBRARY.get(window.__hid).then(function(r){ return r.savedAt > window.__saved; })", 20000, "saved in the library");
  await page.waitFor("PCE_MAC_APP.getHardDiskInfo(0).disk.modified === false", 10000, "nothing left unsaved");
  const changed = await page.evaluate("PCE_MAC_HD_LIBRARY.get(window.__hid).then(function(r){ var o=" + bytesExpr(userHardDisk()) + "; for (var i=0;i<o.length;i++) if (o[i]!==r.bytes[i]) return true; return false; })");
  assert.equal(changed, true, "the stored bytes are the Mac's");
  await noPageErrors(page);
  await page.close();
}, "hd");

test("hard disks go to the server by hand, ask before overwriting, and come back as a new disk", async function () {
  const { startServer } = require("../library/remote_test_support.js");
  const crypto = require("node:crypto");
  const remote = await startServer({ cors: true });
  const page = await openPage();
  const SHA = function (expr) {
    return "Promise.resolve(" + expr + ").then(function(b){return crypto.subtle.digest('SHA-256',b);})" +
      ".then(function(h){return Array.from(new Uint8Array(h)).map(function(x){return x.toString(16).padStart(2,'0');}).join('');})";
  };
  const serverSha = function () { return crypto.createHash("sha256").update(remote.files.get("harddisks/Work.img").body).digest("hex"); };
  const status = "document.querySelector('#hardDiskPanel .hd-status').textContent";
  try {
    await page.evaluate("__click('romNoticeClose')");
    await page.evaluate("__click('btnHardDisks')");
    await page.evaluate("(function(){var p=document.getElementById('hardDiskPanel');p.querySelector('.hd-new-name').value='Work.img';p.querySelector('.hd-size').value='20';p.querySelector('.hd-create').click();return true;})()");
    await page.waitFor(hdItemButton("Work.img", "hd-to-server") + " !== undefined", 5000, "the disk is listed");
    assert.deepEqual(await page.evaluate("[document.querySelector('#hardDiskPanel .hd-from-server').disabled, " + hdItemButton("Work.img", "hd-to-server") + ".disabled]"),
      [true, true], "no server buttons before remote sync is connected");

    await page.evaluate("document.querySelector('.disklib-remote-btn').click()");
    await page.evaluate("(function(){var d=document.querySelector('.remoteSyncDialog');" +
      "function set(c,v){var e=d.querySelector(c);e.value=v;e.dispatchEvent(new Event('input'));}" +
      "set('.remote-url','" + remote.url + "');set('.remote-user','leo');set('.remote-password','secret');" +
      "d.querySelector('.remote-connect').click();return true;})()");
    await page.waitFor("!document.querySelector('#hardDiskPanel .hd-from-server').disabled && !" + hdItemButton("Work.img", "hd-to-server") + ".disabled", 15000, "server buttons enabled once connected");

    // A new upload creates harddisks/Work.img with the library's bytes.
    await page.evaluate(hdItemButton("Work.img", "hd-to-server") + ".click()");
    await page.waitFor(status + " === 'Uploaded Work.img on the server.'", 15000, "uploaded");
    const id = "PCE_MAC_HD_LIBRARY.list().then(function(l){return l.filter(function(d){return d.name==='Work.img';})[0].id;})";
    const librarySha = SHA(id + ".then(function(i){return PCE_MAC_HD_LIBRARY.get(i);}).then(function(r){return r.bytes;})");
    assert.equal(serverSha(), await page.evaluate(librarySha));

    // Same name again: the user is asked; No leaves the server alone.
    const puts = remote.stats.puts;
    await page.evaluate("window.confirm=function(m){window.__asked=m;return false;};" + hdItemButton("Work.img", "hd-to-server") + ".click()");
    await page.waitFor(status + " === 'Not uploaded: the server keeps its Work.img.'", 15000, "declined");
    assert.match(await page.evaluate("window.__asked"), /already has Work\.img \(20 MB,/);
    assert.equal(remote.stats.puts, puts, "nothing was written");

    // The disk changes in the library; Yes replaces the server's copy.
    await page.evaluate(id + ".then(function(i){return PCE_MAC_HD_LIBRARY.get(i).then(function(r){var b=new Uint8Array(r.bytes);b[b.length-1]=0x5a;return PCE_MAC_HD_LIBRARY.save(i,b);});})");
    await page.evaluate("window.confirm=function(){return true;};" + hdItemButton("Work.img", "hd-to-server") + ".click()");
    await page.waitFor(status + " === 'Replaced Work.img on the server.'", 15000, "replaced");
    assert.equal(remote.files.get("harddisks/Work.img").body[20 * 1024 * 1024 - 1], 0x5a);
    assert.equal(serverSha(), await page.evaluate(librarySha));

    // From server lists the folder; adding the disk makes a new library disk with its bytes.
    await page.evaluate("document.querySelector('#hardDiskPanel .hd-from-server').click()");
    await page.waitFor("document.querySelector('#hardDiskPanel .hd-server-dialog').open", 15000, "the server dialog");
    assert.deepEqual(await page.evaluate("Array.from(document.querySelectorAll('#hardDiskPanel .hd-server-item')).map(function(li){return [li.querySelector('.hd-item-name').textContent, li.querySelector('.hd-item-meta').textContent.split('  |  ')[0]];})"),
      [["Work.img", "20 MB"]]);
    await page.evaluate("document.querySelector('#hardDiskPanel .hd-server-item .hd-server-add').click()");
    await page.waitFor(status + " === 'Added Work (2).img from the server.'", 15000, "added from the server");
    assert.equal(await page.evaluate("document.querySelector('#hardDiskPanel .hd-server-dialog').open"), false);
    assert.deepEqual(await page.evaluate(HD_LIST), ["Work (2).img", "Work.img"]);
    const copySha = SHA("PCE_MAC_HD_LIBRARY.list().then(function(l){return PCE_MAC_HD_LIBRARY.get(l.filter(function(d){return d.name==='Work (2).img';})[0].id);}).then(function(r){return r.bytes;})");
    assert.equal(await page.evaluate(copySha), serverSha());
    await noPageErrors(page);
  } finally {
    await page.close();
    remote.server.close();
  }
});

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
