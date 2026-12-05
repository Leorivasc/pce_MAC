// On-screen Macintosh Plus keyboard (the M0110A layout: the main block with the arrow keys,
// and the numeric keypad). The keys are generated from a layout table and placed on a CSS
// grid (39 columns: 30 for the main block, a gap, 8 for the keypad). Each key sends
// KeyboardEvent.code values, the same ones the physical keyboard produces
// (js/core/keymap.js), so the Mac sees no difference.
//
// Modifiers (shift, option, command) work like on most on-screen keyboards: one tap holds
// the key down until the next key is released; a double tap locks it; another tap unlocks
// it. Caps lock is a locking key on the Mac Plus: a tap puts it down, the next tap lets it
// up. Pointers are tracked one by one, so several keys can be held at once on a touch
// screen.
(function (root) {
  "use strict";

  const MODIFIER_LOCK_MS = 350;      // second tap within this time locks the modifier
  const COLUMNS = 39;                // 30 main + gap + 8 keypad

  // Grid placement: c = first column, s = column span, r = row, rs = row span.
  // Key types: "light" (character keys), "dark" (named keys: shift, return...).
  // Legends: top = shifted symbol, main = the key's own symbol or name, icon = Font Awesome icon.
  function buildLayout() {
    const keys = [];
    function add(code, c, r, s, type, legend, extra) {
      keys.push(Object.assign({ code: code, c: c, r: r, s: s, rs: 1, type: type }, legend, extra || {}));
    }

    // Row 1: ` digits - = backspace.
    add("Backquote", 1, 1, 2, "light", { main: "`", top: "~" });
    const digits = [["1", "!"], ["2", "@"], ["3", "#"], ["4", "$"], ["5", "%"], ["6", "^"], ["7", "&"], ["8", "*"], ["9", "("], ["0", ")"]];
    digits.forEach(function (d, i) { add("Digit" + d[0], 3 + i * 2, 1, 2, "light", { main: d[0], top: d[1] }); });
    add("Minus", 23, 1, 2, "light", { main: "-", top: "_" });
    add("Equal", 25, 1, 2, "light", { main: "=", top: "+" });
    add("Backspace", 27, 1, 4, "dark", { main: "backspace" });

    // Row 2: tab, QWERTYUIOP, [ ] \.
    add("Tab", 1, 2, 3, "dark", { main: "tab" });
    "QWERTYUIOP".split("").forEach(function (ch, i) { add("Key" + ch, 4 + i * 2, 2, 2, "light", { main: ch }); });
    add("BracketLeft", 24, 2, 2, "light", { main: "[", top: "{" });
    add("BracketRight", 26, 2, 2, "light", { main: "]", top: "}" });
    add("Backslash", 28, 2, 3, "light", { main: "\\", top: "|" });

    // Row 3: caps lock, ASDFGHJKL, ; ', return.
    add("CapsLock", 1, 3, 4, "dark", { main: "caps lock", label: "Caps lock" }, { toggle: true });
    "ASDFGHJKL".split("").forEach(function (ch, i) { add("Key" + ch, 5 + i * 2, 3, 2, "light", { main: ch }); });
    add("Semicolon", 23, 3, 2, "light", { main: ";", top: ":" });
    add("Quote", 25, 3, 2, "light", { main: "'", top: "\"" });
    add("Enter", 27, 3, 4, "dark", { main: "return", label: "Return" });

    // Row 4: shift, ZXCVBNM, , . /, the up arrow.
    add("ShiftLeft", 1, 4, 5, "dark", { main: "shift", label: "Shift" }, { modifier: true });
    "ZXCVBNM".split("").forEach(function (ch, i) { add("Key" + ch, 6 + i * 2, 4, 2, "light", { main: ch }); });
    add("Comma", 20, 4, 2, "light", { main: ",", top: "<" });
    add("Period", 22, 4, 2, "light", { main: ".", top: ">" });
    add("Slash", 24, 4, 2, "light", { main: "/", top: "?" });
    add("ArrowUp", 27, 4, 2, "dark", { icon: "arrow-up", label: "Up arrow" });

    // Row 5: option, command, space, the left, down and right arrows.
    add("ControlLeft", 1, 5, 3, "dark", { main: "option", label: "Option" }, { modifier: true });
    add("AltLeft", 4, 5, 3, "dark", { main: "⌘", label: "Command" }, { modifier: true });
    add("Space", 7, 5, 16, "light", { main: "", label: "Space" });
    add("ArrowLeft", 25, 5, 2, "dark", { icon: "arrow-left", label: "Left arrow" });
    add("ArrowDown", 27, 5, 2, "dark", { icon: "arrow-down", label: "Down arrow" });
    add("ArrowRight", 29, 5, 2, "dark", { icon: "arrow-right", label: "Right arrow" });

    // Numeric keypad (columns 32-39). Its "=" key exists on the Mac Plus but PCE has no key
    // code for it, so it is drawn and disabled.
    function pad(code, c, r, s, type, main, rs, label) {
      add(code, c, r, s, type, { main: main, label: label }, { pad: true, rs: rs || 1, disabled: !code });
    }
    pad("NumLock", 32, 1, 2, "dark", "clear", 1, "Keypad clear");
    pad("", 34, 1, 2, "dark", "=", 1, "Keypad =");
    pad("NumpadDivide", 36, 1, 2, "dark", "/", 1, "Keypad /");
    pad("NumpadMultiply", 38, 1, 2, "dark", "*", 1, "Keypad *");
    pad("Numpad7", 32, 2, 2, "light", "7", 1, "Keypad 7");
    pad("Numpad8", 34, 2, 2, "light", "8", 1, "Keypad 8");
    pad("Numpad9", 36, 2, 2, "light", "9", 1, "Keypad 9");
    pad("NumpadSubtract", 38, 2, 2, "dark", "-", 1, "Keypad -");
    pad("Numpad4", 32, 3, 2, "light", "4", 1, "Keypad 4");
    pad("Numpad5", 34, 3, 2, "light", "5", 1, "Keypad 5");
    pad("Numpad6", 36, 3, 2, "light", "6", 1, "Keypad 6");
    pad("NumpadAdd", 38, 3, 2, "dark", "+", 1, "Keypad +");
    pad("Numpad1", 32, 4, 2, "light", "1", 1, "Keypad 1");
    pad("Numpad2", 34, 4, 2, "light", "2", 1, "Keypad 2");
    pad("Numpad3", 36, 4, 2, "light", "3", 1, "Keypad 3");
    pad("NumpadEnter", 38, 4, 2, "dark", "enter", 2, "Keypad enter");
    pad("Numpad0", 32, 5, 4, "light", "0", 1, "Keypad 0");
    pad("NumpadDecimal", 36, 5, 2, "light", ".", 1, "Keypad .");
    return keys;
  }

  const MODIFIER_CODES = ["ShiftLeft", "ControlLeft", "AltLeft"];

  function create(opts) {
    const container = opts.container;
    const onKeyDown = opts.onKeyDown;
    const onKeyUp = opts.onKeyUp;
    const layout = buildLayout();
    const buttons = new Map();          // code -> button
    const held = new Map();             // pointerId -> code (a key held by a pointer)
    const modifiers = {};               // code -> { state: "off" | "latched" | "locked", at: ms of the last tap }
    const toggles = {};                 // code -> true while a locking key (caps lock) is down
    const physical = new Set();         // codes held on the physical keyboard (highlight only)

    container.classList.add("macKeyboard");
    container.setAttribute("role", "group");
    container.setAttribute("aria-label", "On-screen Macintosh Plus keyboard");

    const case_ = document.createElement("div");
    case_.className = "macKeyboardCase";
    case_.style.setProperty("--mac-cols", String(COLUMNS));
    container.appendChild(case_);

    layout.forEach(function (k) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "macKey macKey-" + k.type + (k.pad ? " macKey-pad" : "") + (k.modifier || k.toggle ? " macKey-mod" : "") +
        (!k.pad && k.type === "light" ? " macKey-char" : "");
      b.style.gridColumn = k.c + " / span " + k.s;
      b.style.gridRow = k.r + " / span " + k.rs;
      b.setAttribute("aria-label", k.label || (k.top ? k.main + " (" + k.top + ")" : k.main) || k.code);
      if (k.disabled) {
        b.disabled = true;
        b.title = "Not available: PCE has no key code for it";
      } else {
        b.dataset.code = k.code;
      }
      if (k.icon) {
        b.innerHTML = '<i class="fa-solid fa-' + k.icon + '" aria-hidden="true"></i>';
      } else {
        if (k.top) {
          const top = document.createElement("span");
          top.className = "macTop";
          top.textContent = k.top;
          b.appendChild(top);
        }
        const main = document.createElement("span");
        main.className = "macMain";
        main.textContent = k.main;
        b.appendChild(main);
      }
      if (k.modifier) modifiers[k.code] = { state: "off", at: 0 };
      if (k.toggle) { toggles[k.code] = false; b.setAttribute("aria-pressed", "false"); }
      case_.appendChild(b);
      if (!k.disabled) buttons.set(k.code, b);
    });

    // ---- visual state ----

    function refresh(code) {
      const b = buttons.get(code);
      if (!b) return;
      const heldByPointer = Array.from(held.values()).indexOf(code) >= 0;
      const m = modifiers[code];
      const down = !!toggles[code];
      b.classList.toggle("pressed", heldByPointer || physical.has(code) || !!(m && m.state !== "off") || down);
      b.classList.toggle("latched", !!(m && m.state === "latched"));
      b.classList.toggle("locked", !!(m && m.state === "locked") || down);
      if (m) b.setAttribute("aria-pressed", m.state === "off" ? "false" : "true");
      if (code in toggles) b.setAttribute("aria-pressed", String(down));
    }

    // ---- sending keys ----

    function setModifier(code, state) {
      const m = modifiers[code];
      if (m.state === state) return;
      const wasDown = m.state !== "off";
      const isDown = state !== "off";
      m.state = state;
      if (isDown && !wasDown) onKeyDown(code);
      else if (!isDown && wasDown) onKeyUp(code);
      refresh(code);
    }

    function setToggle(code, down) {
      if (toggles[code] === down) return;
      toggles[code] = down;
      if (down) onKeyDown(code); else onKeyUp(code);
      refresh(code);
    }

    // After an ordinary key is released, one-shot modifiers let go.
    function releaseOneShotModifiers() {
      MODIFIER_CODES.forEach(function (code) {
        if (modifiers[code] && modifiers[code].state === "latched") setModifier(code, "off");
      });
    }

    function tapModifier(code) {
      const m = modifiers[code];
      const now = performance.now();
      if (m.state === "off") {
        setModifier(code, "latched");
        m.at = now;
      } else if (m.state === "latched" && now - m.at < MODIFIER_LOCK_MS) {
        setModifier(code, "locked");
      } else {
        setModifier(code, "off");
      }
    }

    function pressKey(pointerId, code) {
      held.set(pointerId, code);
      onKeyDown(code);
      refresh(code);
    }

    function releasePointer(pointerId) {
      if (!held.has(pointerId)) return false;
      const code = held.get(pointerId);
      held.delete(pointerId);
      onKeyUp(code);
      refresh(code);
      releaseOneShotModifiers();
      return true;
    }

    // ---- pointer input ----

    container.addEventListener("pointerdown", function (e) {
      const b = e.target.closest && e.target.closest("button.macKey");
      if (!b || !b.dataset.code) return;
      e.preventDefault();
      const code = b.dataset.code;
      if (modifiers[code]) { tapModifier(code); return; }
      if (code in toggles) { setToggle(code, !toggles[code]); return; }
      try { b.setPointerCapture(e.pointerId); } catch (err) { /* capture is optional */ }
      pressKey(e.pointerId, code);
    });
    function end(e) { if (releasePointer(e.pointerId)) e.preventDefault(); }
    container.addEventListener("pointerup", end);
    container.addEventListener("pointercancel", end);
    container.addEventListener("lostpointercapture", end);
    container.addEventListener("contextmenu", function (e) { e.preventDefault(); });

    return {
      // Highlights a key held on the physical keyboard (no event is sent).
      setPhysicalKey: function (code, down) {
        if (!buttons.has(code)) return;
        if (down) physical.add(code); else physical.delete(code);
        refresh(code);
      },
      // Lets go of everything held by pointers, of every latched or locked modifier and of
      // caps lock.
      releaseAll: function () {
        Array.from(held.keys()).forEach(function (id) {
          const code = held.get(id);
          held.delete(id);
          onKeyUp(code);
          refresh(code);
        });
        MODIFIER_CODES.forEach(function (code) { if (modifiers[code]) setModifier(code, "off"); });
        Object.keys(toggles).forEach(function (code) { setToggle(code, false); });
        physical.clear();
        buttons.forEach(function (b, code) { refresh(code); });
      },
      getModifierState: function (code) { return modifiers[code] ? modifiers[code].state : null; },
      isToggleDown: function (code) { return !!toggles[code]; },
      getKeyCodes: function () { return Array.from(buttons.keys()); },
      layout: layout,
    };
  }

  const api = { create: create, buildLayout: buildLayout, COLUMNS: COLUMNS };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACKeyboard = api;
})(typeof window !== "undefined" ? window : this);
