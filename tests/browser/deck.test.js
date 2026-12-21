"use strict";
// Tests of web/deck.html (the Neon Deck page) in a real (headless) Chrome.
//
// Usage:  node tests/browser/deck.test.js [--only=text]
// Requirements: as tests/browser/browser.test.js (scripts/build-core.sh already run and
// Chrome/Chromium installed, or CHROME=/path/to/browser). It starts its own server.
//
// The deck draws on a p5 canvas, so tests read its state through the page globals:
// PCE_MAC_APP (the machine proxy), PCE_MACDeckMachine (the bridge), PCE_MACDeckPanels (the
// panels), PCE_MACDeckHardDisks, PCE_MACDeckTelemetry and DeckAppMainLoop (Neon Deck).
// Input goes through real mouse and key events where the behavior is about input.
//
// Tests marked "needs the ROM and the System disk" use the user's files in roms/user/ and
// print NOT RUN without them. The others use the fake 128 KB ROM of browser.test.js: the
// page accepts it and the CPU runs a loop forever.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { start } = require("../../scripts/serve.js");
const { launch } = require("./cdp.js");
const H = require("../core/harness.js");
const MacImage = require("../../web/js/core/mac_image.js");

const tests = [];
function test(name, fn, needs) { tests.push({ name: name, fn: fn, needs: needs || null }); }

let base = "";
let chrome = null;

// The 68000 reads its first stack pointer and PC from the ROM; at 0x400008 "BRA.S *"
// loops forever (the same fake ROM as browser.test.js).
const FAKE_ROM = (function () {
  const b = Buffer.alloc(131072, 0xff);
  b.set([0x00, 0x01, 0xab, 0xcc, 0x00, 0x40, 0x00, 0x08, 0x60, 0xfe], 0);
  return b;
})();

function blankImage(name) { return Buffer.from(MacImage.createBlankFloppy({ name: name || "Blank" })); }

const PAGE_HELPERS = `
  window.__file = function (name, b64) {
    return new File([Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); })], name);
  };
  // The client point at the center of a panel (p5 canvas coordinates + canvas offset).
  window.__panelCenter = function (key) {
    var p = DeckAppMainLoop.layoutManager.getDrawablePanels().find(function (q) { return q.key === key; });
    var c = document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect();
    return { x: c.left + p.x + p.w / 2, y: c.top + p.y + p.h / 2 };
  };
  window.__canvasPoint = function (x, y) {
    var c = document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect();
    return { x: c.left + x, y: c.top + y };
  };
  // DECK TOOLS ("tools") is Neon Deck's own panel; the presets do not hide it.
  window.__visible = function () {
    return DeckAppMainLoop.layoutManager.getDrawablePanels().map(function (p) { return p.key; }).sort().join(',');
  };
  // Records what the deck sends to the machine's keyboard and mouse.
  window.__spyInput = function () {
    var a = PCE_MAC_APP, down = a.onKeyDown, up = a.onKeyUp, mouse = a.mouse;
    window.__keys = []; window.__mouse = [];
    a.onKeyDown = function (c) { __keys.push('down:' + c); return down.call(a, c); };
    a.onKeyUp = function (c) { __keys.push('up:' + c); return up.call(a, c); };
    a.mouse = function (dx, dy, b) { __mouse.push([dx, dy, b]); return mouse.call(a, dx, dy, b); };
    return true;
  };
  window.__feed = [];
  PCE_MACDeckMachine.setLogSink(function (e) { __feed.push(e.source + ': ' + e.message); });
  window.__shot = async function () { window.__last = await PCE_MAC_APP.captureScreenshot(); return [window.__last.width, window.__last.height]; };
  window.__dark = function (x0, y0, x1, y1) {
    const s = window.__last; let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (s.rgb[(y * s.width + x) * 3] < 128) n++;
    return n / ((x1 - x0) * (y1 - y0));
  };
  true;
`;

// Pages open with the CRT filter off (headless Chrome renders WebGL in software). Pages a
// test leaves open (because it failed) are closed by the runner.
const openPages = new Set();

async function openDeck(query) {
  const page = await chrome.openPage(base + "/web/deck.html" + (query === undefined ? "?crt=0" : query));
  openPages.add(page);
  const close = page.close;
  page.close = function (keepData) { openPages.delete(page); return close(keepData); };
  await page.waitFor("document.readyState === 'complete' && window.PCE_MAC_APP && window.PCE_MACDeckPanels && DeckAppMainLoop.layoutManager", 20000, "deck loaded");
  await page.waitFor("PCE_MAC_APP.ready.then(function () { return true; })", 30000, "worker ready");
  await page.waitFor("window.PCE_MAC_LIBRARY && PCE_MAC_LIBRARY.isRestored()", 15000, "library restored");
  await page.evaluate(PAGE_HELPERS);
  return page;
}

async function openIndex() {
  const page = await chrome.openPage(base + "/web/index.html?crt=0");
  openPages.add(page);
  const close = page.close;
  page.close = function (keepData) { openPages.delete(page); return close(keepData); };
  await page.waitFor("window.PCE_MAC_APP && document.readyState === 'complete'", 20000, "index loaded");
  await page.waitFor("PCE_MAC_APP.ready.then(function () { return true; })", 30000, "worker ready");
  return page;
}

// Drops a file on a panel through the bridge (the resolver maps the point to the panel).
function dropOn(panelKey, name, bytes) {
  return "(function(){var p=__panelCenter('" + panelKey + "');return PCE_MACDeckMachine.dropFiles([__file(" + JSON.stringify(name) +
    ",'" + Buffer.from(bytes).toString("base64") + "')],p.x,p.y).then(function(){return true;});})()";
}

async function loadFakeRom(page) {
  await page.evaluate(dropOn("screen", "Fake.rom", FAKE_ROM));
  await page.waitFor("PCE_MAC_APP.isRunning()", 30000, "machine running");
}

async function clickCanvas(page, point) {
  await page.mouse("mouseMoved", point.x, point.y);
  await page.mouse("mousePressed", point.x, point.y, "left");
  await page.mouse("mouseReleased", point.x, point.y, "left");
}

async function noPageErrors(page) {
  const bad = page.console.filter(function (l) { return /EXCEPTION|error:/i.test(l); });
  assert.deepEqual(bad, [], "errors in the console");
}

const FINDER = "(async function(){ await __shot(); return __dark(0,1,512,19) < 0.2 && __dark(0,1,512,19) > 0.02 && Math.abs(__dark(0,40,400,300) - 0.5) < 0.02; })()";

// ---- the page ----

test("the deck page loads in English with the WORK preset and no errors", async function () {
  const page = await openDeck();
  const ui = await page.evaluate(`({
    title: document.title, lang: document.documentElement.lang,
    visible: __visible(),
    p5: !!document.querySelector('#cnv canvas.p5Canvas'),
    screenInHost: document.querySelector('#deckScreenHost > canvas#screen') !== null,
    pageKey: window.DeckAppConfig.pageKey,
  })`);
  assert.equal(ui.title, "pce_MAC Neon Deck");
  assert.equal(ui.lang, "en");
  assert.equal(ui.visible, "feed,library,machine,media,panels,screen,snapshots,tools");
  assert.equal(ui.p5, true);
  assert.equal(ui.screenInHost, true);
  assert.equal(ui.pageKey, "pce_mac_deck");
  await page.sleep(500);
  await noPageErrors(page);
  await page.close();
});

test("without a ROM the deck says that the user's ROM is needed, and nothing runs", async function () {
  const page = await openDeck();
  await page.waitFor("/^NO ROM/.test(PCE_MACDeckMachine.statusText())", 10000, "status line");
  const ui = await page.evaluate(`({
    status: PCE_MACDeckMachine.statusText(),
    ready: PCE_MAC_APP.isReady(), running: PCE_MAC_APP.isRunning(),
    online: PCE_MACDeckTelemetry.sample().online,
  })`);
  assert.equal(ui.status, "NO ROM: LOAD A MAC PLUS OR 512KE ROM IN MEDIA");
  assert.deepEqual([ui.ready, ui.running, ui.online], [false, false, false]);
  await page.close();
});

test("panel headers are drawn as a solid tab as wide as the label, not as a full-width band", async function () {
  const page = await openDeck();
  // Only DECK TOOLS stays visible, so that no other panel covers its header.
  const result = await page.evaluate(`(function () {
    var m = DeckAppMainLoop;
    var panels = m.layoutManager.getDrawablePanels();
    var styles = panels.map(function (p) { return p.resolveHeaderStyle ? p.resolveHeaderStyle(m.config.panelHeaderStyle) : 'none'; });
    panels.forEach(function (p) { if (p.key !== 'tools') m.setPanelVisibility(p.key, false); });
    return { pageStyle: m.config.panelHeaderStyle || '', styles: Array.from(new Set(styles)) };
  })()`);
  assert.equal(result.pageStyle, "tab");
  assert.deepEqual(result.styles, ["tab"]);
  await page.sleep(300);
  const px = await page.evaluate(`(function () {
    var p = DeckAppMainLoop.layoutManager.getPanel('tools');
    var c = document.querySelector('#cnv canvas.p5Canvas');
    var d = c.width / c.getBoundingClientRect().width;
    var ctx = c.getContext('2d');
    function at(x, y) { return Array.from(ctx.getImageData(Math.round(x * d), Math.round(y * d), 1, 1).data.slice(0, 3)); }
    var f = UI.panelFrame || UI[p.accent] || UI.line;
    return { frame: [f[0], f[1], f[2]], tab: at(p.x + 4, p.y + 16), band: at(p.x + p.w - 8, p.y + 6),
      body: at(p.x + p.w - 8, p.y + 40) };
  })()`);
  function near(a, b) { return a.every(function (v, i) { return Math.abs(v - b[i]) <= 40; }); }
  assert.ok(near(px.tab, px.frame), "the tab is solid in the frame color: " + px.tab + " vs " + px.frame);
  assert.ok(!near(px.band, px.frame), "right of the tab, above the body, there is no header: " + px.band);
  assert.ok(!near(px.body, px.frame), "the body is not in the frame color: " + px.body);
  await noPageErrors(page);
  await page.close();
});

test("the screen sits in the SCREEN panel with the Mac's aspect and follows the panel", async function () {
  const page = await openDeck();
  await page.sleep(300);
  const box = await page.evaluate(`(function () {
    var r = PCE_MACDeckPanels.screen.rect;
    var host = document.getElementById('deckScreenHost');
    var c = document.getElementById('screen').getBoundingClientRect();
    return { rect: r, left: parseInt(host.style.left, 10), top: parseInt(host.style.top, 10), w: parseInt(host.style.width, 10),
      h: parseInt(host.style.height, 10), cw: c.width, ch: c.height, display: host.style.display };
  })()`);
  assert.deepEqual([box.left, box.top, box.w, box.h], [box.rect.x, box.rect.y, box.rect.w, box.rect.h]);
  assert.ok(Math.abs(box.cw / box.ch - 512 / 342) < 0.01, "aspect " + (box.cw / box.ch));
  assert.ok(box.cw >= box.rect.w - 1 || box.ch >= box.rect.h - 1, "the picture fills the width or the height");
  assert.equal(box.display, "");
  // Hiding the panel hides the screen.
  await page.evaluate("DeckAppMainLoop.setPanelVisibility('screen', false); true");
  await page.waitFor("document.getElementById('deckScreenHost').style.display === 'none'", 3000, "screen hidden");
  await page.evaluate("DeckAppMainLoop.setPanelVisibility('screen', true); true");
  await page.waitFor("document.getElementById('deckScreenHost').style.display === ''", 3000, "screen shown again");
  await page.close();
});

test("a panel moved over the screen is cut out of the screen; a popup hides the screen", async function () {
  const page = await openDeck();
  await page.sleep(300);
  assert.equal(await page.evaluate("document.getElementById('deckScreenHost').style.clipPath"), "", "no cut at first");
  // The DATA FEED comes after the screen in the drawing order, so it is above it.
  await page.evaluate(`(function () {
    var p = DeckAppMainLoop.layoutManager.getDrawablePanels().find(function (q) { return q.key === 'feed'; });
    var s = PCE_MACDeckPanels.screen.rect;
    p.x = s.x + 20; p.y = s.y + 30; DeckAppMainLoop.syncPanelBoundComponents(); return true;
  })()`);
  await page.waitFor("/evenodd/.test(document.getElementById('deckScreenHost').style.clipPath)", 3000, "clip path");
  assert.match(await page.evaluate("document.getElementById('deckScreenHost').style.clipPath"), /M 20 30 H /);
  await page.evaluate("window.__answer = window.NeonDeck.confirm({ title: 'TEST', message: 'Hello' }); true");
  await page.waitFor("document.getElementById('deckScreenHost').style.display === 'none'", 3000, "hidden under the popup");
  await page.evaluate("DeckAppMainLoop.popupManager.close(false); true");
  await page.waitFor("document.getElementById('deckScreenHost').style.display === ''", 3000, "shown after the popup");
  await page.close();
});

// ---- input ----

test("keys typed on the screen reach the Mac, not a deck text field; keys the Mac lacks are not sent", async function () {
  const page = await openDeck();
  await page.evaluate("__spyInput()");
  // A deck text field with the focus, and the screen with the keyboard focus.
  await page.evaluate("PCE_MACDeckPanels.library.nameInput.focused = true; document.getElementById('screen').focus(); true");
  await page.key("keyDown", "KeyA", "a", 65);
  await page.key("keyUp", "KeyA", "a", 65);
  await page.key("rawKeyDown", "F5", "F5", 116);
  await page.key("keyUp", "F5", "F5", 116);
  await page.sleep(200);
  assert.deepEqual(await page.evaluate("__keys"), ["down:KeyA", "up:KeyA"]);
  assert.equal(await page.evaluate("PCE_MACDeckPanels.library.nameInput.getValue()"), "");
  await page.close();
});

test("a click on the screen blurs the deck text fields and gives the screen the focus", async function () {
  const page = await openDeck();
  await page.evaluate("PCE_MACDeckPanels.library.nameInput.focused = true; true");
  await clickCanvas(page, await page.evaluate("__panelCenter('screen')"));
  await page.waitFor("document.activeElement === document.getElementById('screen')", 3000, "screen focused");
  assert.equal(await page.evaluate("PCE_MACDeckPanels.library.nameInput.focused"), false);
  await page.close();
});

test("leaving the window lets go of the physical keys, not of the keys held on the deck keyboard", async function () {
  const page = await openDeck();
  await page.evaluate("__spyInput(); document.getElementById('screen').focus(); true");
  await page.key("rawKeyDown", "KeyQ", "q", 81);
  await page.evaluate("PCE_MACDeckMachine.virtualKey(true, 'KeyW'); window.dispatchEvent(new Event('blur')); true");
  await page.sleep(100);
  assert.deepEqual(await page.evaluate("__keys"), ["down:KeyQ", "down:KeyW", "up:KeyQ"]);
  await page.close();
});

test("the KEYBOARD launcher opens the keyboard on top of the library, which is in the same place", async function () {
  const page = await openDeck();
  const launcher = await page.evaluate("(function(){var b=PCE_MACDeckPanels.panels.launchers.find(function(l){return l.label==='KEYBOARD';});return __canvasPoint(b.x+b.w/2,b.y+b.h/2);})()");
  await clickCanvas(page, launcher);
  await page.waitFor("DeckAppMainLoop.isPanelVisible('keyboard')", 3000, "keyboard shown");
  const top = await page.evaluate("(function(){var c=__panelCenter('keyboard');var r=document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect();" +
    "return [DeckAppMainLoop.layoutManager.findTopPanel(c.x-r.left,c.y-r.top).key, PCE_MACDeckPanels.resolveDrop(__panelCenter('library').x,__panelCenter('library').y)," +
    "DeckAppMainLoop.panelWidgets[DeckAppMainLoop.panelWidgets.length-1].key];})()");
  // On top for drawing and clicks; a file dropped there does not go to the library below.
  assert.deepEqual(top, ["keyboard", null, "keyboard"]);
  // The library opened again from its launcher comes back on top.
  await clickCanvas(page, await page.evaluate("(function(){var b=PCE_MACDeckPanels.panels.launchers.find(function(l){return l.label==='FLOPPY LIBRARY';});return __canvasPoint(b.x+b.w/2,b.y+b.h/2);})()"));
  await page.waitFor("!DeckAppMainLoop.isPanelVisible('library')", 3000, "library closed");
  await clickCanvas(page, await page.evaluate("(function(){var b=PCE_MACDeckPanels.panels.launchers.find(function(l){return l.label==='FLOPPY LIBRARY';});return __canvasPoint(b.x+b.w/2,b.y+b.h/2);})()"));
  await page.waitFor("DeckAppMainLoop.isPanelVisible('library')", 3000, "library shown");
  assert.deepEqual(await page.evaluate("PCE_MACDeckPanels.resolveDrop(__panelCenter('keyboard').x, __panelCenter('keyboard').y)"), { kind: "library", folderId: "root" });
  await page.close();
});

test("the deck keyboard sends key codes; shift holds for one key; caps lock stays down; hiding it lets go", async function () {
  const page = await openDeck();
  // Shown alone in the low row, without the library (in the same place) above it.
  await page.evaluate("__spyInput(); DeckAppMainLoop.setPanelVisibility('library', false); DeckAppMainLoop.setPanelVisibility('keyboard', true); true");
  await page.waitFor("PCE_MACDeckPanels.keyboard.rects.length > 0 && PCE_MACDeckPanels.keyboard.rects[0].w > 5", 3000, "keyboard laid out");
  const keyPoint = function (code) {
    return page.evaluate("(function(){var r=PCE_MACDeckPanels.keyboard.rects.find(function(k){return k.key.code==='" + code + "';});return __canvasPoint(r.x+r.w/2,r.y+r.h/2);})()");
  };
  await clickCanvas(page, await keyPoint("ShiftLeft"));
  await clickCanvas(page, await keyPoint("KeyA"));
  await clickCanvas(page, await keyPoint("KeyB"));
  assert.deepEqual(await page.evaluate("__keys"), ["down:ShiftLeft", "down:KeyA", "up:KeyA", "up:ShiftLeft", "down:KeyB", "up:KeyB"]);
  await page.evaluate("__keys.length = 0; true");
  await clickCanvas(page, await keyPoint("CapsLock"));
  await clickCanvas(page, await keyPoint("KeyC"));
  assert.deepEqual(await page.evaluate("__keys"), ["down:CapsLock", "down:KeyC", "up:KeyC"], "caps lock stays down");
  // Command locked (two quick taps), then the panel is hidden: both modifiers let go.
  const command = await keyPoint("AltLeft");
  await clickCanvas(page, command);
  await clickCanvas(page, command);
  await page.evaluate("__keys.length = 0; DeckAppMainLoop.setPanelVisibility('keyboard', false); true");
  await page.waitFor("__keys.length === 2", 3000, "keys released");
  assert.deepEqual((await page.evaluate("__keys")).sort(), ["up:AltLeft", "up:CapsLock"]);
  await page.close();
});

test("a click on the running screen captures the mouse; the Mac gets the movement and the button", async function () {
  const page = await openDeck();
  await loadFakeRom(page);
  await page.evaluate("__spyInput()");
  const center = await page.evaluate("__panelCenter('screen')");
  await clickCanvas(page, center);
  await page.waitFor("document.pointerLockElement === document.getElementById('screen')", 5000, "pointer captured");
  assert.equal(await page.evaluate("PCE_MACDeckMachine.isMouseCaptured()"), true);
  await page.mouse("mouseMoved", center.x + 30, center.y + 10);
  await page.mouse("mousePressed", center.x + 30, center.y + 10, "left");
  await page.mouse("mouseReleased", center.x + 30, center.y + 10, "left");
  await page.waitFor("__mouse.some(function (m) { return m[2] === 1; }) && __mouse[__mouse.length - 1][2] === 0", 3000, "button down and up");
  const moves = await page.evaluate("__mouse.filter(function (m) { return m[0] !== 0 || m[1] !== 0; })");
  assert.ok(moves.length > 0, "the movement reached the Mac");
  await page.close();
});

// ---- presets, panels and shared settings ----

test("presets: STORAGE shows the hard disks and remote sync; the choice is remembered", async function () {
  let page = await openDeck();
  await page.evaluate("PCE_MACDeckPanels.panels.presetSelect.setValue('storage'); true");
  await page.waitFor("__visible() === 'harddisks,library,machine,media,panels,remote,screen,tools'", 3000, "STORAGE panels");
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_deck_layout_preset')"), "storage");
  await page.evaluate("PCE_MACDeckPanels.applyLayoutPreset('emulation'); true");
  await page.waitFor("__visible() === 'machine,media,panels,screen,telemetry,tools'", 3000, "EMULATION panels");
  await page.close(true);
  page = await openDeck();
  assert.equal(await page.evaluate("__visible()"), "machine,media,panels,screen,telemetry,tools");
  assert.equal(await page.evaluate("PCE_MACDeckPanels.panels.presetSelect.getValue()"), "emulation");
  await page.close();
});

test("a window smaller than the canvas scrolls to every panel; a large window has no scroll bars", async function () {
  const page = await openDeck();
  const sizes = function () {
    return page.evaluate(`(function () {
      var e = document.scrollingElement, c = document.querySelector('#cnv canvas.p5Canvas');
      return { scrollW: e.scrollWidth, scrollH: e.scrollHeight, clientW: e.clientWidth, clientH: e.clientHeight,
        canvasW: c.width / (window.devicePixelRatio || 1), canvasH: c.height / (window.devicePixelRatio || 1) };
    })()`);
  };
  try {
    await page.setViewport(1000, 700);
    await page.waitFor("document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect().height >= PCE_MACDeckLogic.MIN_CANVAS.h", 3000, "minimum canvas");
    await page.evaluate("PCE_MACDeckPanels.applyLayoutPreset('emulation'); true");
    let s = await sizes();
    assert.ok(s.scrollW >= s.canvasW && s.scrollH >= s.canvasH, "the page can scroll over the whole canvas: " + JSON.stringify(s));
    // Scroll to the bottom right: TELEMETRY, the last panel of the side column, is in view;
    // the screen stays on its panel.
    await page.evaluate("window.scrollTo(1e6, 1e6); true");
    const view = await page.evaluate(`(function () {
      var c = document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect();
      var t = DeckAppMainLoop.layoutManager.getPanel('telemetry'), s = PCE_MACDeckPanels.screen.rect;
      var h = document.getElementById('deckScreenHost').getBoundingClientRect();
      return { right: c.left + t.x + t.w, bottom: c.top + t.y + t.h, w: innerWidth, h: innerHeight,
        hostDx: h.left - (c.left + s.x), hostDy: h.top - (c.top + s.y) };
    })()`);
    assert.ok(view.right <= view.w && view.bottom <= view.h, "telemetry in view: " + JSON.stringify(view));
    assert.deepEqual([Math.round(view.hostDx), Math.round(view.hostDy)], [0, 0], "the screen follows the page scroll");
    await page.setViewport(1600, 1000);
    await page.waitFor("document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect().height > PCE_MACDeckLogic.MIN_CANVAS.h", 3000, "larger canvas");
    s = await sizes();
    assert.ok(s.scrollW <= s.clientW && s.scrollH <= s.clientH, "no scroll bars: " + JSON.stringify(s));
  } finally {
    await page.close(true);
  }
});

test("in a small scrolled window a popup opens in view, and the page does not scroll", async function () {
  const page = await openDeck();
  try {
    // Arrange: the canvas is larger than the window; scroll to the bottom right.
    await page.setViewport(600, 400);
    await page.waitFor("document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect().height >= PCE_MACDeckLogic.MIN_CANVAS.h", 3000, "minimum canvas");
    // The scroll bars come after the resize; scroll again when the page is settled.
    await page.evaluate("window.scrollTo(1e6, 1e6); true");
    await page.sleep(500);
    await page.evaluate("window.scrollTo(1e6, 1e6); true");
    await page.sleep(200);
    const before = await page.evaluate("[Math.round(scrollX), Math.round(scrollY)]");
    assert.ok(before[0] > 0 && before[1] > 0, "the page is scrolled: " + before);
    // Act: open an alert.
    await page.evaluate("window.NeonDeck.alert({ title: 'TEST', message: 'Hello' }); true");
    await page.sleep(300);
    const r = await page.evaluate(`(function () {
      var c = document.querySelector('#cnv canvas.p5Canvas').getBoundingClientRect();
      var k = c.width / width, b = DeckAppMainLoop.popupManager.getPopupBounds();
      return { open: DeckAppMainLoop.popupManager.isOpen(), scroll: [Math.round(scrollX), Math.round(scrollY)],
        left: c.left + b.x * k, top: c.top + b.y * k, right: c.left + (b.x + b.w) * k, bottom: c.top + (b.y + b.h) * k,
        w: innerWidth, h: innerHeight };
    })()`);
    await page.evaluate("DeckAppMainLoop.popupManager.close(true); true");
    // Assert: the box is inside the window and the scroll position is the same.
    assert.equal(r.open, true);
    assert.deepEqual(r.scroll, before, "the page did not scroll");
    assert.ok(r.left >= 0 && r.top >= 0 && r.right <= r.w && r.bottom <= r.h, "the popup is in view: " + JSON.stringify(r));
    await noPageErrors(page);
  } finally {
    await page.close(true);
  }
});

test("a setting made on the deck (memory) applies on index.html", async function () {
  let page = await openDeck();
  await page.evaluate("PCE_MACDeckMachine.setRamKB(2048); true");
  assert.equal(await page.evaluate("localStorage.getItem('pce_mac_ram_kb')"), "2048");
  await page.close(true);
  page = await openIndex();
  assert.equal(await page.evaluate("document.getElementById('ramSelect').value"), "2048");
  await page.close();
});

// ---- media ----

test("drops: a ROM on the screen starts the Mac; a floppy on the screen goes into a free drive, on the library into its folder", async function () {
  const page = await openDeck();
  await loadFakeRom(page);
  assert.deepEqual(await page.evaluate("[PCE_MACDeckMachine.state.romChoice, PCE_MACDeckMachine.state.romNames.join(',')]"), ["Fake", "Fake"]);
  await page.evaluate(dropOn("screen", "Games.image", blankImage("Games")));
  await page.waitFor("PCE_MAC_APP.getFloppyInfo(0) && PCE_MAC_APP.getFloppyInfo(0).name === 'Games.image'", 10000, "in the internal drive");
  await page.evaluate(dropOn("library", "Work.image", blankImage("Work")));
  await page.waitFor("PCE_MAC_LIBRARY.listAllFiles().length === 2", 5000, "two library entries");
  const files = await page.evaluate("PCE_MAC_LIBRARY.listFiles().map(function (f) { return f.name + ':' + f.mountedSlot; }).sort()");
  assert.deepEqual(files, ["Games.image:0", "Work.image:-1"]);
  // A panel that takes no files ignores the drop.
  await page.evaluate(dropOn("machine", "Other.image", blankImage("Other")));
  await page.sleep(300);
  assert.equal(await page.evaluate("PCE_MAC_LIBRARY.listAllFiles().length"), 2);
  assert.equal(await page.evaluate("PCE_MACDeckPanels.resolveDrop(__panelCenter('machine').x, __panelCenter('machine').y)"), null);
  await noPageErrors(page);
  await page.close();
});

test("drops: a file dragged from the desktop onto the library panel is added to the library", async function () {
  const page = await openDeck();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pce-mac-deck-"));
  const file = path.join(dir, "Dragged.image");
  fs.writeFileSync(file, blankImage("Dragged"));
  try {
    const p = await page.evaluate("__panelCenter('library')");
    await page.drag("dragEnter", p.x, p.y, [file]);
    await page.drag("dragOver", p.x, p.y, [file]);
    await page.drag("drop", p.x, p.y, [file]);
    await page.waitFor("PCE_MAC_LIBRARY.listAllFiles().map(function (f) { return f.name; }).join() === 'Dragged.image'", 10000, "added");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await page.close();
  }
});

test("floppy library: NEW FLOPPY, a folder, the trash; the Mac's floppy cannot be taken out from the page", async function () {
  const page = await openDeck();
  await loadFakeRom(page);
  await page.evaluate("PCE_MACDeckMachine.createBlankFloppy('Games', 'root').then(function () { return true; })");
  await page.waitFor("PCE_MAC_LIBRARY.listFiles('root').some(function (f) { return f.name === 'Games.image'; })", 5000, "blank floppy");
  await page.evaluate("PCE_MACDeckMachine.createLibraryFolder('Disks', 'root').then(function () { return true; })");
  const ids = await page.evaluate("({ folder: PCE_MAC_LIBRARY.listFolders('root')[0].id, file: PCE_MAC_LIBRARY.listFiles('root')[0] })");
  await page.evaluate("PCE_MACDeckMachine.moveLibraryFile(PCE_MAC_LIBRARY.listFiles('root')[0], '" + ids.folder + "').then(function () { return true; })");
  assert.deepEqual(await page.evaluate("PCE_MACDeckMachine.listLibraryFiles('" + ids.folder + "').map(function (f) { return f.name; })"), ["Games.image"]);
  // In the drive, the floppy "is the Mac's": taking it out is refused with a message.
  await page.evaluate("PCE_MACDeckMachine.mountLibraryFile(PCE_MAC_LIBRARY.listAllFiles()[0], 0).then(function () { return true; })");
  await page.waitFor("PCE_MAC_APP.hasMountedFloppy(0)", 5000, "inserted");
  await page.evaluate("PCE_MACDeckMachine.unmountLibraryFile(PCE_MAC_LIBRARY.listAllFiles()[0]).then(function () { return true; })");
  assert.equal(await page.evaluate("PCE_MAC_APP.hasMountedFloppy(0)"), true);
  assert.ok(await page.evaluate("__feed.some(function (l) { return /The Mac is using the floppy in the internal drive/.test(l); })"), "the refusal is in the DATA FEED");
  // A floppy out of the drives goes to the trash and comes back.
  await page.evaluate("PCE_MACDeckMachine.createBlankFloppy('Spare', 'root').then(function () { return PCE_MACDeckMachine.deleteLibraryFile(PCE_MAC_LIBRARY.listFiles('root')[0]); }).then(function () { return true; })");
  assert.deepEqual(await page.evaluate("PCE_MACDeckMachine.listLibraryTrash().map(function (f) { return f.name; })"), ["Spare.image"]);
  await page.evaluate("PCE_MACDeckMachine.restoreLibraryTrash(PCE_MACDeckMachine.listLibraryTrash()[0]).then(function () { return true; })");
  assert.deepEqual(await page.evaluate("PCE_MACDeckMachine.listLibraryFiles('root').map(function (f) { return f.name; })"), ["Spare.image"]);
  await page.close();
});

test("snapshots: the deck's quick slot is the one index.html shows; a restore brings the machine back", async function () {
  let page = await openDeck();
  await loadFakeRom(page);
  await page.evaluate("PCE_MACDeckMachine.quickSave().then(function () { return true; })");
  const slot = await page.evaluate("PCE_MACDeckMachine.state.quickSnapshot && PCE_MACDeckMachine.state.quickSnapshot.meta");
  assert.equal(slot.romLabel, "Fake");
  assert.equal(slot.config.ramKB, 4096);
  await page.evaluate("PCE_MACDeckMachine.quickLoad().then(function () { return true; })");
  assert.ok(await page.evaluate("__feed.indexOf('SNAPSHOT: Snapshot restored') >= 0"), "restored");
  await page.waitFor("PCE_MAC_APP.isRunning()", 5000, "running after the restore");
  await page.close(true);
  page = await openIndex();
  await page.evaluate("document.getElementById('btnSnapshots').click(); true");
  await page.waitFor("document.querySelector('.snapshot-slot-state').textContent === 'Saved'", 5000, "the slot on index.html");
  assert.match(await page.evaluate("document.querySelector('.snapshot-slot-meta').textContent"), /ROM Fake {2}\| {2}4 MB RAM/);
  await page.close();
});

test("the SNAPSHOTS panel at its minimum height shows its buttons and every text line, with no overlap", async function () {
  const page = await openDeck();
  await loadFakeRom(page);
  await page.evaluate("PCE_MACDeckMachine.quickSave().then(function () { return true; })");
  // The panel at its minimum size (the size of a short window) and a busy label shown.
  await page.evaluate(`(function () {
    var p = DeckAppMainLoop.layoutManager.getDrawablePanels().find(function (q) { return q.key === 'snapshots'; });
    p.w = p.minSize.w; p.h = p.minSize.h; PCE_MACDeckMachine.state.snapshotBusy = 'SAVING';
    DeckAppMainLoop.syncPanelBoundComponents(); return true;
  })()`);
  await page.sleep(200);
  const box = await page.evaluate(`(function () {
    var s = PCE_MACDeckPanels.snapshots, p = s.panel;
    textSize(10);
    var lines = s.textLines();
    return { panel: { x: p.x, y: p.y, w: p.w, h: p.h }, body: { x: s.x, w: s.w }, textY: s.textY, lineH: s.LINE_H, lines: lines,
      widths: lines.map(function (l) { return textWidth(l); }),
      buttons: s.tools.map(function (b) { return { label: b.label, x: b.x, y: b.y, w: b.w, h: b.h }; }) };
  })()`);
  await page.evaluate("PCE_MACDeckMachine.state.snapshotBusy = ''; true");
  assert.equal(box.lines.length, 4, "busy, then the date, the ROM and the machine of the slot: " + JSON.stringify(box.lines));
  assert.equal(box.lines[0], "SAVING...");
  assert.equal(box.lines[2], "ROM Fake");
  assert.match(box.lines[3], /^4 MB RAM, /);
  const bottom = box.panel.y + box.panel.h - 4;
  for (const b of box.buttons) {
    assert.ok(b.x >= box.panel.x && b.x + b.w <= box.panel.x + box.panel.w, b.label + " inside the panel width");
    assert.ok(b.y + b.h <= box.textY, b.label + " above the text");
  }
  assert.ok(box.textY + box.lines.length * box.lineH <= bottom, "the text ends at " + (box.textY + box.lines.length * box.lineH) + ", the panel at " + bottom);
  box.widths.forEach(function (w, i) { assert.ok(w <= box.body.w, "line not cut: " + box.lines[i] + " (" + Math.round(w) + " > " + box.body.w + ")"); });
  await page.close();
});

test("hard disks: CREATE adds a blank disk; ID 6 on a running Mac waits for the restart the deck offers", async function () {
  const page = await openDeck();
  await loadFakeRom(page);
  // The restart question is answered "yes".
  await page.evaluate("PCE_MACDeckMachine.setConfirm(function (title, message) { window.__asked = title + ': ' + message; return Promise.resolve(true); }); true");
  await page.evaluate("PCE_MACDeckHardDisks.create('Work.img', 20).then(function () { return true; })");
  await page.waitFor("PCE_MACDeckHardDisks.getView().disks.length === 1", 5000, "disk listed");
  const disk = await page.evaluate("PCE_MACDeckHardDisks.getView().disks[0]");
  assert.deepEqual([disk.name, disk.size, disk.unit], ["Work.img", 20 * 1024 * 1024, -1]);
  await page.evaluate("PCE_MACDeckHardDisks.mount(0, '" + disk.id + "').then(function () { return true; })");
  assert.match(await page.evaluate("window.__asked"), /^RESTART: Work\.img will be in SCSI ID 6 when the machine restarts\./);
  await page.waitFor("PCE_MACDeckHardDisks.getView().units[0].name === 'Work.img'", 10000, "in SCSI ID 6 after the restart");
  assert.deepEqual(await page.evaluate("PCE_MAC_HD_LIBRARY.getMounts()"), [disk.id, null]);
  assert.equal(await page.evaluate("PCE_MACDeckHardDisks.getView().disks[0].unit"), 0);
  await page.close();
});

// ---- with the user's ROM and System disk ----

test("with the user's ROM and System disk the deck boots to the Finder; telemetry reads the Mac's low memory", async function () {
  const page = await openDeck();
  await page.evaluate(dropOn("screen", "Mac Plus.rom", fs.readFileSync(H.ROM_FILE)));
  await page.waitFor("PCE_MAC_APP.isRunning()", 30000, "machine running");
  await page.evaluate(dropOn("screen", "System Tools.image", fs.readFileSync(H.SYSTEM_DISK)));
  await page.waitFor("PCE_MAC_APP.hasMountedFloppy(0)", 15000, "floppy inserted");
  await page.evaluate("PCE_MACDeckMachine.setTurbo(true); true");
  try {
    await page.waitFor("PCE_MAC_APP.getCounters().then(function (c) { return c.frames >= 1300 && " + FINDER + "; })", 60000, "the Finder");
  } finally {
    await page.evaluate("PCE_MACDeckMachine.setTurbo(false); true");
  }
  // Two samples, 250 ms apart at least, give the rates.
  await page.waitFor("(function(){var d=PCE_MACDeckTelemetry.sample();return d.online && d.mem && d.mem.valid && d.history.length >= 3;})()", 10000, "telemetry");
  const t = await page.evaluate("(function(){var d=PCE_MACDeckTelemetry.sample();return { mem: d.mem, mhz: d.mhz, fps: d.fps, tickHz: d.tickHz };})()");
  assert.equal(t.mem.memTop, 4 * 1024 * 1024);
  assert.equal(t.mem.appName, "Finder");
  assert.ok(t.mem.sysZone < t.mem.applZone && t.mem.heapEnd <= t.mem.applLimit, "zones in order");
  assert.ok(t.mhz > 1, "the CPU clock moves: " + t.mhz);
  assert.ok(t.fps > 10 && t.tickHz > 10, "frames " + t.fps + ", ticks " + t.tickHz);
  await noPageErrors(page);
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
      const missing = (t.needs === "disk" && (!H.ROM_FILE || !H.SYSTEM_DISK)) ? "the ROM and the System disk" : null;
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
