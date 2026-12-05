// PCE_MACApp: the machine as the shell sees it. It runs inside the emulation
// worker and wraps the WASM core (pce_mac_core) with: the run loop at real-time
// pace (or faster), video rendering, audio output, keyboard/mouse input, floppy
// media, SCSI hard disks and debugging access. The main thread talks to it through
// js/core/app_proxy.js and emulator_worker.js.
//
// Usage (inside the worker):
//   const app = await PCE_MACApp.create({ canvas, audioPort, rom, config, onEvent });
//   app.start();
// It also runs in Node without a canvas (tests/core/mac_app.test.js): the globals
// PCE_MACCoreFactory, PCE_MACConfig and PCE_MACKeymap must be set first.
(function (root) {
  "use strict";

  const MAC_CPU_CLOCK = 7833600;       // clock units per emulated second
  const CORE_API_VERSION = 3;          // see pce_mac_version in core/mac_glue.c
  const MAX_CATCHUP_MS = 100;          // never emulate more than 100 ms at once
  const MAX_WORK_MS = 50;              // cut a tick short after this much work
  const TURBO_WORK_MS = 12;            // working time per tick at maximum speed
  const STATS_INTERVAL_MS = 500;
  const TURBO_PAINT_INTERVAL_MS = 100;  // at maximum speed the picture is refreshed 10 times a second
  const DEFAULT_CONFIG = { ramKB: 4096 };
  const HD_UNITS = 2;                  // unit 0 = SCSI ID 6, unit 1 = SCSI ID 5
  const HD_MAX_BYTES = 128 * 1024 * 1024;

  function withStr(M, text, fn) {
    const n = M.lengthBytesUTF8(text) + 1;
    const p = M._malloc(n);
    M.stringToUTF8(text, p, n);
    try { return fn(p); } finally { M._free(p); }
  }

  function toBytes(data) {
    if (!data) return null;
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (Array.isArray(data)) return Uint8Array.from(data);
    return null;
  }

  // PCE knows an image's format from its file name: raw images keep a raw name, all the
  // others are mounted as DiskCopy 4.2 (".image").
  function floppyFileName(drive, name) {
    return "/disks/fd" + drive + (/\.(img|dsk|raw)$/i.test(name || "") ? ".img" : ".image");
  }

  async function create(opts) {
    const options = opts || {};
    const emit = typeof options.onEvent === "function" ? options.onEvent : function () {};
    const canvas = options.canvas;
    const coreDir = options.coreDir || "../build/out/";   // where pce_mac_core.wasm is
    // The clock the Mac's RTC reads: Unix seconds at power-on, then emulated time; -1 (the
    // default) is the host's real time. Tests and automation fix it for repeatable runs.
    const startTime = typeof options.time === "number" ? options.time : -1;
    let audioPort = options.audioPort || null;
    let rom = toBytes(options.rom);
    let config = Object.assign({}, DEFAULT_CONFIG, options.config || {});

    let M = null;                      // the core module instance
    let renderer = null;
    let running = false;
    let turbo = !!options.turbo;
    let audioEnabled = options.audioEnabled !== false;
    let crtEnabled = options.crtEnabled !== false;
    let timer = 0;
    let lastTick = 0;
    let budgetMs = 0;
    let lastDrawnFrame = -1;
    let bootToken = 0;
    let keyCache = Object.create(null);
    let stats = { windowStart: 0, frames: 0, emulatedMs: 0 };
    let lastStats = null;
    let disposed = false;
    let lastModified = "";
    // { name, bytes, file } for the internal (0) and the external (1) drive.
    const floppies = [null, null];
    // SCSI hard disks: { name, bytes, baseWrites, dirty } for unit 0 (SCSI ID 6) and unit 1
    // (SCSI ID 5). The Mac only looks for them when it starts, so a change on a running
    // machine waits in hdPending (undefined = none, null = take out, { name, bytes } = put in)
    // until reset() or powerCycle().
    const hardDisks = [null, null];
    const hdPending = [undefined, undefined];

    // ---- state reporting ----

    function isModified(drive) { return !!(M && floppies[drive] && M._pce_mac_disk_modified(drive)); }

    function snapshotState() {
      return {
        ready: !!M,
        running: running,
        turbo: turbo,
        audioEnabled: audioEnabled,
        crtEnabled: crtEnabled,
        romLoaded: !!rom,
        config: Object.assign({}, config),
        video: M ? { width: M._pce_mac_video_width(), height: M._pce_mac_video_height() } : { width: 0, height: 0 },
        backend: renderer ? renderer.backend : "none",
        floppies: floppies.map(function (f, drive) {
          if (!f) return null;
          return { name: f.name, size: f.bytes.length, modified: isModified(drive) };
        }),
        hardDisks: [hdInfo(0), hdInfo(1)],
      };
    }

    function emitState() { emit({ type: "state", state: snapshotState() }); }

    // ---- renderer ----

    async function createRenderer() {
      if (renderer) renderer.dispose();
      renderer = null;
      if (!canvas) return;
      try {
        await root.PCE_MACGlRenderer.loadShaderSources();
        renderer = root.PCE_MACGlRenderer.create({ canvas: canvas, crtEnabled: crtEnabled });
      } catch (err) {
        emit({ type: "log", text: "WebGL2 renderer unavailable, using Canvas 2D: " + err.message });
        renderer = root.PCE_MACSoftwareRenderer.create({ canvas: canvas });
      }
    }

    function paint() {
      if (!M || !renderer) return;
      const w = M._pce_mac_video_width();
      const h = M._pce_mac_video_height();
      if (!w || !h) return;
      const p = M._pce_mac_video_buf();
      renderer.paint(M.HEAPU8.subarray(p, p + w * h * 3), w, h);
    }

    let lastPaintAt = 0;

    // Draws the last frame if it is new. Painting is decoupled from emulation: at
    // maximum speed it is throttled, because a CRT-filtered frame costs far more
    // than emulating it (especially with software WebGL).
    function drawIfNew() {
      const frame = M._pce_mac_frame_count();
      if (frame === lastDrawnFrame) return;
      const now = performance.now();
      if (turbo && now - lastPaintAt < TURBO_PAINT_INTERVAL_MS) return;
      lastPaintAt = now;
      lastDrawnFrame = frame;
      paint();
    }

    // ---- floppies ----

    function coreFlush(drive) {
      let r = M._pce_mac_disk_flush(drive), stepped = false;
      // The IWM is writing to this drive: let the Mac finish the sector first.
      for (let i = 0; r === 2 && i < 200; i++) { M._pce_mac_step_cycles(8000); stepped = true; r = M._pce_mac_disk_flush(drive); }
      if (stepped) M._pce_mac_audio_clear();
      return r;
    }

    // Saves the Mac's changes to a floppy into floppies[drive].bytes.
    function pullFloppy(drive) {
      const f = floppies[drive];
      if (!M || !f) return;
      if (coreFlush(drive) !== 0) return;
      try { f.bytes = new Uint8Array(M.FS.readFile(f.file)); } catch (e) { /* keep the old bytes */ }
    }

    // Puts floppies[drive] into the core's drive. 0 = done; see pce_mac_disk_insert.
    function mountIntoCore(drive) {
      const f = floppies[drive];
      if (!M || !f) return 1;
      f.file = floppyFileName(drive, f.name);
      M.FS.writeFile(f.file, f.bytes);
      return withStr(M, f.file, function (p) { return M._pce_mac_disk_insert(drive, p); });
    }

    // The Mac ejects floppies by itself (Finder "Eject", the end of a program's work).
    // The page follows: it keeps the floppy's last bytes, takes it out of the core and
    // tells the main thread ("floppyEjected").
    function followMacEjects() {
      for (let d = 0; d < 2; d++) {
        if (!floppies[d] || M._pce_mac_disk_inserted(d)) continue;
        const modified = isModified(d);
        pullFloppy(d);
        M._pce_mac_disk_eject(d);
        const f = floppies[d];
        floppies[d] = null;
        emit({ type: "floppyEjected", floppy: { drive: d, name: f.name, bytes: f.bytes, modified: modified } });
        emitState();
      }
    }

    // ---- hard disks ----
    // The core writes every block the Mac writes to the image file at once, so the file is
    // always the current disk; nothing needs flushing. The write counter tells whether it
    // changed.

    function hdFile(unit) { return "/disks/hd" + unit + ".img"; }
    function machineStarted() { return !!M && M._pce_mac_clock_count() > 0; }

    function attachHd(unit) {
      const h = hardDisks[unit];
      if (!h) return M._pce_mac_hd_detach(unit);
      M.FS.writeFile(hdFile(unit), h.bytes);
      h.baseWrites = 0;                  // attaching starts the core's write counter again
      return withStr(M, hdFile(unit), function (p) { return M._pce_mac_hd_attach(unit, p); });
    }

    // Copies the Mac's changes from the core's file into hardDisks[unit].bytes.
    function pullHd(unit) {
      const h = hardDisks[unit];
      if (!M || !h) return;
      const writes = M._pce_mac_hd_writes(unit);
      if (writes !== h.baseWrites) { h.dirty = true; h.baseWrites = writes; }
      try { h.bytes = new Uint8Array(M.FS.readFile(hdFile(unit))); } catch (e) { /* keep the old bytes */ }
    }

    function hdModified(unit) {
      const h = hardDisks[unit];
      return !!h && (h.dirty || (!!M && M._pce_mac_hd_writes(unit) !== h.baseWrites));
    }

    function hdInfo(unit) {
      const h = hardDisks[unit], p = hdPending[unit];
      return {
        // writes: the Mac's write commands since the disk was attached (the page saves the
        // disk once it stops changing).
        disk: h ? { name: h.name, size: h.bytes.length, modified: hdModified(unit), writes: M ? M._pce_mac_hd_writes(unit) : 0 } : null,
        pending: p === undefined ? null : p === null ? { action: "unmount" } : { action: "mount", name: p.name },
      };
    }

    // Applies the changes waiting for a restart. The disk that leaves is handed to the page
    // (a "hardDiskReleased" event with its final bytes) so that it can be kept.
    function applyPendingHd() {
      for (let u = 0; u < HD_UNITS; u++) {
        if (hdPending[u] === undefined) continue;
        pullHd(u);
        const old = hardDisks[u], next = hdPending[u];
        hardDisks[u] = next ? { name: next.name, bytes: next.bytes, baseWrites: 0, dirty: false } : null;
        hdPending[u] = undefined;
        if (M && attachHd(u) !== 0) {
          emit({ type: "log", text: "The hard disk " + hardDisks[u].name + " could not be attached" });
          hardDisks[u] = null;
        }
        if (old) emit({ type: "hardDiskReleased", hardDisk: { unit: u, name: old.name, bytes: old.bytes, modified: old.dirty } });
      }
    }

    // A snapshot is the module's memory; a hard disk is a file outside it, too large to
    // save with every snapshot, and the Mac keeps its own copy of the disk's state in RAM.
    function refuseWithHardDisks() {
      if (hardDisks[0] || hardDisks[1] || hdPending[0] || hdPending[1]) {
        const err = new Error("Snapshots are not available while a hard disk is mounted: unmount it and restart the machine first.");
        err.name = "HardDiskMountedError";
        throw err;
      }
    }

    function emitHdActivity() {
      const hd = M._pce_mac_hd_activity();
      for (let u = 0; u < HD_UNITS && hd; u++) {
        if (hd & (3 << (u * 2))) emit({ type: "hardDiskActivity", activity: { unit: u, operation: (hd >> (u * 2)) & 2 ? "write" : "read" } });
      }
    }

    // ---- core lifecycle ----

    function disposeCore() {
      M = null;
      lastDrawnFrame = -1;
    }

    async function bootCore() {
      const token = ++bootToken;
      for (let d = 0; d < 2; d++) pullFloppy(d);
      for (let u = 0; u < HD_UNITS; u++) pullHd(u);
      applyPendingHd();
      disposeCore();
      if (!rom) { emitState(); return false; }
      const module = await root.PCE_MACCoreFactory({
        locateFile: function (file) { return coreDir + file; },
        print: function (t) { emit({ type: "log", text: t }); },
        printErr: function (t) { emit({ type: "log", text: t }); },
      });
      if (token !== bootToken || disposed) return false;
      if (typeof module._pce_mac_version !== "function" || module._pce_mac_version() !== CORE_API_VERSION) {
        throw new Error("The emulator core (pce_mac_core.wasm) does not match this page: it is a different version " +
          "(a cached or not republished file). Reload ignoring the cache (Ctrl+Shift+R) or republish build/out/.");
      }
      module.FS.mkdir("/mac");
      module.FS.mkdir("/disks");
      module.FS.writeFile("/mac/mac-plus.rom", rom);
      module._pce_mac_set_time(startTime);
      const rc = withStr(module, root.PCE_MACConfig.build({ romFile: "/mac/mac-plus.rom", ramKB: config.ramKB, scsi: true }),
        function (p) { return module._pce_mac_init(p); });
      if (rc !== 0) throw new Error("pce_mac_init failed: " + rc);
      M = module;
      keyCache = Object.create(null);
      budgetMs = 0;
      for (let d = 0; d < 2; d++) {
        if (floppies[d] && mountIntoCore(d) !== 0) {
          emit({ type: "log", text: "The floppy " + floppies[d].name + " could not be inserted" });
          floppies[d] = null;
        }
      }
      for (let u = 0; u < HD_UNITS; u++) {
        if (hardDisks[u] && attachHd(u) !== 0) {
          emit({ type: "log", text: "The hard disk " + hardDisks[u].name + " could not be attached" });
          hardDisks[u] = null;
        }
      }
      paint();
      emitState();
      return true;
    }

    // ---- run loop ----

    function sendAudio() {
      const n = M._pce_mac_audio_count();
      if (n === 0) return;
      if (audioPort && audioEnabled && !turbo && audioPort.postMessage) {
        const out = new Int16Array(n);
        out.set(new Int16Array(M.HEAPU8.buffer, M._pce_mac_audio_buf(), n));
        audioPort.postMessage(out, [out.buffer]);
      }
      M._pce_mac_audio_clear();
    }

    function tick() {
      timer = 0;
      if (!running || !M) return;
      const now = performance.now();
      let dt = now - lastTick;
      lastTick = now;
      if (dt > MAX_CATCHUP_MS) dt = MAX_CATCHUP_MS;

      const startClock = M._pce_mac_clock_count();
      let framesRun = 0;
      if (turbo) {
        while (performance.now() - now < TURBO_WORK_MS) {
          if (M._pce_mac_step_frame() !== 0) break;
          framesRun++;
        }
      } else {
        budgetMs += dt;
        while (budgetMs > 0) {
          const before = M._pce_mac_clock_count();
          if (M._pce_mac_step_frame() !== 0) break;
          budgetMs -= (M._pce_mac_clock_count() - before) / (MAC_CPU_CLOCK / 1000);
          framesRun++;
          if (performance.now() - now > MAX_WORK_MS) { budgetMs = 0; break; }
        }
        if (budgetMs > 2 * MAX_CATCHUP_MS) budgetMs = 0;
      }

      followMacEjects();
      emitHdActivity();
      drawIfNew();
      sendAudio();

      stats.frames += framesRun;
      stats.emulatedMs += (M._pce_mac_clock_count() - startClock) / (MAC_CPU_CLOCK / 1000);
      const elapsed = now - stats.windowStart;
      if (elapsed >= STATS_INTERVAL_MS) {
        lastStats = {
          fps: stats.frames * 1000 / elapsed,
          speed: stats.emulatedMs / elapsed,
          clock: M._pce_mac_clock_count(),
        };
        emit({ type: "stats", stats: lastStats });
        // Tell the page about unsaved floppy and hard-disk changes, every tick while there are any (a write
        // right after a save must not be missed) and when they stop.
        const modifiedNow = floppies.map(function (f, d) { return isModified(d); })
          .concat([hdModified(0), hdModified(1)]).join();
        if (modifiedNow !== lastModified || modifiedNow.indexOf("true") >= 0) { lastModified = modifiedNow; emitState(); }
        stats = { windowStart: now, frames: 0, emulatedMs: 0 };
      }
      schedule();
    }

    function schedule() {
      if (!timer && running) timer = setTimeout(tick, 1);
    }

    function setRunning(value) {
      const next = !!value && !!M;
      if (next === running) return;
      running = next;
      if (running) {
        lastTick = performance.now();
        stats = { windowStart: lastTick, frames: 0, emulatedMs: 0 };
        budgetMs = 0;
        schedule();
      }
      emitState();
    }

    function keyCode(name) {
      if (!(name in keyCache)) {
        keyCache[name] = withStr(M, name, function (p) { return M._pce_mac_key_from_name(p); });
      }
      return keyCache[name];
    }

    function requireCore() {
      if (!M) throw new Error("The machine is not ready (is a ROM loaded?)");
      return M;
    }

    function sendKey(code, down) {
      if (!M) return;
      const name = root.PCE_MACKeymap.pceKeyName(code);
      if (!name) return;
      const k = keyCode(name);
      if (k) M._pce_mac_key(down ? 1 : 2, k);
    }

    // ---- public API ----

    const app = {
      isReady: function () { return !!M; },
      isRunning: function () { return running; },
      hasRom: function () { return !!rom; },
      getState: snapshotState,
      getCounters: function () {
        return {
          ready: !!M,
          frames: M ? M._pce_mac_frame_count() : 0,
          clock: M ? M._pce_mac_clock_count() : 0,
          stats: lastStats,
          audioDropped: M ? M._pce_mac_audio_dropped() : 0,
        };
      },

      start: function () { requireCore(); setRunning(true); return true; },
      pause: function () { setRunning(false); return true; },

      // Reset switch: CPU and devices restart, RAM is kept. Hard-disk changes waiting for a
      // restart are applied first.
      reset: function () {
        const core = requireCore();
        applyPendingHd();
        core._pce_mac_reset();
        lastDrawnFrame = -1;
        paint();
        emitState();
        return true;
      },

      // Power cycle: a brand-new machine (RAM cleared). Floppies stay in their drives;
      // hard-disk changes waiting for a restart are applied.
      powerCycle: async function () {
        const wasRunning = running;
        setRunning(false);
        await bootCore();
        if (wasRunning && M) setRunning(true);
        return !!M;
      },

      // New hardware configuration ({ ramKB }); it restarts the machine.
      configure: async function (next) {
        config = Object.assign({}, config, next || {});
        return app.powerCycle();
      },
      getConfig: function () { return Object.assign({}, config); },

      // ROM image. It takes effect at the next power cycle (or immediately if
      // there is no machine yet).
      loadRom: async function (bytes) {
        rom = toBytes(bytes);
        if (!M) await app.powerCycle();
        else emitState();
        return !!rom;
      },

      setTurbo: function (value) { turbo = !!value; budgetMs = 0; lastPaintAt = 0; emitState(); },
      getTurbo: function () { return turbo; },
      setAudioEnabled: function (value) { audioEnabled = !!value; emitState(); },
      getAudioEnabled: function () { return audioEnabled; },
      setCrtEnabled: function (value) {
        crtEnabled = !!value;
        if (renderer) renderer.setCrtEnabled(crtEnabled);
        paint();
        emitState();
      },
      getCrtEnabled: function () { return crtEnabled; },
      setRenderSize: function (w, h) {
        if (!canvas) return;
        canvas.width = Math.max(1, w | 0);
        canvas.height = Math.max(1, h | 0);
        paint();
      },
      setAudioPort: function (port) { audioPort = port; },

      // ---- input ----

      // code: KeyboardEvent.code; codes with no Mac key are ignored.
      onKeyDown: function (code) { sendKey(code, true); },
      onKeyUp: function (code) { sendKey(code, false); },
      // For automation: a key by its KeyboardEvent.code ("KeyA") or its PCE name ("AltLeft",
      // "a"). Returns the PCE name used, or null if no such key exists (nothing is sent).
      key: function (name, down) {
        const core = requireCore();
        const pceName = root.PCE_MACKeymap.pceKeyName(name) || String(name || "");
        const k = pceName ? keyCode(pceName) : 0;
        if (!k) return null;
        core._pce_mac_key(down ? 1 : 2, k);
        return pceName;
      },
      // Relative mouse motion; the Mac has one button (bit 0).
      mouse: function (dx, dy, buttons) { if (M) M._pce_mac_mouse(dx | 0, dy | 0, (buttons | 0) & 1); },

      // ---- floppy media ----

      // Inserts an image into a drive (0 = internal, 1 = external). A floppy already in
      // that drive is taken out first (with the Mac's changes). Returns { ok, rc }; rc 3
      // means that PCE cannot use the image (see implementation/CORE_API.md).
      mountFloppy: function (drive, bytes, name) {
        const data = toBytes(bytes);
        if (!data || (drive !== 0 && drive !== 1)) return { ok: false, reason: "bad-arguments" };
        if (M && floppies[drive]) {
          pullFloppy(drive);
          M._pce_mac_disk_eject(drive);
        }
        floppies[drive] = { name: name || ("disk_" + (drive + 1) + ".image"), bytes: new Uint8Array(data), file: null };
        const rc = M ? mountIntoCore(drive) : 0;
        if (rc !== 0) floppies[drive] = null;
        emitState();
        return { ok: rc === 0, rc: rc };
      },
      // Takes the floppy out (also while the Mac uses it) and returns its last bytes.
      unmountFloppy: function (drive) {
        if (drive !== 0 && drive !== 1) return { ok: false, reason: "bad-arguments" };
        pullFloppy(drive);
        const bytes = floppies[drive] ? floppies[drive].bytes : null;
        if (M && floppies[drive]) M._pce_mac_disk_eject(drive);
        floppies[drive] = null;
        emitState();
        return { ok: true, bytes: bytes };
      },
      // Saves the Mac's changes and returns the current image (a copy), or null.
      flushFloppy: function (drive) {
        if (drive !== 0 && drive !== 1) return null;
        pullFloppy(drive);
        const f = floppies[drive];
        emitState();
        return f ? { name: f.name, bytes: new Uint8Array(f.bytes) } : null;
      },
      hasMountedFloppy: function (drive) { return !!floppies[drive]; },

      // ---- SCSI hard disks (unit 0 = SCSI ID 6, unit 1 = SCSI ID 5) ----

      // A raw image of 512-byte blocks, up to 128 MB. While the machine has not run yet it is
      // attached at once; otherwise it waits for reset() or powerCycle() (pending: true).
      mountHardDisk: function (unit, bytes, name) {
        const data = toBytes(bytes);
        if (!data || (unit !== 0 && unit !== 1)) return { ok: false, reason: "bad-arguments" };
        if (data.length % 512 !== 0 || data.length < 1024 || data.length > HD_MAX_BYTES) return { ok: false, reason: "bad-image" };
        const disk = { name: name || ("harddisk_" + (unit === 0 ? 6 : 5) + ".img"), bytes: new Uint8Array(data) };
        if (machineStarted()) {
          hdPending[unit] = disk;
          emitState();
          return { ok: true, pending: true };
        }
        hardDisks[unit] = { name: disk.name, bytes: disk.bytes, baseWrites: 0, dirty: false };
        hdPending[unit] = undefined;
        const rc = M ? attachHd(unit) : 0;
        if (rc !== 0) hardDisks[unit] = null;
        emitState();
        return rc === 0 ? { ok: true, pending: false } : { ok: false, reason: "rejected", rc: rc };
      },
      // On a running machine the disk stays until reset() or powerCycle(), and then comes back
      // in a "hardDiskReleased" event. Otherwise it is removed at once and returned here.
      unmountHardDisk: function (unit) {
        if (unit !== 0 && unit !== 1) return { ok: false, reason: "bad-arguments" };
        if (machineStarted() && hardDisks[unit]) {
          hdPending[unit] = null;
          emitState();
          return { ok: true, pending: true };
        }
        pullHd(unit);
        const old = hardDisks[unit];
        hardDisks[unit] = null;
        hdPending[unit] = undefined;
        if (M) M._pce_mac_hd_detach(unit);
        emitState();
        return { ok: true, pending: false, bytes: old ? old.bytes : null };
      },
      // The current image (with the Mac's writes) as a copy, or null; it clears "modified".
      flushHardDisk: function (unit) {
        const h = hardDisks[unit];
        if (!h) return null;
        pullHd(unit);
        h.dirty = false;
        emitState();
        return { name: h.name, bytes: new Uint8Array(h.bytes) };
      },
      getHardDiskInfo: function (unit) { return hdInfo(unit); },

      // ---- snapshots ----
      // The whole machine is the core module's memory: it is copied as it is. The floppies
      // are saved with it, because their files live in the module's file system, outside
      // that memory; loading a snapshot builds a new machine with the same configuration
      // and floppies (the same allocations) and then puts the memory back.

      saveSnapshot: function () {
        const core = requireCore();
        refuseWithHardDisks();
        for (let d = 0; d < 2; d++) pullFloppy(d);
        return {
          version: 1,
          config: Object.assign({}, config),
          memory: new Uint8Array(core.HEAPU8),
          floppies: floppies.map(function (f) { return f ? { name: f.name, bytes: new Uint8Array(f.bytes) } : null; }),
        };
      },
      loadSnapshot: async function (snap) {
        if (!snap || snap.version !== 1) throw new Error("Unsupported snapshot");
        refuseWithHardDisks();
        const wasRunning = running;
        setRunning(false);
        config = Object.assign({}, DEFAULT_CONFIG, snap.config);
        for (let d = 0; d < 2; d++) {
          const f = snap.floppies && snap.floppies[d];
          floppies[d] = f ? { name: f.name, bytes: new Uint8Array(f.bytes), file: null } : null;
        }
        await bootCore();
        const core = requireCore();
        // The module's memory does not grow in use (17 MB, also after 40 floppy changes;
        // implementation/NOTES.md, finding 12), so both sizes are the same.
        if (core.HEAPU8.length !== snap.memory.length) throw new Error("The snapshot does not match this machine's memory layout");
        core.HEAPU8.set(snap.memory);
        lastDrawnFrame = -1;
        paint();
        if (wasRunning) setRunning(true);
        emitState();
        return true;
      },

      // ---- debugging and automation ----

      readMemory: function (addr, length) {
        const core = requireCore();
        const out = new Uint8Array(length | 0);
        for (let i = 0; i < out.length; i++) out[i] = core._pce_mac_peek8((addr + i) >>> 0);
        return out;
      },
      writeMemory: function (addr, bytes) {
        const core = requireCore();
        const data = toBytes(bytes);
        if (!data) throw new Error("writeMemory needs a Uint8Array, an ArrayBuffer or an array of bytes");
        for (let i = 0; i < data.length; i++) core._pce_mac_poke8((addr + i) >>> 0, data[i]);
        return data.length;
      },
      getRegisters: function () {
        const core = requireCore();
        const names = ["pc", "sr", "sp", "usp"];
        for (let i = 0; i < 8; i++) names.push("d" + i, "a" + i);
        const out = {};
        names.forEach(function (n) { out[n] = withStr(core, n, function (p) { return core._pce_mac_reg(p); }); });
        return out;
      },
      // Advances n frames while paused (deterministic stepping for automation).
      stepFrames: function (n) {
        const core = requireCore();
        if (running) throw new Error("Pause the machine before stepping frames");
        for (let i = 0; i < (n | 0); i++) {
          if (core._pce_mac_step_frame() !== 0) return false;
          core._pce_mac_audio_clear();
        }
        followMacEjects();
        emitHdActivity();
        drawIfNew();
        return true;
      },
      // Advances at least n clock cycles while paused (7 833 600 per second), in short calls
      // to the core. With keepAudio the sound made meanwhile is returned (Int16Array, 22 255
      // Hz); otherwise it is dropped. Returns { audio } or throws if the machine stopped.
      stepCycles: function (n, keepAudio) {
        const core = requireCore();
        if (running) throw new Error("Pause the machine before stepping");
        const chunks = [];
        let left = Math.max(0, Math.floor(n));
        while (left > 0) {
          const step = Math.min(left, 1600000);
          const before = core._pce_mac_clock_count();
          if (core._pce_mac_step_cycles(step) !== 0) throw new Error("The machine stopped");
          if (keepAudio) {
            const count = core._pce_mac_audio_count();
            chunks.push(Int16Array.from(new Int16Array(core.HEAPU8.buffer, core._pce_mac_audio_buf(), count)));
          }
          core._pce_mac_audio_clear();
          left -= core._pce_mac_clock_count() - before;
        }
        followMacEjects();
        drawIfNew();
        if (!keepAudio) return { audio: null };
        const audio = new Int16Array(chunks.reduce(function (s, c) { return s + c.length; }, 0));
        let at = 0;
        chunks.forEach(function (c) { audio.set(c, at); at += c.length; });
        return { audio: audio };
      },
      getStateHash: function () { return M ? M.UTF8ToString(M._pce_mac_state_hash()) : null; },
      captureScreenshot: function () {
        const core = requireCore();
        const w = core._pce_mac_video_width();
        const h = core._pce_mac_video_height();
        const p = core._pce_mac_video_buf();
        return { width: w, height: h, rgb: core.HEAPU8.slice(p, p + w * h * 3) };
      },

      dispose: function () {
        disposed = true;
        running = false;
        if (timer) clearTimeout(timer);
        disposeCore();
        if (renderer) renderer.dispose();
        renderer = null;
      },
    };

    await createRenderer();
    await bootCore();
    return app;
  }

  root.PCE_MACApp = { create: create, floppyFileName: floppyFileName };
})(typeof self !== "undefined" ? self : globalThis);
