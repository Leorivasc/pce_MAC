/* global __dirname, console, process, require */
// web/js/core/keymap.js: browser key codes -> PCE key names for the Mac Plus keyboard.
// Pure JS. That the core knows every name is checked in tests/core/core.test.js.

const assert = require("node:assert/strict");
const path = require("node:path");
const Keymap = require(path.join(__dirname, "..", "..", "web", "js", "core", "keymap.js"));

const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

test("letters, digits and Return map to their PCE names", function () {
  assert.deepEqual(["KeyA", "KeyZ", "Digit0", "Digit9", "Enter", "Space"].map(Keymap.pceKeyName),
    ["a", "z", "0", "9", "Return", "Space"]);
});

test("Alt and Meta are Command (PCE AltLeft); Ctrl and AltGr are Option (PCE CtrlLeft)", function () {
  assert.deepEqual(["AltLeft", "MetaLeft", "MetaRight"].map(Keymap.pceKeyName), ["AltLeft", "AltLeft", "AltLeft"]);
  assert.deepEqual(["ControlLeft", "ControlRight", "AltRight"].map(Keymap.pceKeyName), ["CtrlLeft", "CtrlLeft", "CtrlLeft"]);
});

test("both Shift keys are the Mac's one Shift", function () {
  assert.deepEqual(["ShiftLeft", "ShiftRight"].map(Keymap.pceKeyName), ["ShiftLeft", "ShiftLeft"]);
});

test("the keypad, Clear (Num Lock) and the arrows are mapped", function () {
  assert.deepEqual(["Numpad5", "NumpadEnter", "NumLock", "ArrowUp", "ArrowLeft"].map(Keymap.pceKeyName),
    ["KP_5", "KP_Enter", "NumLock", "Up", "Left"]);
});

test("keys the Mac Plus does not have are not mapped (Escape, F1, Home, Delete, IntlBackslash)", function () {
  assert.deepEqual(["Escape", "F1", "F12", "Home", "End", "PageUp", "Delete", "Insert", "IntlBackslash"].map(Keymap.pceKeyName),
    [null, null, null, null, null, null, null, null, null]);
});

test("unknown and empty codes give null, also inherited object names", function () {
  assert.deepEqual(["", "NoSuchKey", "toString", "constructor"].map(Keymap.pceKeyName), [null, null, null, null]);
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
  console.log("keymap.test.js passed (" + passed + " tests)");
})();
