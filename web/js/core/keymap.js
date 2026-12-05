// Maps KeyboardEvent.code to PCE key names (pce_key_from_string) for the Mac Plus
// keyboard (PCE's US key map). On that keyboard PCE's "AltLeft" is Command and
// "CtrlLeft" is Option. The host's Alt and Meta (Windows or Command) keys become
// Command; Ctrl and AltGr become Option. The Mac Plus has no Escape, no function keys
// and no Home/End/Page keys: those are not mapped (Escape releases the mouse).
// Num Lock is the keypad's Clear key.
(function (root) {
  "use strict";

  const MAP = {
    Backquote: "Backquote",
    Digit1: "1", Digit2: "2", Digit3: "3", Digit4: "4", Digit5: "5",
    Digit6: "6", Digit7: "7", Digit8: "8", Digit9: "9", Digit0: "0",
    Minus: "Minus", Equal: "Equal", Backspace: "Backspace", Tab: "Tab",
    BracketLeft: "LeftBracket", BracketRight: "RightBracket",
    Enter: "Return", Semicolon: "Semicolon", Quote: "Quote", Backslash: "Backslash",
    Comma: "Comma", Period: "Period", Slash: "Slash", Space: "Space",
    ShiftLeft: "ShiftLeft", ShiftRight: "ShiftLeft",
    CapsLock: "CapsLock",
    AltLeft: "AltLeft", MetaLeft: "AltLeft", MetaRight: "AltLeft",
    ControlLeft: "CtrlLeft", ControlRight: "CtrlLeft", AltRight: "CtrlLeft",
    ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    NumLock: "NumLock",
    Numpad0: "KP_0", Numpad1: "KP_1", Numpad2: "KP_2", Numpad3: "KP_3", Numpad4: "KP_4",
    Numpad5: "KP_5", Numpad6: "KP_6", Numpad7: "KP_7", Numpad8: "KP_8", Numpad9: "KP_9",
    NumpadDivide: "KP_Slash", NumpadMultiply: "KP_Star", NumpadSubtract: "KP_Minus",
    NumpadAdd: "KP_Plus", NumpadEnter: "KP_Enter", NumpadDecimal: "KP_Period",
  };
  for (let c = 65; c <= 90; c++) {
    MAP["Key" + String.fromCharCode(c)] = String.fromCharCode(c).toLowerCase();
  }

  function pceKeyName(code) {
    return Object.prototype.hasOwnProperty.call(MAP, code) ? MAP[code] : null;
  }

  const api = { pceKeyName: pceKeyName, MAP: MAP };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACKeymap = api;
})(typeof self !== "undefined" ? self : this);
