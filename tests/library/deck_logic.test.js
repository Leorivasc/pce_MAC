/* global __dirname, console, process, require */
// The pure logic of the Neon Deck page (web/js/deck/deck_logic.js): the clip path that cuts
// deck panels out of the emulator screen, the screen size, the layout presets, the panel
// under a point, the on-screen keyboard geometry and modifiers, and the telemetry values.
// The page itself is tested in tests/browser/deck.test.js.

const assert = require("node:assert/strict");
const path = require("node:path");
const Logic = require(path.join(__dirname, "..", "..", "web", "js", "deck", "deck_logic.js"));
const Keyboard = require(path.join(__dirname, "..", "..", "web", "js", "app", "keyboard.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

// ---- clip path ----

test("clip path: no holes, or holes outside the screen, give no clip", function () {
  const rect = { x: 100, y: 50, w: 400, h: 300 };
  assert.equal(Logic.clipPathFor(rect, []), "");
  assert.equal(Logic.clipPathFor(rect, undefined), "");
  assert.equal(Logic.clipPathFor(rect, [{ x: 0, y: 0, w: 100, h: 50 }]), "", "touching at a corner is not an overlap");
  assert.equal(Logic.clipPathFor(rect, [{ x: 600, y: 0, w: 50, h: 50 }]), "");
});

test("clip path: a panel over the screen is cut out, in coordinates relative to the screen", function () {
  const rect = { x: 100, y: 50, w: 400, h: 300 };
  assert.equal(Logic.clipPathFor(rect, [{ x: 150, y: 100, w: 50, h: 40 }]),
    "path(evenodd, 'M0 0 H400 V300 H0 Z M50 50 H100 V90 H50 Z')");
});

test("clip path: a panel larger than the screen is clipped to the screen's edges", function () {
  const rect = { x: 100, y: 50, w: 400, h: 300 };
  assert.equal(Logic.clipPathFor(rect, [{ x: 450, y: 0, w: 500, h: 100 }]),
    "path(evenodd, 'M0 0 H400 V300 H0 Z M350 0 H400 V50 H350 Z')");
});

test("clip path: every overlapping panel adds one cut", function () {
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  const clip = Logic.clipPathFor(rect, [{ x: 10, y: 10, w: 10, h: 10 }, { x: 200, y: 0, w: 5, h: 5 }, { x: 50, y: 60, w: 10, h: 10 }]);
  assert.equal(clip, "path(evenodd, 'M0 0 H100 V100 H0 Z M10 10 H20 V20 H10 Z M50 60 H60 V70 H50 Z')");
});

// ---- screen size ----

test("screen size: the Mac's 512 x 342 picture fits the width or the height of the area", function () {
  assert.deepEqual(Logic.fitAspect(1024, 2000, Logic.SCREEN_ASPECT), { w: 1024, h: 684 }, "limited by the width");
  assert.deepEqual(Logic.fitAspect(2000, 342, Logic.SCREEN_ASPECT), { w: 512, h: 342 }, "limited by the height");
  assert.deepEqual(Logic.fitAspect(512, 342, Logic.SCREEN_ASPECT), { w: 512, h: 342 }, "exact size");
});

test("screen size: an empty or tiny area still gives a 1 x 1 picture", function () {
  assert.deepEqual(Logic.fitAspect(0, 0, Logic.SCREEN_ASPECT), { w: 1, h: 1 });
  assert.deepEqual(Logic.fitAspect(-5, 10, Logic.SCREEN_ASPECT), { w: 1, h: 1 });
});

// ---- layout presets ----

test("presets: EMULATION, WORK and STORAGE; each shows the screen and the main panels", function () {
  assert.deepEqual(Logic.PRESET_NAMES, ["emulation", "work", "storage"]);
  for (const name of Logic.PRESET_NAMES) {
    const shown = Logic.LAYOUT_PRESETS[name];
    for (const key of ["screen", "machine", "panels", "media"]) assert.ok(shown.indexOf(key) >= 0, name + " shows " + key);
  }
  assert.equal(Logic.isPreset("work"), true);
  assert.equal(Logic.isPreset("development"), false);
  assert.equal(Logic.isPreset("toString"), false, "not an inherited property");
});

test("presets: every panel has a rectangle; the preset decides which ones are visible", function () {
  const panels = Logic.defaultPanels("storage", 1200, 900);
  assert.deepEqual(panels.map(function (p) { return p.key; }),
    ["screen", "machine", "panels", "media", "keyboard", "library", "harddisks", "snapshots", "feed", "telemetry", "remote"]);
  assert.deepEqual(panels.filter(function (p) { return p.visible; }).map(function (p) { return p.key; }),
    ["screen", "machine", "panels", "media", "library", "harddisks", "remote"]);
  for (const p of panels) {
    assert.ok(p.w >= p.minSize.w && p.h >= p.minSize.h, p.key + " is at least its minimum size");
  }
});

test("presets: an unknown preset gives WORK", function () {
  assert.deepEqual(Logic.defaultPanels("nonsense", 1200, 900), Logic.defaultPanels("work", 1200, 900));
});

// Window sizes from smaller than the smallest canvas to a large screen.
const WINDOW_SIZES = [[300, 200], [1100, 700], [1100, 744], [1280, 720], [1366, 768], [1280, 800], [1200, 900],
  [1440, 900], [1920, 1080], [2560, 1440]];

// The canvas of the deck page for a window: the window less the margins, never smaller than
// MIN_CANVAS (the page then scrolls).
function canvasFor(size) {
  return { w: Math.max(Logic.MIN_CANVAS.w, size[0] - 44), h: Math.max(Logic.MIN_CANVAS.h, size[1] - 44) };
}

test("presets: every panel is inside the canvas at its minimum size or more, in every window size", function () {
  // Also the panels a preset hides: PANELS opens them in these rectangles.
  for (const size of WINDOW_SIZES) {
    const c = canvasFor(size);
    for (const name of Logic.PRESET_NAMES) {
      for (const p of Logic.defaultPanels(name, size[0], size[1])) {
        const where = size.join(" x ") + " " + name + ": " + p.key + " " + [p.x, p.y, p.w, p.h].join("/");
        assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= c.w && p.y + p.h <= c.h, where + " is inside " + c.w + " x " + c.h);
        assert.ok(p.w >= p.minSize.w && p.h >= p.minSize.h, where + " is at least its minimum size");
      }
    }
  }
});

test("presets: the visible panels of a preset do not overlap, in every window size", function () {
  for (const size of WINDOW_SIZES) {
    for (const name of Logic.PRESET_NAMES) {
      const shown = Logic.defaultPanels(name, size[0], size[1]).filter(function (p) { return p.visible; });
      for (let i = 0; i < shown.length; i++) {
        for (let j = i + 1; j < shown.length; j++) {
          const a = shown[i], b = shown[j];
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          assert.equal(overlap, false, size.join(" x ") + " " + name + ": " + a.key + " overlaps " + b.key);
        }
      }
    }
  }
});

test("presets: the side column stacks MACHINE, MEDIA and the panel under them", function () {
  for (const size of WINDOW_SIZES) {
    for (const name of Logic.PRESET_NAMES) {
      const panels = Logic.defaultPanels(name, size[0], size[1]);
      const find = function (key) { return panels.find(function (p) { return p.key === key; }); };
      const media = find("media");
      assert.equal(media.y, find("machine").y + find("machine").h + 10, "MEDIA is under MACHINE");
      for (const key of ["feed", "telemetry", "remote"]) {
        assert.ok(find(key).y >= media.y + media.h + 10, size.join(" x ") + " " + name + ": " + key + " is under MEDIA");
      }
    }
  }
});

test("presets: SNAPSHOTS is under PANELS in the left column", function () {
  for (const size of WINDOW_SIZES) {
    const panels = Logic.defaultPanels("work", size[0], size[1]);
    const find = function (key) { return panels.find(function (p) { return p.key === key; }); };
    assert.equal(find("snapshots").x, find("panels").x);
    assert.equal(find("snapshots").y, find("panels").y + find("panels").h + 10);
  }
});

test("presets: in EMULATION the screen fits the window; the low row stays inside the canvas", function () {
  // In a wide window the height limits the screen.
  const panels = Logic.defaultPanels("emulation", 1920, 900);
  const find = function (key) { return panels.find(function (p) { return p.key === key; }); };
  assert.equal(find("screen").y + find("screen").h, 900 - 44 - 12, "the screen ends 12 px above the canvas bottom");
  // The keyboard is hidden in EMULATION; PANELS opens it over the bottom of the screen.
  assert.equal(find("keyboard").y + find("keyboard").h, 900 - 44 - 12);
});

test("presets: the screen panel keeps room for a picture with the Mac's aspect", function () {
  const screen = Logic.defaultPanels("emulation", 1200, 900)[0];
  const display = Logic.fitAspect(screen.w - 12, screen.h - 42, Logic.SCREEN_ASPECT);
  assert.equal(screen.key, "screen");
  assert.ok(Math.abs(display.w - (screen.w - 12)) <= 1, "the display uses the whole width: " + display.w + " of " + (screen.w - 12));
});

test("presets: WORK gives the library the whole low row; STORAGE shares it with the hard disks", function () {
  const work = Logic.defaultPanels("work", 1200, 900);
  const storage = Logic.defaultPanels("storage", 1200, 900);
  const find = function (list, key) { return list.find(function (p) { return p.key === key; }); };
  assert.equal(find(work, "library").w, find(work, "screen").w);
  assert.ok(find(storage, "library").w < find(storage, "screen").w);
  assert.equal(find(storage, "harddisks").x, find(storage, "library").x + find(storage, "library").w + 10);
});

test("presets: a small window gives the layout of the minimum canvas", function () {
  const small = Logic.defaultPanels("work", 300, 200);
  const large = Logic.defaultPanels("work", Logic.MIN_CANVAS.w + 44, Logic.MIN_CANVAS.h + 44);
  for (let i = 0; i < small.length; i++) {
    assert.equal(small[i].x, large[i].x, small[i].key + " x");
    assert.equal(small[i].w, large[i].w, small[i].key + " w");
  }
});

test("presets: the minimum canvas holds the tallest side column and the widest low row", function () {
  // Side column of EMULATION: MACHINE 200, MEDIA 250 at least, TELEMETRY 340, gaps and margins.
  assert.equal(Logic.MIN_CANVAS.h, 28 + 200 + 10 + 250 + 10 + 340 + 12);
  // Low row of STORAGE: the library (320) and the hard disks (290) beside the side column.
  assert.ok(Logic.MIN_CANVAS.w - 518 >= 320 + 10 + 290);
});

// ---- the panel under a point ----

test("panel under a point: the last panel drawn wins; outside every panel gives null", function () {
  const panels = [
    { key: "screen", x: 0, y: 0, w: 100, h: 100 },
    { key: "library", x: 50, y: 50, w: 100, h: 100 },
  ];
  assert.equal(Logic.topPanelAt(panels, 10, 10), "screen");
  assert.equal(Logic.topPanelAt(panels, 60, 60), "library", "the library is drawn above the screen");
  assert.equal(Logic.topPanelAt(panels, 150, 150), "library", "the edge belongs to the panel");
  assert.equal(Logic.topPanelAt(panels, 151, 10), null);
  assert.equal(Logic.topPanelAt([], 10, 10), null);
});

test("bring to the top: the panel moves to the end, the others keep their order", function () {
  const key = function (p) { return p.key; };
  const list = [{ key: "screen" }, { key: "keyboard" }, { key: "library" }, { key: "feed" }];
  assert.deepEqual(Logic.moveToEnd(list, "keyboard", key).map(key), ["screen", "library", "feed", "keyboard"]);
  assert.deepEqual(Logic.moveToEnd(list, "feed", key).map(key), ["screen", "keyboard", "library", "feed"], "already last");
  assert.deepEqual(Logic.moveToEnd(list, "remote", key).map(key), ["screen", "keyboard", "library", "feed"], "unknown key");
  assert.deepEqual(Logic.moveToEnd([], "screen", key), []);
  assert.deepEqual(list.map(key), ["screen", "keyboard", "library", "feed"], "the list itself does not change");
});

// ---- the on-screen keyboard ----

test("keyboard: one rectangle per key, inside the box, without overlaps", function () {
  const layout = Keyboard.buildLayout();
  const rects = Logic.keyRects(layout, Keyboard.COLUMNS, 5, 10, 20, 780, 200);
  assert.equal(rects.length, layout.length);
  for (const r of rects) {
    assert.ok(r.x >= 10 && r.y >= 20 && r.x + r.w <= 790 && r.y + r.h <= 220, (r.key.code || r.key.main) + " is inside the box");
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.equal(overlap, false, (a.key.code || a.key.main) + " overlaps " + (b.key.code || b.key.main));
    }
  }
});

test("keyboard: a key is twice as wide as a column and the keys are square in a wide box", function () {
  const layout = Keyboard.buildLayout();
  const rects = Logic.keyRects(layout, Keyboard.COLUMNS, 5, 0, 0, 3900, 200);
  const q = rects.find(function (r) { return r.key.code === "KeyQ"; });
  const enter = rects.find(function (r) { return r.key.code === "NumpadEnter"; });
  assert.ok(Math.abs(q.w - q.h) < 0.001, "Q is square: " + q.w + " x " + q.h);
  assert.ok(q.h <= 40, "the height limits the size: " + q.h);
  assert.ok(enter.h > q.h * 1.9, "the keypad enter is two rows high");
});

test("keyboard modifiers: tap holds for one key, a quick second tap locks, a third tap lets go", function () {
  let m = Logic.tapModifier("off", 0, 1000, 350);
  assert.deepEqual(m, { state: "latched", at: 1000 });
  m = Logic.tapModifier(m.state, m.at, 1200, 350);
  assert.deepEqual(m, { state: "locked", at: 1000 });
  m = Logic.tapModifier(m.state, m.at, 5000, 350);
  assert.deepEqual(m, { state: "off", at: 0 });
});

test("keyboard modifiers: a slow second tap lets the latched modifier go instead of locking it", function () {
  assert.deepEqual(Logic.tapModifier("latched", 1000, 1350, 350), { state: "off", at: 0 }, "exactly at the limit");
  assert.deepEqual(Logic.tapModifier("latched", 1000, 1349, 350), { state: "locked", at: 1000 });
});

// ---- telemetry ----

function lowMemory(values) {
  const bytes = new Uint8Array(Logic.READ_LENGTH);
  function put32(addr, v) {
    const o = addr - Logic.READ_START;
    bytes[o] = (v >>> 24) & 255; bytes[o + 1] = (v >>> 16) & 255; bytes[o + 2] = (v >>> 8) & 255; bytes[o + 3] = v & 255;
  }
  const L = Logic.LOW_MEMORY;
  put32(L.MemTop, values.memTop); put32(L.BufPtr, values.bufPtr); put32(L.HeapEnd, values.heapEnd);
  put32(L.ApplLimit, values.applLimit); put32(L.Ticks, values.ticks); put32(L.SysZone, values.sysZone);
  put32(L.ApplZone, values.applZone);
  const name = values.appName || "";
  bytes[L.CurApName - Logic.READ_START] = name.length;
  for (let i = 0; i < name.length; i++) bytes[L.CurApName - Logic.READ_START + 1 + i] = name.charCodeAt(i);
  return bytes;
}

const FINDER = {
  memTop: 0x400000, bufPtr: 0x3f8000, heapEnd: 0x80000, applLimit: 0x3e0000, ticks: 0x1234,
  sysZone: 0x1400, applZone: 0x20000, appName: "Finder",
};

test("telemetry: the read covers every low-memory global it decodes", function () {
  const L = Logic.LOW_MEMORY;
  assert.equal(Logic.READ_START, 0x100);
  for (const name of Object.keys(L)) {
    const end = name === "CurApName" ? L[name] + 32 : L[name] + 4;
    assert.ok(L[name] >= Logic.READ_START && end <= Logic.READ_START + Logic.READ_LENGTH, name + " is in the read");
  }
});

test("telemetry: the low-memory globals are decoded big-endian, with the application name", function () {
  const v = Logic.readLowMemory(lowMemory(FINDER), 4 * 1024 * 1024);
  assert.deepEqual(v, {
    memTop: 0x400000, bufPtr: 0x3f8000, heapEnd: 0x80000, applLimit: 0x3e0000, ticks: 0x1234,
    sysZone: 0x1400, applZone: 0x20000, appName: "Finder", valid: true,
  });
});

test("telemetry: the values are not valid before the Mac sets them up, or with the wrong RAM size", function () {
  assert.equal(Logic.readLowMemory(new Uint8Array(Logic.READ_LENGTH), 4194304).valid, false, "all zero");
  assert.equal(Logic.readLowMemory(lowMemory(FINDER), 2 * 1024 * 1024).valid, false, "MemTop is not the RAM size");
  assert.equal(Logic.readLowMemory(lowMemory(Object.assign({}, FINDER, { heapEnd: 0x10000 })), 4194304).valid, false, "the heap ends before the zone");
  assert.equal(Logic.readLowMemory(lowMemory(FINDER), 0).valid, true, "without a RAM size only the order is checked");
});

test("telemetry: the application name keeps printable ASCII and at most 31 characters", function () {
  const bytes = lowMemory(Object.assign({}, FINDER, { appName: "Mac¥Paint" }));
  assert.equal(Logic.readLowMemory(bytes, 0).appName, "Mac?Paint");
  bytes[Logic.LOW_MEMORY.CurApName - Logic.READ_START] = 200;
  assert.equal(Logic.readLowMemory(bytes, 0).appName.length, 31);
});

test("telemetry rates: clock, frames and ticks per second between two samples", function () {
  const a = { t: 1000, clock: 1000000, frames: 100, ticks: 500 };
  const b = { t: 1500, clock: 1000000 + 3916800, frames: 130, ticks: 530 };
  const r = Logic.rateStep(a, b);
  assert.equal(r.dt, 0.5);
  assert.ok(Math.abs(r.mhz - 7.8336) < 1e-9, "the Mac Plus clock: " + r.mhz);
  assert.equal(r.fps, 60);
  assert.equal(r.tickHz, 60);
});

test("telemetry rates: no first sample, no time, or counters that move back give null", function () {
  const a = { t: 1000, clock: 5000, frames: 10, ticks: 0 };
  assert.equal(Logic.rateStep(null, a), null);
  assert.equal(Logic.rateStep(a, Object.assign({}, a)), null, "no time passed");
  assert.equal(Logic.rateStep(a, { t: 1250, clock: 10, frames: 0, ticks: 0 }), null, "a restart");
});

test("telemetry rates: a jump of the guest Ticks value counts as 0 ticks per second", function () {
  const a = { t: 0, clock: 0, frames: 0, ticks: 0 };
  const r = Logic.rateStep(a, { t: 250, clock: 1958400, frames: 15, ticks: 0x7fff0000 });
  assert.equal(r.tickHz, 0);
  assert.equal(Logic.rateStep(a, { t: 250, clock: 1958400, frames: 15, ticks: -5 }).tickHz, 0);
});

test("sizes: bytes, KB and MB, also past 2 GB; bad input is 0 B", function () {
  assert.equal(Logic.formatSize(0), "0 B");
  assert.equal(Logic.formatSize(1023), "1023 B");
  assert.equal(Logic.formatSize(1024), "1.0 KB");
  assert.equal(Logic.formatSize(819200), "800.0 KB");
  assert.equal(Logic.formatSize(4 * 1024 * 1024 * 1024), "4096.0 MB");
  assert.equal(Logic.formatSize(undefined), "0 B");
  assert.equal(Logic.formatSize(-3), "0 B");
});

(async function main() {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("deck_logic.test.js passed (" + tests.length + " tests)");
})();
