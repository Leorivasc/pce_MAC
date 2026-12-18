// Pure logic of the Neon Deck page (deck.html): no DOM, no p5, no machine. The deck
// scripts use it in the page, and tests/library/deck_logic.test.js loads it in Node.
//
// - clipPathFor / fitAspect: the emulator screen is a DOM canvas over the p5 canvas; the
//   deck panels drawn above it are cut out of it with an even-odd clip path.
// - LAYOUT_PRESETS / defaultPanels / topPanelAt / moveToEnd: the panel rectangles of each
//   preset, the panel under a point (for file drops) and a panel brought to the top.
// - keyRects / tapModifier: the on-screen Mac Plus keyboard (the layout table comes from
//   js/app/keyboard.js) and its one-shot / locked modifiers.
// - readLowMemory / rateStep: the TELEMETRY panel values from the Mac's low-memory
//   globals and from two samples of the machine counters.
(function (root) {
  "use strict";

  // ---- the screen overlay ----

  // CSS clip-path that keeps rect and removes the parts of holes that overlap it. The
  // coordinates of the path are relative to rect. "" when no hole overlaps rect.
  function clipPathFor(rect, holes) {
    let cuts = "";
    for (const hole of holes || []) {
      const x0 = Math.max(0, hole.x - rect.x);
      const y0 = Math.max(0, hole.y - rect.y);
      const x1 = Math.min(rect.w, hole.x + hole.w - rect.x);
      const y1 = Math.min(rect.h, hole.y + hole.h - rect.y);
      if (x1 > x0 && y1 > y0) cuts += " M" + x0 + " " + y0 + " H" + x1 + " V" + y1 + " H" + x0 + " Z";
    }
    return cuts ? "path(evenodd, 'M0 0 H" + rect.w + " V" + rect.h + " H0 Z" + cuts + "')" : "";
  }

  // The largest size with the given aspect (width / height) that fits in the area, in
  // whole pixels, at least 1 x 1.
  function fitAspect(areaW, areaH, aspect) {
    let w = Math.max(1, Math.floor(areaW));
    let h = Math.round(w / aspect);
    if (h > areaH) {
      h = Math.max(1, Math.floor(areaH));
      w = Math.max(1, Math.round(h * aspect));
    }
    return { w: w, h: Math.max(1, h) };
  }

  // ---- layout presets ----

  const SCREEN_ASPECT = 512 / 342;
  const LAYOUT_PRESETS = {
    emulation: ["screen", "machine", "panels", "media", "telemetry"],
    work: ["screen", "machine", "panels", "media", "feed", "library", "snapshots"],
    storage: ["screen", "machine", "panels", "media", "library", "harddisks", "remote"],
  };
  const PRESET_NAMES = Object.keys(LAYOUT_PRESETS);

  function isPreset(name) {
    return Object.prototype.hasOwnProperty.call(LAYOUT_PRESETS, name);
  }

  // The smallest canvas of the deck page. It holds every panel of every preset at its
  // minimum size: in height the side column of EMULATION (MACHINE 200, MEDIA 250 and
  // TELEMETRY 340 px), in width the low row of STORAGE (library 320 and hard disks 290 px).
  // In a smaller window the page scrolls.
  const MIN_CANVAS = { w: 1140, h: 850 };

  // Every panel of the deck with its rectangle for the preset, computed from the size of
  // the browser window. visible tells if the preset shows it.
  //
  // Three columns: the left one (Neon Deck tools, PANELS, SNAPSHOTS), the middle one (the
  // screen and the low row under it) and the side one (MACHINE, MEDIA and one panel under
  // them). The panels of a column never overlap and never go below the canvas.
  function defaultPanels(preset, viewW, viewH) {
    const name = isPreset(preset) ? preset : "work";
    const cw = Math.max(MIN_CANVAS.w, viewW - 44);
    const ch = Math.max(MIN_CANVAS.h, viewH - 44);
    // The screen follows the window (at least 700 px), not the canvas: in a short window
    // it stays in view and the page scrolls to the panels under it.
    const windowH = Math.max(700, viewH - 44);
    const gap = 10;
    const left = 160;
    const sideW = 330;
    const sideX = cw - sideW - 18;
    const screenW = sideX - gap - left;
    // The screen panel has a 24 px title bar and an 18 px footer around the display.
    const fitH = Math.round((screenW - 12) / SCREEN_ASPECT + 42);
    const screenH = Math.min(fitH, name === "emulation" ? windowH - 40 : Math.round(windowH * 0.62));
    // The low row, at least as high as its tallest minimum (the hard disks). In EMULATION
    // the screen takes the whole height: the low-row panels (hidden there, opened from
    // PANELS) go up over the bottom of the screen to stay inside the canvas.
    const lowH = Math.max(220, ch - (28 + screenH + gap) - 12);
    const lowY = Math.min(28 + screenH + gap, ch - 12 - lowH);
    // The side column: MACHINE, MEDIA, then the panel under them (DATA FEED, TELEMETRY,
    // REMOTE SYNC) to the bottom of the canvas. MEDIA ends with the screen when it can, at
    // most 300 px, and gets shorter (to its 250 px) to leave TELEMETRY its 340 px. Outside
    // EMULATION the other panels under MEDIA start with the low row.
    const machineH = 200;
    const mediaY = 28 + machineH + gap;
    const mediaH = Math.max(250, Math.min(screenH - machineH - gap, 300, ch - 12 - 340 - gap - mediaY));
    const underMediaY = mediaY + mediaH + gap;
    const telemetryH = ch - 12 - underMediaY;
    const sideLowY = name === "emulation" ? underMediaY : Math.max(lowY, underMediaY);
    const sideLowH = ch - 12 - sideLowY;
    // The left column: the Neon Deck tools (they end at y = 288), PANELS, SNAPSHOTS.
    const panelsY = 298;
    const panelsH = 300;
    const snapY = panelsY + panelsH + gap;
    const snapH = Math.min(220, ch - snapY - 12);
    // STORAGE: the hard disks on the right of the low row, the library on the left.
    const rightW = Math.max(290, Math.round(screenW * 0.4));
    const leftW = screenW - rightW - gap;
    const rightX = left + leftW + gap;
    // WORK gives the low row to the library; STORAGE shares it with the hard disks.
    const libraryW = name === "storage" ? leftW : screenW;
    const panels = [
      { key: "screen", x: left, y: 28, w: screenW, h: screenH, label: "MACINTOSH PLUS", accent: "line", minSize: { w: 300, h: 240 } },
      { key: "machine", x: sideX, y: 28, w: sideW, h: machineH, label: "MACHINE", accent: "amber", minSize: { w: 260, h: 190 } },
      { key: "panels", x: 18, y: panelsY, w: 132, h: panelsH, label: "PANELS", accent: "amber", minSize: { w: 120, h: 290 } },
      { key: "media", x: sideX, y: 28 + machineH + gap, w: sideW, h: mediaH, label: "MEDIA", accent: "pink", minSize: { w: 260, h: 250 } },
      { key: "keyboard", x: left, y: lowY, w: screenW, h: lowH, label: "KEYBOARD", accent: "line", minSize: { w: 480, h: 150 } },
      { key: "library", x: left, y: lowY, w: libraryW, h: lowH, label: "FLOPPY LIBRARY", accent: "amber", minSize: { w: 320, h: 200 } },
      { key: "harddisks", x: rightX, y: lowY, w: rightW, h: lowH, label: "HARD DISKS (SCSI)", accent: "pink", minSize: { w: 280, h: 220 } },
      { key: "snapshots", x: 18, y: snapY, w: 132, h: snapH, label: "SNAPSHOTS", accent: "amber", minSize: { w: 120, h: 160 } },
      { key: "feed", x: sideX, y: sideLowY, w: sideW, h: sideLowH, label: "DATA FEED", accent: "line", minSize: { w: 220, h: 120 } },
      // EMULATION shows TELEMETRY in place of the DATA FEED.
      { key: "telemetry", x: sideX, y: underMediaY, w: sideW, h: telemetryH, label: "TELEMETRY", accent: "line", minSize: { w: 300, h: 340 } },
      { key: "remote", x: sideX, y: sideLowY, w: sideW, h: sideLowH, label: "REMOTE SYNC (WEBDAV)", accent: "pink", minSize: { w: 320, h: 230 } },
    ];
    const visible = new Set(LAYOUT_PRESETS[name]);
    for (const panel of panels) panel.visible = visible.has(panel.key);
    return panels;
  }

  // The key of the topmost panel that contains the point (the last one in drawing order),
  // or null. Panels are { key, x, y, w, h }.
  function topPanelAt(panels, x, y) {
    for (let i = panels.length - 1; i >= 0; i--) {
      const p = panels[i];
      if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return p.key;
    }
    return null;
  }

  // A copy of the list with the items of the key moved to the end, in the same order.
  // The deck draws panels in list order, so the last one is on top. keyOf reads the key
  // of an item.
  function moveToEnd(list, key, keyOf) {
    const rest = list.filter(function (item) { return keyOf(item) !== key; });
    const moved = list.filter(function (item) { return keyOf(item) === key; });
    return rest.concat(moved);
  }

  // ---- the on-screen keyboard ----

  // Rectangles of the keys of a grid layout (js/app/keyboard.js: c = first column, s =
  // column span, r = row, rs = row span, all from 1) in the box x, y, w, h. The cells
  // keep their proportion: a column is half a key wide and a row is one key high.
  function keyRects(layout, columns, rows, x, y, w, h) {
    const col = Math.min(w / columns, h / rows / 2);
    const row = col * 2;
    const gap = Math.max(1, col * 0.12);
    return layout.map(function (k) {
      return {
        key: k,
        x: x + (k.c - 1) * col + gap / 2,
        y: y + (k.r - 1) * row + gap / 2,
        w: k.s * col - gap,
        h: (k.rs || 1) * row - gap,
      };
    });
  }

  // A tap on a modifier key (shift, option, command): the first tap holds it for the next
  // key ("latched"), a second tap within lockMs locks it, any other tap lets it go. state
  // is "off" | "latched" | "locked"; at is the time of the tap that latched it.
  function tapModifier(state, at, now, lockMs) {
    if (state === "off") return { state: "latched", at: now };
    if (state === "latched" && now - at < lockMs) return { state: "locked", at: at };
    return { state: "off", at: 0 };
  }

  // ---- telemetry ----

  // Low-memory globals of the Macintosh (Inside Macintosh). The 68000 is big-endian.
  const LOW_MEMORY = {
    MemTop: 0x108,     // long: the end of RAM
    BufPtr: 0x10c,     // long: the end of the memory the application can use
    HeapEnd: 0x114,    // long: the end of the application heap zone
    ApplLimit: 0x130,  // long: the limit of the application heap
    Ticks: 0x16a,      // long: +1 at each vertical blanking interrupt (60.15 Hz)
    SysZone: 0x2a6,    // long: the start of the system heap zone
    ApplZone: 0x2aa,   // long: the start of the application heap zone
    CurApName: 0x910,  // Str31: the name of the current application
  };
  const READ_START = 0x100;
  const READ_LENGTH = 0x930 - READ_START;

  function u32(bytes, addr) {
    const o = addr - READ_START;
    return ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  }

  // The low-memory values from the bytes read at READ_START (READ_LENGTH of them).
  // valid is false until the Mac has set them up: MemTop must be the RAM size and the
  // zones must be in order. appName keeps only printable ASCII.
  function readLowMemory(bytes, ramBytes) {
    const v = {
      memTop: u32(bytes, LOW_MEMORY.MemTop),
      bufPtr: u32(bytes, LOW_MEMORY.BufPtr),
      heapEnd: u32(bytes, LOW_MEMORY.HeapEnd),
      applLimit: u32(bytes, LOW_MEMORY.ApplLimit),
      ticks: u32(bytes, LOW_MEMORY.Ticks),
      sysZone: u32(bytes, LOW_MEMORY.SysZone),
      applZone: u32(bytes, LOW_MEMORY.ApplZone),
      appName: "",
    };
    const nameAt = LOW_MEMORY.CurApName - READ_START;
    const length = Math.min(31, bytes[nameAt] || 0);
    for (let i = 0; i < length; i++) {
      const c = bytes[nameAt + 1 + i];
      v.appName += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : "?";
    }
    v.valid = v.memTop > 0 && (!ramBytes || v.memTop === ramBytes) &&
      v.sysZone < v.applZone && v.applZone <= v.heapEnd && v.heapEnd <= v.applLimit && v.applLimit <= v.memTop;
    return v;
  }

  // Rates between two samples { t (ms), clock (CPU clock count), frames, ticks }. null
  // when the time did not move or a counter moved back (a restart or a snapshot load).
  function rateStep(previous, sample) {
    if (!previous) return null;
    const dt = (sample.t - previous.t) / 1000;
    const clocks = sample.clock - previous.clock;
    const frames = sample.frames - previous.frames;
    const ticks = sample.ticks - previous.ticks;
    if (!(dt > 0) || clocks < 0 || frames < 0) return null;
    return {
      dt: dt,
      mhz: clocks / dt / 1e6,
      fps: frames / dt,
      // Ticks is a guest value: it is garbage before the Mac sets it, so a jump is ignored.
      tickHz: ticks >= 0 && ticks <= dt * 1000 ? ticks / dt : 0,
    };
  }

  // "1.5 MB", "12.0 KB", "512 B". No "| 0": sizes can pass 2 GB (the host heap).
  function formatSize(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return Math.round(n) + " B";
  }

  const api = {
    clipPathFor: clipPathFor,
    fitAspect: fitAspect,
    SCREEN_ASPECT: SCREEN_ASPECT,
    LAYOUT_PRESETS: LAYOUT_PRESETS,
    MIN_CANVAS: MIN_CANVAS,
    PRESET_NAMES: PRESET_NAMES,
    isPreset: isPreset,
    defaultPanels: defaultPanels,
    topPanelAt: topPanelAt,
    moveToEnd: moveToEnd,
    keyRects: keyRects,
    tapModifier: tapModifier,
    LOW_MEMORY: LOW_MEMORY,
    READ_START: READ_START,
    READ_LENGTH: READ_LENGTH,
    readLowMemory: readLowMemory,
    rateStep: rateStep,
    formatSize: formatSize,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACDeckLogic = api;
})(typeof window !== "undefined" ? window : this);
