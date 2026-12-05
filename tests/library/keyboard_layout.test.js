/* global __dirname, console, process, require */
// The on-screen keyboard's layout (web/js/app/keyboard.js, buildLayout): which keys it has,
// where they are, and that each one sends a key the Mac Plus has (web/js/core/keymap.js).
// The keyboard itself (pointer input, modifiers) is tested in the browser suite.

const assert = require("node:assert/strict");
const path = require("node:path");
const Keyboard = require(path.join(__dirname, "..", "..", "web", "js", "app", "keyboard.js"));
const Keymap = require(path.join(__dirname, "..", "..", "web", "js", "core", "keymap.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

const layout = Keyboard.buildLayout();
const enabled = layout.filter(function (k) { return !k.disabled; });

test("every key that can be pressed sends a code the keymap turns into a Mac Plus key", function () {
  const unmapped = enabled.filter(function (k) { return !Keymap.pceKeyName(k.code); }).map(function (k) { return k.code; });
  assert.deepEqual(unmapped, []);
});

test("each code is on one key only", function () {
  const codes = enabled.map(function (k) { return k.code; });
  assert.equal(new Set(codes).size, codes.length);
});

test("every Mac Plus key of the keymap has a key, except the host's extra modifiers", function () {
  const hostOnly = ["ShiftRight", "MetaLeft", "MetaRight", "ControlRight", "AltRight"];
  const onKeyboard = new Set(enabled.map(function (k) { return k.code; }));
  const missing = Object.keys(Keymap.MAP).filter(function (c) { return hostOnly.indexOf(c) < 0 && !onKeyboard.has(c); });
  assert.deepEqual(missing, []);
});

test("only the keypad = key is drawn disabled (PCE has no code for it)", function () {
  assert.deepEqual(layout.filter(function (k) { return k.disabled; }).map(function (k) { return [k.main, k.pad]; }), [["=", true]]);
});

test("the keys do not overlap and stay inside the 39 columns and 5 rows", function () {
  const cells = new Map();
  layout.forEach(function (k) {
    assert.ok(k.c >= 1 && k.c + k.s - 1 <= Keyboard.COLUMNS, k.code + " columns " + k.c + "+" + k.s);
    assert.ok(k.r >= 1 && k.r + k.rs - 1 <= 5, k.code + " rows");
    for (let r = k.r; r < k.r + k.rs; r++) {
      for (let c = k.c; c < k.c + k.s; c++) {
        const at = r + ":" + c;
        assert.ok(!cells.has(at), k.code + " overlaps " + cells.get(at) + " at " + at);
        cells.set(at, k.code || k.main);
      }
    }
  });
  assert.equal(Keyboard.COLUMNS, 39);
});

test("the main block is in columns 1-30 and the keypad in columns 32-39", function () {
  layout.forEach(function (k) {
    if (k.pad) assert.ok(k.c >= 32, k.main + " is a keypad key");
    else assert.ok(k.c + k.s - 1 <= 30, k.code + " is in the main block");
  });
});

test("the Mac's modifiers: shift, option and command latch; caps lock is a locking key", function () {
  const mods = layout.filter(function (k) { return k.modifier; }).map(function (k) { return [k.code, k.label]; });
  assert.deepEqual(mods, [["ShiftLeft", "Shift"], ["ControlLeft", "Option"], ["AltLeft", "Command"]]);
  assert.deepEqual(layout.filter(function (k) { return k.toggle; }).map(function (k) { return k.code; }), ["CapsLock"]);
  assert.equal(Keymap.pceKeyName("AltLeft"), "AltLeft", "the command key is PCE's AltLeft");
  assert.equal(Keymap.pceKeyName("ControlLeft"), "CtrlLeft", "the option key is PCE's CtrlLeft");
});

test("the keypad enter key is two rows high; the space bar is the widest key", function () {
  const enter = layout.find(function (k) { return k.code === "NumpadEnter"; });
  assert.equal(enter.rs, 2);
  const widest = layout.reduce(function (a, k) { return k.s > a.s ? k : a; });
  assert.equal(widest.code, "Space");
});

(async function main() {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); } catch (err) { failed++; console.error("FAIL - " + t.name + "\n" + (err && err.stack ? err.stack : err)); }
  }
  if (failed) { console.error(failed + " test(s) failed"); process.exit(1); }
  console.log("keyboard_layout.test.js passed (" + tests.length + " tests)");
})();
