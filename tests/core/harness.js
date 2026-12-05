// Loads the Mac Plus core (build/out/pce_mac_core.js) in Node and gives a small API
// over its pce_mac_* functions. Each call to createCore makes an independent machine.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(ROOT, "build", "out");
const CORE = path.join(OUT, "pce_mac_core.js");
const MacConfig = require(path.join(ROOT, "core", "mac_config.js"));

const CLOCK = 7833600;
const FRAME_CYCLES = 130240;            // 704 x 370 dots at 15.6672 MHz = 60.15 Hz
const FIXED_TIME = 567993600;           // 1988-01-01 00:00:00 UTC

// User-supplied files (copyrighted, never in the repository; see roms/user/README.md).
function userFile(envName, defaultName) {
  const p = process.env[envName] || path.join(ROOT, "roms", "user", defaultName);
  return fs.existsSync(p) ? p : null;
}
const ROM_FILE = userFile("PCE_MAC_ROM", "macplus.rom");
const SYSTEM_DISK = userFile("PCE_MAC_SYSTEM_DISK", "system.image");
// A 20 MB SCSI hard disk already initialized by a disk setup program (it holds Apple's
// driver, so it is never in the repository).
const HARD_DISK = userFile("PCE_MAC_HARD_DISK", "hd20-blank.img");

// A ROM of 0xFF bytes: the machine is built and clocked, the CPU only takes exceptions.
const BLANK_ROM = Buffer.alloc(131072, 0xff);

function requireCore() {
  if (!fs.existsSync(CORE)) throw new Error("Missing " + CORE + ": run scripts/build-core.sh first");
  return require(CORE);
}

// options: rom (bytes), floppies ([bytes|null, bytes|null] with .ext names), floppyExt,
//          hardDisk (bytes), scsi (true: the SCSI controller, for hdAttach), ramKB,
//          time (seconds or -1 for the real time),
//          configText (raw text, replaces the generated one), log (function)
async function createCore(options) {
  const opts = Object.assign({ rom: BLANK_ROM, floppies: [], floppyExt: ".image", time: FIXED_TIME }, options || {});
  const factory = requireCore();
  const logLines = [];
  const M = await factory({
    print: function (t) { logLines.push(t); if (opts.log) opts.log(t); },
    printErr: function (t) { logLines.push(t); if (opts.log) opts.log(t); }
  });

  function withStr(text, fn) {
    const n = M.lengthBytesUTF8(text) + 1;
    const p = M._malloc(n);
    M.stringToUTF8(text, p, n);
    try { return fn(p); } finally { M._free(p); }
  }

  M.FS.mkdir("/mac");
  M.FS.mkdir("/disks");
  M.FS.writeFile("/mac/mac-plus.rom", opts.rom);
  const floppyFiles = [null, null];
  for (let d = 0; d < 2; d++) {
    if (opts.floppies[d]) {
      floppyFiles[d] = "/disks/fd" + (d + 1) + opts.floppyExt;
      M.FS.writeFile(floppyFiles[d], opts.floppies[d]);
    }
  }
  if (opts.hardDisk) M.FS.writeFile("/disks/hd0.img", opts.hardDisk);

  M._pce_mac_set_time(opts.time);

  const cfgText = opts.configText !== undefined ? opts.configText : MacConfig.build({
    romFile: "/mac/mac-plus.rom",
    ramKB: opts.ramKB || 4096,
    floppies: floppyFiles,
    hardDisk: opts.hardDisk ? "/disks/hd0.img" : null,
    scsi: !!opts.scsi
  });
  const rc = withStr(cfgText, function (p) { return M._pce_mac_init(p); });

  const api = {
    M: M,
    rc: rc,
    log: logLines,
    floppyFiles: floppyFiles,
    version: function () { return M._pce_mac_version(); },
    init: function (text) { return withStr(text, function (p) { return M._pce_mac_init(p); }); },
    reset: function () { M._pce_mac_reset(); },
    stepCycles: function (n) { return M._pce_mac_step_cycles(n); },
    stepFrame: function () { return M._pce_mac_step_frame(); },
    stepFrames: function (n) {
      for (let i = 0; i < n; i++) {
        const r = M._pce_mac_step_frame();
        if (r !== 0) return r;
      }
      return 0;
    },
    stepSeconds: function (s) { return M._pce_mac_step_cycles(Math.round(s * CLOCK)); },
    clock: function () { return M._pce_mac_clock_count(); },
    frame: function () { return M._pce_mac_frame_count(); },
    hash: function () { return M.UTF8ToString(M._pce_mac_state_hash()); },
    peek8: function (a) { return M._pce_mac_peek8(a); },
    peek32: function (a) {
      return ((M._pce_mac_peek8(a) << 24) | (M._pce_mac_peek8(a + 1) << 16) | (M._pce_mac_peek8(a + 2) << 8) | M._pce_mac_peek8(a + 3)) >>> 0;
    },
    poke8: function (a, v) { M._pce_mac_poke8(a, v); },
    reg: function (name) { return withStr(name, function (p) { return M._pce_mac_reg(p); }); },
    keyCode: function (name) { return withStr(name, function (p) { return M._pce_mac_key_from_name(p); }); },
    key: function (event, code) { M._pce_mac_key(event, code); },
    mouse: function (dx, dy, buttons) { M._pce_mac_mouse(dx, dy, buttons); },
    msg: function (msg, val) {
      return withStr(msg, function (pm) { return withStr(val || "", function (pv) { return M._pce_mac_msg(pm, pv); }); });
    },
    // Floppies. drive: 0 (internal) or 1 (external). Paths are in the module's file system.
    diskInsert: function (drive, file) { return withStr(file, function (p) { return M._pce_mac_disk_insert(drive, p); }); },
    diskEject: function (drive) { return M._pce_mac_disk_eject(drive); },
    diskFlush: function (drive) { return M._pce_mac_disk_flush(drive); },
    diskModified: function (drive) { return M._pce_mac_disk_modified(drive); },
    diskInserted: function (drive) { return M._pce_mac_disk_inserted(drive); },
    // SCSI hard disks. unit: 0 (SCSI ID 6) or 1 (SCSI ID 5). See pce_mac_hd_attach.
    hdAttach: function (unit, file) { return withStr(file, function (p) { return M._pce_mac_hd_attach(unit, p); }); },
    hdDetach: function (unit) { return M._pce_mac_hd_detach(unit); },
    hdAttached: function (unit) { return M._pce_mac_hd_attached(unit); },
    hdWrites: function (unit) { return M._pce_mac_hd_writes(unit); },
    hdActivity: function () { return M._pce_mac_hd_activity(); },
    // The names of the volumes the Mac has mounted (its VCB queue, low memory 0x356).
    volumes: function () {
      const names = [];
      for (let vcb = api.peek32(0x358), n = 0; vcb && n < 16; vcb = api.peek32(vcb), n++) {
        let name = "";
        for (let i = 0; i < M._pce_mac_peek8(vcb + 44); i++) name += String.fromCharCode(M._pce_mac_peek8(vcb + 45 + i));
        names.push(name);
      }
      return names;
    },
    writeFile: function (file, bytes) { M.FS.writeFile(file, bytes); },
    readFile: function (file) { return Buffer.from(M.FS.readFile(file)); },
    audio: function () {
      const n = M._pce_mac_audio_count();
      const samples = Int16Array.from(new Int16Array(M.HEAPU8.buffer, M._pce_mac_audio_buf(), n));
      M._pce_mac_audio_clear();
      return samples;
    },
    audioTotal: function () { return M._pce_mac_audio_total(); },
    audioRate: function () { return M._pce_mac_audio_rate(); },
    audioDropped: function () { return M._pce_mac_audio_dropped(); },
    screen: function () {
      const w = M._pce_mac_video_width();
      const h = M._pce_mac_video_height();
      const p = M._pce_mac_video_buf();
      return { width: w, height: h, rgb: Buffer.from(M.HEAPU8.subarray(p, p + w * h * 3)) };
    }
  };

  // Presses and releases a key, holding it for a few frames so the ROM sees it.
  api.tap = function (name, frames) {
    const code = api.keyCode(name);
    if (!code) throw new Error("Unknown key: " + name);
    api.key(1, code); api.stepFrames(frames || 6);
    api.key(2, code); api.stepFrames(frames || 6);
  };

  // Moves the mouse in small steps (one per frame), as a real mouse does.
  api.moveMouse = function (dx, dy, buttons) {
    const steps = Math.max(Math.ceil(Math.abs(dx) / 4), Math.ceil(Math.abs(dy) / 4), 1);
    let doneX = 0, doneY = 0;
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(dx * i / steps), y = Math.round(dy * i / steps);
      api.mouse(x - doneX, y - doneY, buttons || 0);
      doneX = x; doneY = y;
      api.stepFrame();
    }
  };

  return api;
}

// Fraction of black pixels in a rectangle of a screen ({width, height, rgb}).
function darkRatio(screen, x0, y0, x1, y1) {
  let dark = 0, total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (screen.rgb[(y * screen.width + x) * 3] < 128) dark++;
      total++;
    }
  }
  return dark / total;
}

// Writes a screen as an RGB PNG (for looking at test results).
function savePng(file, screen) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  }
  const w = screen.width, h = screen.height;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) screen.rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))
  ]));
}

module.exports = {
  createCore: createCore,
  darkRatio: darkRatio,
  savePng: savePng,
  ROOT: ROOT,
  OUT: OUT,
  CLOCK: CLOCK,
  FRAME_CYCLES: FRAME_CYCLES,
  FIXED_TIME: FIXED_TIME,
  ROM_FILE: ROM_FILE,
  SYSTEM_DISK: SYSTEM_DISK,
  HARD_DISK: HARD_DISK,
  BLANK_ROM: BLANK_ROM
};
