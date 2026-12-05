"use strict";
// Headless automation for pce_MAC: the machine driven from Node, with no browser. It is the
// page's own machine wrapper (web/js/core/mac_app.js) with the real WASM core, so floppies,
// the Mac's ejects, SCSI hard disks and snapshots behave as in the page. One grouped API (system, media,
// input, debug, artifacts) serves the MCP server (mcp_server.js), scripts and tests.
//
// The machine only advances when a call asks for time (run, a key tap, typeText, click,
// runUntil...), and the clock is fixed (2026-01-01 12:00 UTC) unless `time` is given, so
// two runs of the same script end in the same state.
//
//   const { createHeadlessAutomation } = require("./automation/headless");
//   const auto = await createHeadlessAutomation();
//   await auto.api.system.boot({ rom: { path: "roms/user/macplus.rom" } });
//   auto.api.system.run({ seconds: 10 });            // emulated seconds
//   const shot = auto.api.artifacts.captureScreenshot();
//
// Apple's ROM is not part of the project: give one to boot, or keep it in
// roms/user/macplus.rom (the default).

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "build", "out");
const CORE_JS = path.join(OUT, "pce_mac_core.js");
const DEFAULT_ROM = path.join(ROOT, "roms", "user", "macplus.rom");
const CLOCK_HZ = 7833600;                 // clock cycles per emulated second
const FRAME_CYCLES = 130240;              // one video frame (60.15 Hz)
const FIXED_TIME = 1767268800;            // 2026-01-01 12:00:00 UTC
const API_VERSION = "1";

const PCE_MACConfig = require(path.join(ROOT, "core", "mac_config.js"));
const PCE_MACKeymap = require(path.join(ROOT, "web", "js", "core", "keymap.js"));
const PCE_MACImage = require(path.join(ROOT, "web", "js", "core", "mac_image.js"));
const PCE_MACHardDisk = require(path.join(ROOT, "web", "js", "core", "mac_hd_image.js"));
const PCE_MACSnapshot = require(path.join(ROOT, "web", "js", "core", "snapshot_codec.js"));
const PCE_MACRomLibrary = require(path.join(ROOT, "web", "js", "core", "rom_library.js"));

// Characters typed by typeText: [KeyboardEvent.code, needs Shift] (US layout).
// Letters and digits are handled separately.
const PUNCTUATION = {
  " ": ["Space", false], "\n": ["Enter", false], "\r": ["Enter", false], "\t": ["Tab", false],
  "-": ["Minus", false], "=": ["Equal", false], "[": ["BracketLeft", false], "]": ["BracketRight", false],
  ";": ["Semicolon", false], "'": ["Quote", false], "\\": ["Backslash", false], ",": ["Comma", false],
  ".": ["Period", false], "/": ["Slash", false], "`": ["Backquote", false],
  "_": ["Minus", true], "+": ["Equal", true], "{": ["BracketLeft", true], "}": ["BracketRight", true],
  ":": ["Semicolon", true], "\"": ["Quote", true], "|": ["Backslash", true], "<": ["Comma", true],
  ">": ["Period", true], "?": ["Slash", true], "~": ["Backquote", true],
  "!": ["Digit1", true], "@": ["Digit2", true], "#": ["Digit3", true], "$": ["Digit4", true],
  "%": ["Digit5", true], "^": ["Digit6", true], "&": ["Digit7", true], "*": ["Digit8", true],
  "(": ["Digit9", true], ")": ["Digit0", true],
};

// Names of the Mac's modifier keys.
const KEY_ALIASES = { Command: "AltLeft", Cmd: "AltLeft", Option: "CtrlLeft", Shift: "ShiftLeft", Return: "Enter" };

function fail(message, code) {
  const err = new Error(message);
  err.code = code || "automation_error";
  return err;
}

function toBuffer(value) {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Buffer.from(value);
  throw fail("Unsupported binary input", "bad_arguments");
}

// Binary argument: { path } | { base64 } | { bytes }.
function readBinary(args, resolve) {
  if (!args || typeof args !== "object") return null;
  const file = args.path || args.file;
  if (typeof file === "string" && file) {
    const full = resolve ? resolve(file) : file;
    if (!fs.existsSync(full)) throw fail("File not found: " + file, "not_found");
    return fs.readFileSync(full);
  }
  if (typeof args.base64 === "string") return Buffer.from(args.base64, "base64");
  if (args.bytes !== undefined && args.bytes !== null) return toBuffer(args.bytes);
  return null;
}

function encodePng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength).copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const table = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const crc = function (buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = function (type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function encodeWav(samples, rate) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }

// Loads the page's machine wrapper with the real core (once per process).
function loadMacApp() {
  if (!fs.existsSync(CORE_JS)) throw fail("Missing " + CORE_JS + ": run scripts/build-core.sh", "core_missing");
  globalThis.PCE_MACCoreFactory = require(CORE_JS);
  globalThis.PCE_MACConfig = PCE_MACConfig;
  globalThis.PCE_MACKeymap = PCE_MACKeymap;
  require(path.join(ROOT, "web", "js", "core", "mac_app.js"));
  return globalThis.PCE_MACApp;
}

async function createHeadlessAutomation(options) {
  const opts = options || {};
  const cwd = path.resolve(opts.cwd || process.cwd());
  const defaultRom = opts.defaultRom === undefined ? DEFAULT_ROM : opts.defaultRom;
  // With confinePaths every path an action reads or writes must stay inside cwd (also after
  // following symbolic links): the MCP server turns this on.
  const confine = !!opts.confinePaths;
  const resolvePath = function (p) {
    const full = path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p);
    if (!confine) return full;
    const outside = function (root, target) {
      const rel = path.relative(root, target);
      return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
    };
    const realRoot = fs.realpathSync(cwd);
    // The deepest existing ancestor decides (a file to be written does not exist yet).
    let probe = full;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    if (outside(cwd, full) || outside(realRoot, fs.realpathSync(probe))) throw fail("Path is outside the working directory: " + p, "path_denied");
    return full;
  };

  let app = null;                    // PCE_MACApp, the machine
  let config = { ramKB: 4096 };
  let romBytes = null;
  let romName = "";
  let timeSetting = FIXED_TIME;
  // Floppies given before the first boot: [{ name, bytes } | null, ...].
  const waiting = [null, null];
  // Floppies the Mac ejected since the last boot: { drive, name, modified, bytes }.
  const ejected = [];
  // SCSI hard disks by unit (0 = SCSI ID 6, 1 = SCSI ID 5): before the first boot they
  // wait here; afterwards the machine has them. A disk given to a running machine waits for
  // the next reset or boot (the Mac only looks for hard disks when it starts): its bytes are
  // kept in hdNext until then (undefined = no change, null = take out).
  const hdWaiting = [null, null];
  const hdNext = [undefined, undefined];
  const pressed = new Set();         // PCE key names held down
  const log = [];

  function requireMachine() {
    if (!app) throw fail("The machine is not booted: call system.boot first", "not_booted");
    return app;
  }

  function onEvent(e) {
    if (e.type === "log") { log.push(String(e.text)); if (log.length > 200) log.shift(); }
    if (e.type === "floppyEjected") {
      const f = e.floppy;
      ejected.push({ drive: f.drive, name: f.name, modified: f.modified, bytes: Buffer.from(f.bytes) });
      if (ejected.length > 16) ejected.shift();
    }
  }

  // ---- durations ----

  // {frames}|{cycles}|{ms}|{seconds}|string ("2s", "500ms", "3frames", "1000cycles") -> cycles
  function toCycles(spec) {
    const value = spec;
    if (value && typeof value === "object") {
      if (value.frames !== undefined) return Math.round(Number(value.frames) * FRAME_CYCLES);
      if (value.cycles !== undefined) return Math.round(Number(value.cycles));
      if (value.ms !== undefined) return Math.round(Number(value.ms) * CLOCK_HZ / 1000);
      if (value.seconds !== undefined) return Math.round(Number(value.seconds) * CLOCK_HZ);
      throw fail("Give frames, cycles, ms or seconds", "bad_arguments");
    }
    if (typeof value === "string") {
      const m = /^\s*([0-9.]+)\s*(frames?|cycles?|ms|s)?\s*$/i.exec(value);
      if (!m) throw fail("Bad duration: " + value, "bad_arguments");
      const n = Number(m[1]);
      const unit = (m[2] || "cycles").toLowerCase();
      if (unit.indexOf("frame") === 0) return Math.round(n * FRAME_CYCLES);
      if (unit === "ms") return Math.round(n * CLOCK_HZ / 1000);
      if (unit === "s") return Math.round(n * CLOCK_HZ);
      return Math.round(n);
    }
    if (typeof value === "number") return Math.round(value);
    throw fail("Give a duration", "bad_arguments");
  }

  function advance(cycles) {
    try { requireMachine().stepCycles(cycles); } catch (err) {
      if (err.code) throw err;
      throw fail(err.message, "machine_stopped");
    }
  }

  // ---- machine ----

  async function startMachine(floppies, hardDisks) {
    const MacApp = loadMacApp();
    if (app) app.dispose();
    app = null;
    let created;
    try {
      created = await MacApp.create({ rom: romBytes, config: config, time: timeSetting, coreDir: OUT + path.sep, onEvent: onEvent });
    } catch (err) {
      throw fail(err.message, /does not match/.test(err.message) ? "core_mismatch" : "boot_failed");
    }
    app = created;
    pressed.clear();
    ejected.length = 0;
    floppies.forEach(function (f, d) {
      if (f && !app.mountFloppy(d, f.bytes, f.name).ok) throw fail("The machine did not accept the floppy " + f.name, "bad_image");
    });
    (hardDisks || [null, null]).forEach(function (h, u) {
      if (h && !app.mountHardDisk(u, h.bytes, h.name).ok) throw fail("The machine did not accept the hard disk " + h.name, "bad_image");
    });
  }

  // The hard disks the next machine gets: the current ones (with the Mac's writes), or the
  // changes that wait for a restart.
  function currentHardDisks() {
    if (!app) return hdWaiting.slice();
    return [0, 1].map(function (u) {
      if (hdNext[u] !== undefined) return hdNext[u];
      return app.flushHardDisk(u);
    });
  }

  function currentFloppies() {
    if (!app) return waiting.slice();
    return [0, 1].map(function (d) { return app.flushFloppy(d); });
  }

  function registers() { return requireMachine().getRegisters(); }

  function floppyInfo(d) {
    if (!app) return waiting[d] ? { name: waiting[d].name, size: waiting[d].bytes.length, modified: false } : null;
    return app.getState().floppies[d];
  }

  function screen() { return requireMachine().captureScreenshot(); }

  function darkPercent(v) {
    let dark = 0;
    for (let i = 0; i < v.rgb.length; i += 3) if (v.rgb[i] < 128) dark++;
    return dark * 100 / (v.width * v.height);
  }

  // ---- the API ----

  const system = {
    // Boots (or restarts) the machine: { ramKB, rom: { path | base64 }, time: "real" | Unix
    // seconds }. The ROM is needed once (default: roms/user/macplus.rom); floppies stay.
    boot: async function (o) {
      const a = o || {};
      let bytes = readBinary(a.rom, resolvePath);
      let name = bytes ? (a.rom.path ? path.basename(a.rom.path) : "custom") : null;
      if (!bytes && !romBytes) {
        if (!defaultRom || !fs.existsSync(defaultRom)) {
          throw fail("No Mac ROM: give rom { path } (Apple's ROM is not part of pce_MAC; see roms/user/README.md)", "no_rom");
        }
        bytes = fs.readFileSync(defaultRom);
        name = path.basename(defaultRom);
      }
      if (bytes) {
        const info = PCE_MACRomLibrary.describe(bytes);
        if (!info.ok) throw fail(info.reason, "bad_rom");
        romBytes = bytes;
        romName = name.replace(/\.[^.]*$/, "") || name;
      }
      if (a.time !== undefined) timeSetting = a.time === "real" ? -1 : Number(a.time);
      if (a.ramKB !== undefined) {
        if (PCE_MACConfig.RAM_SIZES.indexOf(Number(a.ramKB)) < 0) throw fail("ramKB must be one of " + PCE_MACConfig.RAM_SIZES.join(", "), "bad_arguments");
        config = { ramKB: Number(a.ramKB) };
      }
      const floppies = currentFloppies();
      const hardDisks = currentHardDisks();
      waiting[0] = waiting[1] = null;
      hdWaiting[0] = hdWaiting[1] = null;
      hdNext[0] = hdNext[1] = undefined;
      await startMachine(floppies, hardDisks);
      return system.getState();
    },
    // The reset switch (RAM is kept). Hard-disk changes waiting for a restart are applied.
    reset: function () {
      requireMachine().reset();
      hdNext[0] = hdNext[1] = undefined;
      pressed.clear();
      return system.getState();
    },
    // Advances emulated time: { frames } | { ms } | { seconds } | { cycles } (or "2s"...).
    run: function (o) {
      requireMachine();
      const target = toCycles(o);
      const before = countersSync().clock;
      advance(target);
      return { advancedCycles: countersSync().clock - before, state: system.getState() };
    },
    getState: function () {
      if (!app) return { booted: false, floppies: { internal: floppyInfo(0), external: floppyInfo(1) }, hardDisks: { 6: hardDiskInfo(0), 5: hardDiskInfo(1) } };
      const c = countersSync();
      return {
        booted: true,
        apiVersion: API_VERSION,
        config: Object.assign({}, config),
        rom: romName,
        clock: c.clock,
        seconds: c.clock / CLOCK_HZ,
        frame: c.frames,
        video: Object.assign({}, app.getState().video),
        hash: app.getStateHash(),
        registers: registers(),
        floppies: { internal: floppyInfo(0), external: floppyInfo(1) },
        hardDisks: { 6: hardDiskInfo(0), 5: hardDiskInfo(1) },
        ejected: ejected.map(function (f) { return { drive: driveName(f.drive), name: f.name, modified: f.modified }; }),
        keysDown: Array.from(pressed),
      };
    },
    getCapabilities: function () {
      return {
        apiVersion: API_VERSION,
        groups: ["system", "media", "input", "debug", "artifacts"],
        actions: { system: Object.keys(system), media: Object.keys(media), input: Object.keys(input), debug: Object.keys(debug), artifacts: Object.keys(artifacts) },
        machine: "Macintosh Plus",
        formats: PCE_MACImage.EXTENSIONS.slice(),
        fileSystems: ["HFS", "MFS"],
        ramKB: PCE_MACConfig.RAM_SIZES.slice(),
        drives: ["internal", "external"],
        hardDisks: { scsiIds: [6, 5], maxMB: PCE_MACHardDisk.MAX_BYTES / (1024 * 1024) },
        clockHz: CLOCK_HZ,
        frameCycles: FRAME_CYCLES,
        deterministic: true,
        node: process.version,
      };
    },
    // Recent lines the core printed.
    getLog: function () { return log.slice(); },
  };

  function hardDiskImage(a) {
    const bytes = readBinary(a, resolvePath);
    if (!bytes) throw fail("Give path, base64 or bytes", "bad_arguments");
    const problem = PCE_MACHardDisk.checkSize(bytes.length);
    if (problem) throw fail(problem, "bad_image");
    return bytes;
  }

  // Called directly (not through the page's proxy), PCE_MACApp.getCounters returns the object.
  function countersSync() { return app.getCounters(); }

  // "internal" (0) or "external" (1); the default is the internal drive.
  function parseDrive(value) {
    if (value === undefined) return 0;
    const v = String(value).toLowerCase();
    if (v === "internal" || v === "int" || v === "0") return 0;
    if (v === "external" || v === "ext" || v === "1") return 1;
    throw fail("Drive must be internal or external", "bad_arguments");
  }

  function driveName(d) { return d === 1 ? "external" : "internal"; }

  // The Mac ejects its floppies itself; pulling one out while the Mac has it breaks the
  // system (implementation/NOTES.md, finding 13). Only with force: true.
  function refuseIfMacHasFloppy(d, force) {
    if (app && app.hasMountedFloppy(d) && !force) {
      throw fail("The Mac has a floppy in the " + driveName(d) + " drive. Eject it in the Mac first " +
        "(for example input.key { key: \"KeyE\", modifiers: [\"Command\"] } in the Finder), or pass force: true " +
        "to pull it out (the Mac may crash).", "drive_in_use");
    }
  }

  function floppyBytes(d, fromEjected) {
    if (fromEjected) {
      for (let i = ejected.length - 1; i >= 0; i--) if (ejected[i].drive === d) return { name: ejected[i].name, bytes: ejected[i].bytes };
      throw fail("The Mac has not ejected a floppy from the " + driveName(d) + " drive", "no_floppy");
    }
    const f = app ? app.flushFloppy(d) : waiting[d];
    if (!f) throw fail("No floppy in the " + driveName(d) + " drive", "no_floppy");
    return { name: f.name, bytes: Buffer.from(f.bytes) };
  }

  // SCSI ID 6 (unit 0, the default) or 5 (unit 1).
  function parseScsiId(value) {
    if (value === undefined) return 0;
    const v = String(value);
    if (v === "6") return 0;
    if (v === "5") return 1;
    throw fail("A hard disk is SCSI ID 6 or 5", "bad_arguments");
  }

  function scsiId(u) { return u === 1 ? 5 : 6; }

  // { name, size, modified, pending } of a unit: what it holds now, and what waits for a restart.
  function hardDiskInfo(u) {
    if (!app) return hdWaiting[u] ? { name: hdWaiting[u].name, size: hdWaiting[u].bytes.length, modified: false, pending: null } : null;
    const info = app.getHardDiskInfo(u);
    if (!info.disk && !info.pending) return null;
    return {
      name: info.disk ? info.disk.name : null,
      size: info.disk ? info.disk.size : 0,
      modified: info.disk ? info.disk.modified : false,
      pending: info.pending,
    };
  }

  function hardDiskBytes(u) {
    const h = app ? app.flushHardDisk(u) : hdWaiting[u];
    if (!h) throw fail("No hard disk in SCSI ID " + scsiId(u), "no_hard_disk");
    return { name: h.name, bytes: Buffer.from(h.bytes) };
  }

  function openVolume(a) {
    if (a && a.hardDisk !== undefined) {
      const u = parseScsiId(a.hardDisk);
      const volume = PCE_MACHardDisk.openVolume(new Uint8Array(hardDiskBytes(u).bytes), Number(a.volume) || 0);
      if (!volume) throw fail("The hard disk in SCSI ID " + scsiId(u) + " has no HFS or MFS volume the reader can read (is it initialized?)", "no_filesystem");
      return volume;
    }
    const d = parseDrive(a && a.drive);
    const f = floppyBytes(d, a && a.ejected);
    const volume = PCE_MACImage.openVolume(f.bytes);
    if (!volume) throw fail("The floppy has no HFS or MFS volume the reader can read", "no_filesystem");
    return volume;
  }

  // Folder entries of a path ("Folder:Sub" or "Folder/Sub"; "" is the root).
  function folderEntries(volume, folder) {
    let entries = volume.list(volume.rootId);
    String(folder || "").split(/[:/\\]/).filter(Boolean).forEach(function (part) {
      const next = entries.find(function (e) { return e.isDir && e.name.toLowerCase() === part.toLowerCase(); });
      if (!next) throw fail("Folder not found: " + folder, "not_found");
      entries = volume.list(next.id);
    });
    return entries;
  }

  function macText(bytes) {
    return PCE_MACImage.macRoman(bytes, 0, bytes.length).replace(/\r\n?/g, "\n");
  }

  const media = {
    // Inserts a floppy: { drive: "internal" | "external", path | base64 | bytes, name, force }.
    // DiskCopy 4.2 and raw 400K/800K images; a raw image without a volume gets a DiskCopy
    // header. A drive the Mac uses is refused unless force (see ejectFloppy).
    mountFloppy: function (a) {
      const d = parseDrive(a && a.drive);
      const bytes = readBinary(a, resolvePath);
      if (!bytes) throw fail("Give path, base64 or bytes", "bad_arguments");
      const given = a.name || (a.path ? path.basename(a.path) : "disk.image");
      let file;
      try { file = PCE_MACImage.toLibraryFile(given, new Uint8Array(bytes)); } catch (err) { throw fail(err.message, "bad_image"); }
      refuseIfMacHasFloppy(d, a.force);
      if (!app) {
        waiting[d] = { name: file.name, bytes: new Uint8Array(file.bytes) };
      } else {
        const r = app.mountFloppy(d, file.bytes, file.name);
        if (!r.ok) throw fail("The machine did not accept " + given + " (rc " + r.rc + ")", "bad_image");
      }
      return { drive: driveName(d), floppy: floppyInfo(d), converted: !!file.converted };
    },
    // A blank, unformatted floppy (the Mac offers to initialize it): { drive, name, sizeKB:
    // 800 | 400 }. With drive it is inserted, otherwise returned.
    createBlankFloppy: function (a) {
      const o = a || {};
      const name = o.name || "Blank.image";
      const bytes = Buffer.from(PCE_MACImage.createBlankFloppy({ name: name.replace(/\.[^.]*$/, ""), sizeKB: o.sizeKB === 400 ? 400 : 800 }));
      if (o.drive !== undefined) return media.mountFloppy({ drive: o.drive, bytes: bytes, name: name, force: o.force });
      return { size: bytes.length, bytes: bytes };
    },
    // Takes a floppy out from outside the Mac: { drive, force }. Refused while the machine
    // runs unless force: true (the Mac does not expect it and may crash). The Mac's own eject
    // (Finder: Command-E or the Trash) is the normal way; see getState().ejected.
    ejectFloppy: function (a) {
      const d = parseDrive(a && a.drive);
      refuseIfMacHasFloppy(d, a && a.force);
      if (!app) { const had = !!waiting[d]; waiting[d] = null; return { drive: driveName(d), ejected: had }; }
      const r = app.unmountFloppy(d);
      return { drive: driveName(d), ejected: !!r.bytes };
    },
    // Saves the Mac's changes to the floppy image now.
    flushFloppy: function (a) {
      const d = parseDrive(a && a.drive);
      requireMachine().flushFloppy(d);
      return { drive: driveName(d), floppy: floppyInfo(d) };
    },
    // The current image with the Mac's changes: { drive, out, ejected }. With ejected: true,
    // the last floppy the Mac ejected from that drive. Writes it to `out` if given.
    readFloppy: function (a) {
      const d = parseDrive(a && a.drive);
      const f = floppyBytes(d, a && a.ejected);
      if (a && a.out) fs.writeFileSync(resolvePath(a.out), f.bytes);
      return { drive: driveName(d), name: f.name, size: f.bytes.length, sha256: sha256(f.bytes), bytes: a && a.out ? undefined : f.bytes };
    },
    // Lists a folder of the floppy's HFS or MFS volume: { drive, folder: "A:B" | "A/B", ejected }.
    // With hardDisk: 6 | 5 it lists the hard disk's volume instead ({ volume: n } for the
    // n-th HFS partition, default 0).
    listFiles: function (a) {
      const volume = openVolume(a);
      return {
        kind: volume.kind,
        label: volume.label,
        entries: folderEntries(volume, a && a.folder).map(function (e) {
          return e.isDir ? { name: e.name, isDir: true, items: e.items }
            : { name: e.name, isDir: false, size: e.size, resourceSize: e.resourceSize, type: e.type, creator: e.creator };
        }),
      };
    },
    // Reads a file: { drive, path: "Folder:File", fork: "data" | "resource", asText, ejected }.
    // hardDisk and volume as in listFiles.
    // asText decodes Mac Roman and turns CR line ends into "\n".
    readFile: function (a) {
      const volume = openVolume(a);
      const parts = String(a && a.path || "").split(/[:/\\]/).filter(Boolean);
      if (!parts.length) throw fail("Give a file path", "bad_arguments");
      const entry = folderEntries(volume, parts.slice(0, -1).join(":")).find(function (e) {
        return !e.isDir && e.name.toLowerCase() === parts[parts.length - 1].toLowerCase();
      });
      if (!entry) throw fail("File not found: " + a.path, "not_found");
      let data;
      try { data = Buffer.from(a.fork === "resource" ? volume.readResource(entry) : volume.read(entry)); }
      catch (err) { throw fail(err.message, "bad_image"); }
      return a.asText
        ? { name: entry.name, size: data.length, text: macText(data) }
        : { name: entry.name, size: data.length, bytes: data };
    },

    // ---- SCSI hard disks (SCSI ID 6 and 5) ----

    // Puts a hard disk in a unit: { id: 6 | 5 (default 6), path | base64 | bytes, name }. A
    // raw image of 512-byte blocks, up to 128 MB. Before the first boot, or before the
    // machine has run, it is there at once; otherwise it waits for the next reset or boot
    // (pending: true), because the Mac only looks for hard disks when it starts.
    mountHardDisk: function (a) {
      const u = parseScsiId(a && a.id);
      const bytes = hardDiskImage(a);
      const name = a.name || (a.path ? path.basename(a.path) : "harddisk_" + scsiId(u) + ".img");
      if (!app) {
        hdWaiting[u] = { name: name, bytes: new Uint8Array(bytes) };
        return { id: scsiId(u), pending: false, hardDisk: hardDiskInfo(u) };
      }
      const r = app.mountHardDisk(u, bytes, name);
      if (!r.ok) throw fail("The machine did not accept the hard disk " + name, "bad_image");
      if (r.pending) hdNext[u] = { name: name, bytes: new Uint8Array(bytes) };
      return { id: scsiId(u), pending: !!r.pending, hardDisk: hardDiskInfo(u) };
    },
    // A blank hard disk (all zeros): { sizeMB (1-128, default 20), name, id }. The Mac cannot
    // use it until a disk setup program initializes it (implementation/NOTES.md, finding 16).
    // With id it is mounted, otherwise returned.
    createHardDisk: function (a) {
      const o = a || {};
      let bytes;
      try { bytes = Buffer.from(PCE_MACHardDisk.create({ sizeMB: o.sizeMB === undefined ? 20 : Number(o.sizeMB) })); }
      catch (err) { throw fail(err.message, "bad_arguments"); }
      const name = o.name || "Hard disk.img";
      if (o.id !== undefined) return media.mountHardDisk({ id: o.id, bytes: bytes, name: name });
      return { size: bytes.length, bytes: bytes };
    },
    // Takes a hard disk out: { id }. On a machine that has run, it stays until the next reset
    // or boot (pending: true).
    ejectHardDisk: function (a) {
      const u = parseScsiId(a && a.id);
      if (!app) { const had = !!hdWaiting[u]; hdWaiting[u] = null; return { id: scsiId(u), ejected: had, pending: false }; }
      if (!app.getHardDiskInfo(u).disk && hdNext[u] === undefined) return { id: scsiId(u), ejected: false, pending: false };
      const r = app.unmountHardDisk(u);
      if (r.pending) hdNext[u] = null;
      return { id: scsiId(u), ejected: true, pending: !!r.pending };
    },
    // The image with the Mac's writes: { id, out }. Also what it holds (partition map,
    // driver, volumes; see mac_hd_image.js describe).
    readHardDisk: function (a) {
      const u = parseScsiId(a && a.id);
      const h = hardDiskBytes(u);
      if (a && a.out) fs.writeFileSync(resolvePath(a.out), h.bytes);
      const info = PCE_MACHardDisk.describe(new Uint8Array(h.bytes));
      return {
        id: scsiId(u), name: h.name, size: h.bytes.length, sha256: sha256(h.bytes),
        state: info.state, driver: info.driver,
        volumes: info.volumes.map(function (v) { return { name: v.name, kind: v.kind, start: v.start, count: v.count }; }),
        bytes: a && a.out ? undefined : h.bytes,
      };
    },
  };

  // ---- input ----

  function keyEvent(name, down) {
    const m = requireMachine();
    const used = m.key(KEY_ALIASES[name] || name, down);
    if (!used) throw fail("Unknown key: " + name, "bad_arguments");
    if (down) pressed.add(used); else pressed.delete(used);
    return used;
  }

  function charKey(ch) {
    if (/[a-z]/.test(ch)) return ["Key" + ch.toUpperCase(), false];
    if (/[A-Z]/.test(ch)) return ["Key" + ch, true];
    if (/[0-9]/.test(ch)) return ["Digit" + ch, false];
    if (Object.prototype.hasOwnProperty.call(PUNCTUATION, ch)) return PUNCTUATION[ch];
    throw fail("Cannot type the character " + JSON.stringify(ch), "bad_arguments");
  }

  const holdCycles = function (o, def) { return toCycles(o !== undefined ? o : def); };

  const input = {
    // { key: "KeyA" | "Enter" | "Command" | PCE name, action: "tap" | "press" | "release",
    //   modifiers: ["Command", "Shift", "Option"], hold, after }. Command is the Mac's
    // Command key (PCE AltLeft), Option is PCE CtrlLeft.
    key: function (a) {
      requireMachine();
      const action = (a && a.action) || "tap";
      const mods = (a && a.modifiers) || [];
      if (action === "press") keyEvent(a.key, true);
      else if (action === "release") keyEvent(a.key, false);
      else if (action === "tap") {
        mods.forEach(function (m) { keyEvent(m, true); advance(toCycles({ frames: 2 })); });
        keyEvent(a.key, true);
        advance(holdCycles(a.hold, { frames: 4 }));
        keyEvent(a.key, false);
        mods.slice().reverse().forEach(function (m) { keyEvent(m, false); });
        advance(holdCycles(a.after, { frames: 4 }));
      } else throw fail("action is press, release or tap", "bad_arguments");
      return { keysDown: Array.from(pressed) };
    },
    // Types text on the US layout: { text, hold, gap } (durations; default 4 frames each).
    typeText: function (a) {
      requireMachine();
      const text = String(a && a.text !== undefined ? a.text : "");
      Array.from(text).forEach(charKey);           // refuse before typing anything
      for (const ch of text) {
        const k = charKey(ch);
        if (k[1]) { keyEvent("ShiftLeft", true); advance(toCycles({ frames: 2 })); }
        keyEvent(k[0], true);
        advance(holdCycles(a.hold, { frames: 4 }));
        keyEvent(k[0], false);
        if (k[1]) keyEvent("ShiftLeft", false);
        advance(holdCycles(a.gap, { frames: 4 }));
      }
      return { typed: text.length };
    },
    // Relative mouse motion and the button: { dx, dy, button: true | false, after }.
    mouse: function (a) {
      const m = requireMachine();
      m.mouse(a.dx | 0, a.dy | 0, a.button || a.buttons ? 1 : 0);
      if (a.after !== undefined) advance(toCycles(a.after));
      return { ok: true };
    },
    // Moves the pointer in steps of at most 4 pixels, one per frame (the System accelerates
    // larger steps, so the result is not exact). { dx, dy, button } total.
    moveMouse: function (a) {
      const m = requireMachine();
      const dx = a.dx | 0, dy = a.dy | 0;
      const steps = Math.max(Math.ceil(Math.abs(dx) / 4), Math.ceil(Math.abs(dy) / 4), 1);
      let doneX = 0, doneY = 0;
      for (let i = 1; i <= steps; i++) {
        const x = Math.round(dx * i / steps), y = Math.round(dy * i / steps);
        m.mouse(x - doneX, y - doneY, a.button ? 1 : 0);
        doneX = x; doneY = y;
        advance(FRAME_CYCLES);
      }
      return { ok: true };
    },
    // The Mac's one button: { double, hold, gap }.
    click: function (a) {
      const m = requireMachine();
      const times = a && a.double ? 2 : 1;
      for (let i = 0; i < times; i++) {
        m.mouse(0, 0, 1);
        advance(holdCycles(a && a.hold, { frames: 3 }));
        m.mouse(0, 0, 0);
        advance(holdCycles(a && a.gap, { frames: 4 }));
      }
      return { ok: true };
    },
    releaseAll: function () {
      const m = requireMachine();
      Array.from(pressed).forEach(function (key) { m.key(key, false); });
      pressed.clear();
      m.mouse(0, 0, 0);
      return { ok: true };
    },
  };

  const debug = {
    peek: function (a) { return { value: requireMachine().readMemory(Number(a.address), 1)[0] }; },
    poke: function (a) { requireMachine().writeMemory(Number(a.address), [Number(a.value) & 0xff]); return { ok: true }; },
    // { address, length } -> bytes (at most 64K).
    readMemory: function (a) {
      const length = Math.min(Number(a.length) || 1, 65536);
      return { address: Number(a.address), length: length, bytes: Buffer.from(requireMachine().readMemory(Number(a.address), length)) };
    },
    writeMemory: function (a) {
      const data = readBinary(a, resolvePath);
      if (!data) throw fail("Give base64, bytes or path", "bad_arguments");
      return { written: requireMachine().writeMemory(Number(a.address), new Uint8Array(data)) };
    },
    getRegisters: function () { return registers(); },
    getStateHash: function () { return { hash: requireMachine().getStateHash() }; },
    // Runs until a byte (or masked byte) at an address has a value, up to maxFrames.
    // { address, value, mask, maxFrames } -> { matched, frames }
    runUntilMemory: function (a) {
      const m = requireMachine();
      const mask = a.mask === undefined ? 0xff : Number(a.mask);
      const limit = Number(a.maxFrames || 600);
      for (let i = 0; i <= limit; i++) {
        if ((m.readMemory(Number(a.address), 1)[0] & mask) === (Number(a.value) & mask)) return { matched: true, frames: i };
        if (i < limit) advance(FRAME_CYCLES);
      }
      return { matched: false, frames: limit };
    },
    // Runs until the screen has not changed for `stableFrames` frames and, if given, at least
    // minDarkPercent of the pixels are dark (the Mac's gray desktop is 50 %).
    // { stableFrames, maxFrames, minDarkPercent } -> { stable, frames }
    runUntilStable: function (a) {
      requireMachine();
      const need = Number(a && a.stableFrames || 30), limit = Number(a && a.maxFrames || 3000);
      let last = null, same = 0;
      for (let i = 0; i < limit; i++) {
        advance(FRAME_CYCLES);
        const v = screen();
        const h = sha256(v.rgb);
        same = h === last ? same + 1 : 0;
        last = h;
        if (same >= need && (!a || !a.minDarkPercent || darkPercent(v) >= a.minDarkPercent)) return { stable: true, frames: i + 1 };
      }
      return { stable: false, frames: limit };
    },
  };

  const artifacts = {
    // The screen as a PNG (written to `out` if given), with a hash of the pixels.
    captureScreenshot: function (a) {
      const v = screen();
      const png = encodePng(v.width, v.height, v.rgb);
      if (a && a.out) fs.writeFileSync(resolvePath(a.out), png);
      return {
        width: v.width, height: v.height,
        sha256: sha256(v.rgb),
        darkPixelPercent: Math.round(darkPercent(v) * 10) / 10,
        png: a && a.out ? undefined : png,
        path: a && a.out ? resolvePath(a.out) : undefined,
      };
    },
    // Runs `duration` (default 1 s) and returns the sound made as a WAV (22 255 Hz, mono).
    captureAudio: function (a) {
      const m = requireMachine();
      const samples = m.stepCycles(toCycles(a && (a.frames !== undefined || a.seconds !== undefined || a.ms !== undefined || a.cycles !== undefined) ? a : { seconds: 1 }), true).audio;
      let peak = 0;
      samples.forEach(function (s) { peak = Math.max(peak, Math.abs(s)); });
      const wav = encodeWav(samples, 22255);
      if (a && a.out) fs.writeFileSync(resolvePath(a.out), wav);
      return { samples: samples.length, rate: 22255, peak: peak, wav: a && a.out ? undefined : wav, path: a && a.out ? resolvePath(a.out) : undefined };
    },
    // A snapshot (memory and floppies) as .pcemacsnap bytes, the page's format.
    // Not available while a hard disk is mounted (hard_disk_mounted).
    saveSnapshot: async function (a) {
      let snap;
      try { snap = requireMachine().saveSnapshot(); } catch (err) {
        if (err.name === "HardDiskMountedError") throw fail(err.message, "hard_disk_mounted");
        throw err;
      }
      const bytes = Buffer.from(await PCE_MACSnapshot.encode({ config: snap.config, romLabel: romName, memory: snap.memory, floppies: snap.floppies }));
      if (a && a.out) fs.writeFileSync(resolvePath(a.out), bytes);
      return { size: bytes.length, path: a && a.out ? resolvePath(a.out) : undefined, bytes: a && a.out ? undefined : bytes };
    },
    // Restores a snapshot { path | base64 | bytes }; the machine must be booted with the
    // snapshot's ROM.
    loadSnapshot: async function (a) {
      const m = requireMachine();
      const data = readBinary(a, resolvePath);
      if (!data) throw fail("Give path, base64 or bytes", "bad_arguments");
      let decoded;
      try { decoded = await PCE_MACSnapshot.decode(new Uint8Array(data)); } catch (err) { throw fail(err.message, "bad_snapshot"); }
      if (decoded.meta.romLabel && decoded.meta.romLabel !== romName) {
        throw fail("The snapshot needs the ROM \"" + decoded.meta.romLabel + "\" (booted with \"" + romName + "\")", "rom_mismatch");
      }
      try { await m.loadSnapshot(decoded.snapshot); } catch (err) {
        throw fail(err.message, err.name === "HardDiskMountedError" ? "hard_disk_mounted" : "bad_snapshot");
      }
      config = Object.assign({}, decoded.snapshot.config);
      pressed.clear();
      return system.getState();
    },
  };

  return {
    api: { apiVersion: API_VERSION, system: system, media: media, input: input, debug: debug, artifacts: artifacts },
    dispose: function () { if (app) app.dispose(); app = null; },
  };
}

module.exports = { createHeadlessAutomation, API_VERSION, encodePng, CLOCK_HZ, FRAME_CYCLES, FIXED_TIME };
