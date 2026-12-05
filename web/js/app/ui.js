// pce_MAC user interface: toolbar, screen sizing, fullscreen, keyboard and mouse
// input, the ROM library (the user's own ROM, asked for on the first visit), the RAM
// choice and one floppy from a file picker. It drives the machine through
// PCE_MACAppProxy (js/core/app_proxy.js).
(function () {
  "use strict";

  const SCREEN_W = 512;
  const SCREEN_H = 342;
  const SCREEN_ASPECT = SCREEN_W / SCREEN_H;   // the Mac Plus has square pixels
  const TAP_MAX_MS = 250;                 // touch: a tap is a short touch...
  const TAP_MAX_MOVE_PX = 8;              // ...that barely moves
  const CLICK_HOLD_MS = 40;               // how long a synthetic click stays pressed

  const KEYS = Object.freeze({
    crt: "pce_mac_crt_enabled", ram: "pce_mac_ram_kb", romChoice: "pce_mac_rom_choice",
    layoutScheme: "pce_mac_layout_scheme", layoutRatio: "pce_mac_layout_column_ratio",
  });
  const RAM_SIZES_KB = [1024, 2048, 2560, 4096];
  const DEFAULT_RAM_KB = 4096;
  const NO_ROM_MESSAGE = "Load a Mac Plus or Mac 512Ke ROM image (128 KB) to start the emulator.";

  function readPref(key) {
    try { return window.localStorage ? window.localStorage.getItem(key) : null; } catch (e) { return null; }
  }

  function writePref(key, value) {
    try { if (window.localStorage) window.localStorage.setItem(key, String(value)); } catch (e) { /* keep working without storage */ }
  }

  function readRamPref() {
    const kb = Number(readPref(KEYS.ram));
    return RAM_SIZES_KB.indexOf(kb) >= 0 ? kb : DEFAULT_RAM_KB;
  }

  function readFileBytes(file) {
    return file.arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }

  function downloadBytes(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function boot() {
    const $ = function (id) { return document.getElementById(id); };
    const canvas = $("screen");
    canvas.tabIndex = 0;
    const screenViewport = canvas.parentElement;
    const layoutRoot = screenViewport.closest(".layout");
    const btnStart = $("btnStart");
    const btnReset = $("btnReset");
    const btnAudio = $("btnAudio");
    const btnCrt = $("btnCrt");
    const btnFullscreen = $("btnFullscreen");
    const btnAppFullscreen = $("btnAppFullscreen");
    const btnTurbo = $("btnTurbo");
    const btnMouse = $("btnMouse");
    const btnKeyboard = $("btnKeyboard");
    const keyboardPanel = $("keyboardPanel");
    const btnSaveFloppy = $("btnSaveFloppy");
    const btnControlsCollapse = $("btnControlsCollapse");
    const secondaryControls = $("secondaryControls");
    const ramSelect = $("ramSelect");
    const romInput = $("romInput");
    const romName = $("romName");
    const romStatus = $("romStatus");
    const romSelect = $("romSelect");
    const btnRemoveRom = $("btnRemoveRom");
    const diskInput = $("disk1");
    const statusLine = $("statusLine");
    const romNotice = $("romNotice");
    const romNoticeMessage = $("romNoticeMessage");
    const romNoticeClose = $("romNoticeClose");
    const romNoticeLoad = $("romNoticeLoad");

    // The CRT filter is off by default (the sharp picture); the user's choice is stored.
    // "?crt=0" or "?crt=1" in the URL overrides it for this session (it is not stored).
    const urlCrt = new URLSearchParams(window.location.search).get("crt");
    let crtEnabled = urlCrt === "0" ? false : urlCrt === "1" ? true : readPref(KEYS.crt) === "true";
    let renderW = 0;
    let renderH = 0;
    let pendingRunPause = null;           // "start" | "pause" while a request is in flight
    let didCleanup = false;
    let romLabel = "No ROM";
    let romFailure = null;
    let statusMessage = "";
    // The last floppy the Mac ejected, kept so that "Save" can still download it.
    let ejectedFloppy = null;

    ramSelect.value = String(readRamPref());

    function updateCrtButton() {
      btnCrt.classList.toggle("active", crtEnabled);
      btnCrt.setAttribute("aria-pressed", String(crtEnabled));
      btnCrt.title = crtEnabled ? "CRT on: click for a clean image." : "CRT off: click to enable the CRT filter.";
      canvas.classList.toggle("crtDisabled", !crtEnabled);
    }
    canvas.classList.add("crtEnabled");
    updateCrtButton();

    // ---- the ROM library ----

    // The ROMs the user loaded stay in IndexedDB; the choice is remembered. There is no
    // built-in ROM: without one the page shows the ROM notice.
    const romLibrary = PCE_MACRomLibrary.create();
    let romChoice = "";

    async function refreshRomSelect() {
      let records = [];
      try { records = await romLibrary.list(); } catch (err) { console.error("ROM library unavailable:", err); }
      while (romSelect.options.length > 1) romSelect.remove(1);
      records.forEach(function (record) {
        const option = document.createElement("option");
        option.value = record.name;
        option.textContent = record.name;
        romSelect.appendChild(option);
      });
      if (!records.some(function (r) { return r.name === romChoice; })) romChoice = "";
      romSelect.value = romChoice;
      btnRemoveRom.disabled = !romChoice;
    }

    let rom = null;
    const saved = readPref(KEYS.romChoice) || "";
    if (saved) {
      const record = await romLibrary.get(saved).catch(function () { return null; });
      if (record) { rom = record.bytes; romChoice = saved; romLabel = saved; }
    }
    if (!rom) {
      // No remembered choice (or it was removed): the oldest ROM of the library, if any.
      const records = await romLibrary.list().catch(function () { return []; });
      if (records.length) {
        const record = await romLibrary.get(records[0].name).catch(function () { return null; });
        if (record) { rom = record.bytes; romChoice = record.name; romLabel = record.name; }
      }
    }
    refreshRomSelect();

    const app = window.PCE_MACAppProxy.create({
      canvas: canvas,
      rom: rom,
      config: { ramKB: Number(ramSelect.value) },
      crtEnabled: crtEnabled,
      audioEnabled: btnAudio.classList.contains("active"),
      turbo: false,
    });
    window.PCE_MAC_APP = app;

    // ---- the floppy library ----

    // The library lives on the main thread and drives the machine through the proxy. The
    // image index of a floppy in a drive is the drive number (0 internal, 1 external).
    const mountedIds = [null, null];     // library entry in each drive
    // A floppy the Mac ejected: its last bytes wait here until the library has taken them.
    const ejectedBytes = [null, null];
    // The Mac ejects its floppies itself. Taking one out from the page while the Mac has it
    // is like pulling it out of a real Mac: the system breaks. So while there is a machine,
    // the page never takes out a floppy the Mac has, and never inserts over one; every
    // library operation that would do it (insert, take out, new revision, delete of a
    // floppy in a drive) is refused with this message. Only a floppy the Mac ejected leaves.
    function driveName(slot) { return slot === 1 ? "external" : "internal"; }
    function macHasFloppy(slot) { return app.isReady() && app.hasMountedFloppy(slot) && !ejectedBytes[slot]; }
    function ejectInMacError(slot) {
      return new Error("The Mac is using the floppy in the " + driveName(slot) + " drive. Eject it in the Mac first: " +
        "drag its icon to the Trash, or choose Eject in the Finder's File menu.");
    }
    const library = PCE_MACDiskLibrary.createApi().create({
      mountDisk: async function (bytes, name, slot, details) {
        if (macHasFloppy(slot)) throw ejectInMacError(slot);
        const result = await app.mountFloppy(slot, bytes, name);
        if (!result || !result.ok) throw new Error("The Mac cannot use " + name + " (not a 400K or 800K floppy image it can read)");
        mountedIds[slot] = details && details.diskLibraryId || null;
        ejectedBytes[slot] = null;
        return { imageIndex: slot, deviceSlot: slot };
      },
      unmountDisk: function (slot) {
        if (macHasFloppy(slot)) return Promise.reject(ejectInMacError(slot));
        mountedIds[slot] = null;
        return app.unmountFloppy(slot);
      },
      getMountedDiskForDeviceSlot: function (slot) {
        return mountedIds[slot] ? { libraryId: mountedIds[slot], imageIndex: slot } : null;
      },
      getDiskImageBytes: async function (imageIndex) {
        if (ejectedBytes[imageIndex]) return ejectedBytes[imageIndex];
        const floppy = await app.flushFloppy(imageIndex);
        return floppy ? floppy.bytes : null;
      },
    });
    window.PCE_MAC_LIBRARY = library;
    // Floppies that were in the drives last time go back in; the Mac's writes flow back into
    // the library a moment after they happen (the worker reports "modified").
    const libraryReady = library.init().then(function () { return library.restoreMounts(); })
      .catch(function (err) { console.error("Disk library unavailable:", err); });
    const syncTimers = [0, 0];
    app.onStateChange(function (state) {
      [0, 1].forEach(function (slot) {
        const floppy = state.floppies && state.floppies[slot];
        if (!floppy || !floppy.modified || syncTimers[slot] || !library.isReady()) return;
        syncTimers[slot] = setTimeout(function () {
          syncTimers[slot] = 0;
          library.onDiskMediaChanged(slot).catch(function (err) { console.error("Could not save the floppy:", err); });
        }, 1500);
      });
    });
    // The Mac ejected a floppy: the library keeps its last bytes (a new revision when they
    // changed) and marks it as out of the drive.
    app.onFloppyEjected(function (floppy) {
      const slot = floppy.drive;
      const id = mountedIds[slot];
      if (!id) return;
      ejectedBytes[slot] = floppy.bytes;
      library.unmountFile(id).catch(function (err) {
        console.error("Could not keep the ejected floppy:", err);
      }).finally(function () { ejectedBytes[slot] = null; });
    });
    window.addEventListener("pagehide", function () {
      // Best effort: pull the Mac's last writes into the pending changes.
      [0, 1].forEach(function (slot) { if (app.hasMountedFloppy(slot)) library.onDiskMediaChanged(slot); });
    });

    // ---- layout schemes and the library panel ----

    const LAYOUT_SCHEMES = { emulation: { panels: [] }, work: { panels: ["diskLibraryPanel"] } };
    const layoutSplitter = $("layoutSplitter");
    const btnDiskLibrary = $("btnDiskLibrary");
    const diskLibraryPanel = $("diskLibraryPanel");
    // Only the buttons: <main class="layout"> carries data-layout-scheme too, and a click
    // handler on it would apply the layout again on every click inside it.
    const layoutSchemeButtons = Array.from(document.querySelectorAll("button[data-layout-scheme]"));
    let layoutScheme = Object.prototype.hasOwnProperty.call(LAYOUT_SCHEMES, readPref(KEYS.layoutScheme))
      ? readPref(KEYS.layoutScheme) : "work";
    let layoutColumnRatio = (function () {
      const value = Number(readPref(KEYS.layoutRatio));
      return value >= 0.2 && value <= 0.6 ? value : 0.34;
    })();

    function setLibraryPanelVisible(visible) {
      diskLibraryPanel.hidden = !visible;
      btnDiskLibrary.classList.toggle("active", visible);
      btnDiskLibrary.setAttribute("aria-pressed", String(visible));
      btnDiskLibrary.title = visible ? "Hide the floppy library." : "Show the floppy library.";
      requestAnimationFrame(resizeCrtCanvas);
    }

    function applyLayoutScheme(value, persist) {
      layoutScheme = Object.prototype.hasOwnProperty.call(LAYOUT_SCHEMES, value) ? value : "work";
      if (persist) writePref(KEYS.layoutScheme, layoutScheme);
      layoutRoot.dataset.layoutScheme = layoutScheme;
      layoutRoot.style.setProperty("--tools-column-width", (layoutColumnRatio * 100).toFixed(3) + "%");
      layoutSchemeButtons.forEach(function (button) {
        const active = button.getAttribute("data-layout-scheme") === layoutScheme;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      setLibraryPanelVisible(LAYOUT_SCHEMES[layoutScheme].panels.indexOf("diskLibraryPanel") >= 0);
    }

    function columnBounds() {
      const style = window.getComputedStyle(layoutRoot);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const width = Math.max(1, layoutRoot.clientWidth - padding);
      const min = Math.min(0.6, 240 / width);
      return { min: min, max: Math.max(min, Math.min(0.6, (width - 330) / width)) };
    }

    function setLayoutColumnRatio(value, persist) {
      const bounds = columnBounds();
      layoutColumnRatio = Math.min(bounds.max, Math.max(bounds.min, Number(value)));
      if (!Number.isFinite(layoutColumnRatio)) layoutColumnRatio = 0.34;
      layoutRoot.style.setProperty("--tools-column-width", (layoutColumnRatio * 100).toFixed(3) + "%");
      layoutSplitter.setAttribute("aria-valuenow", String(Math.round(layoutColumnRatio * 100)));
      if (persist) writePref(KEYS.layoutRatio, layoutColumnRatio);
      resizeCrtCanvas();
    }

    layoutSchemeButtons.forEach(function (button) {
      button.addEventListener("click", function () { applyLayoutScheme(button.getAttribute("data-layout-scheme"), true); });
    });

    // Pointer move/up listeners go on window: listeners on the splitter itself did not get
    // the events during a drag in headless Chrome.
    layoutSplitter.addEventListener("pointerdown", function (e) {
      try { layoutSplitter.setPointerCapture(e.pointerId); } catch (err) { /* capture is optional */ }
      document.body.classList.add("layout-column-resizing");
      const move = function (ev) {
        const rect = layoutRoot.getBoundingClientRect();
        const style = window.getComputedStyle(layoutRoot);
        const left = rect.left + (parseFloat(style.paddingLeft) || 0);
        const width = layoutRoot.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
        setLayoutColumnRatio((ev.clientX - left) / Math.max(1, width), false);
      };
      const end = function () {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        document.body.classList.remove("layout-column-resizing");
        writePref(KEYS.layoutRatio, layoutColumnRatio);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      e.preventDefault();
    });
    layoutSplitter.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      setLayoutColumnRatio(layoutColumnRatio + (e.key === "ArrowRight" ? 0.02 : -0.02), true);
      e.preventDefault();
    });

    PCE_MACDiskLibraryUI.init({
      app: { getDiskLibrary: function () { return library; } },
      panel: diskLibraryPanel,
      button: btnDiskLibrary,
    });
    // Remote sync (WebDAV): the library's button in its title bar, and a badge on the
    // toolbar's library button.
    const remoteSync = PCE_MACRemoteSyncUI.init({
      app: { getDiskLibrary: function () { return library; } },
      panel: diskLibraryPanel,
      buttons: [btnDiskLibrary],
    });
    // The panel's own click handler toggles the panel; this one (registered after it)
    // follows the result.
    btnDiskLibrary.addEventListener("click", function () { setLibraryPanelVisible(!diskLibraryPanel.hidden); });

    // Snapshots: a quick slot in the browser and snapshot files. A snapshot holds the
    // floppies that were in the drives; after a restore no library entry is in a drive.
    const snapshotPanel = $("snapshotPanel");
    const btnSnapshots = $("btnSnapshots");
    function setSnapshotPanelVisible(visible) {
      snapshotPanel.hidden = !visible;
      btnSnapshots.classList.toggle("active", visible);
      btnSnapshots.setAttribute("aria-pressed", String(visible));
      btnSnapshots.title = visible ? "Hide the snapshot controls." : "Show the snapshot controls.";
      requestAnimationFrame(resizeCrtCanvas);
    }
    btnSnapshots.addEventListener("click", function () { setSnapshotPanelVisible(snapshotPanel.hidden); });
    PCE_MACSnapshotUI.init({
      app: app,
      panel: snapshotPanel,
      getRomLabel: function () { return romLabel; },
      onRestored: function (config) {
        if (config && config.ramKB) ramSelect.value = String(config.ramKB);
        mountedIds[0] = mountedIds[1] = null;
        library.reconcileMounts().catch(function () { /* the panel refreshes on the next change */ });
        updateStatus();
      },
    });

    // SCSI hard disks: their own library (IndexedDB), the panel and the units SCSI ID 6 and
    // ID 5. The remembered disks are attached before the machine starts (see boot below).
    const hardDiskPanel = $("hardDiskPanel");
    const btnHardDisks = $("btnHardDisks");
    function setHardDiskPanelVisible(visible) {
      hardDiskPanel.hidden = !visible;
      btnHardDisks.classList.toggle("active", visible);
      btnHardDisks.setAttribute("aria-pressed", String(visible));
      btnHardDisks.title = visible ? "Hide the SCSI hard disks." : "Show the SCSI hard disks.";
      requestAnimationFrame(resizeCrtCanvas);
    }
    btnHardDisks.addEventListener("click", function () { setHardDiskPanelVisible(hardDiskPanel.hidden); });
    const hdLibrary = PCE_MACHardDiskLibrary.create();
    window.PCE_MAC_HD_LIBRARY = hdLibrary;
    const hdUi = PCE_MACHardDiskUI.init({ app: app, library: hdLibrary, panel: hardDiskPanel, remote: remoteSync || null });
    window.PCE_MAC_HD_UI = hdUi;
    // The on-screen keyboard feeds the same entry points as the physical keyboard.
    const keyboard = window.PCE_MACKeyboard.create({
      container: $("macKeyboard"),
      onKeyDown: function (code) { app.onKeyDown(code); },
      onKeyUp: function (code) { app.onKeyUp(code); },
    });
    window.PCE_MAC_KEYBOARD = keyboard;
    function setKeyboardVisible(visible) {
      keyboardPanel.hidden = !visible;
      btnKeyboard.classList.toggle("active", visible);
      btnKeyboard.setAttribute("aria-pressed", String(visible));
      btnKeyboard.title = visible ? "Hide the on-screen keyboard." : "Show the on-screen keyboard.";
      btnKeyboard.setAttribute("aria-label", btnKeyboard.title);
      if (!visible) keyboard.releaseAll();
      requestAnimationFrame(resizeCrtCanvas);
    }
    btnKeyboard.addEventListener("click", function () { setKeyboardVisible(keyboardPanel.hidden); });
    applyLayoutScheme(layoutScheme, false);

    // ---- screen sizing ----

    function getFullscreenElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
    function isViewportFullscreen() { return getFullscreenElement() === screenViewport; }
    function isAppFullscreen() { return getFullscreenElement() === document.documentElement; }

    function resizeDisplayCanvas() {
      const rect = screenViewport.getBoundingClientRect();
      const maxW = Math.max(1, Math.floor(rect.width || SCREEN_W));
      let cssW = maxW;
      let cssH = Math.round(cssW / SCREEN_ASPECT);
      const vv = window.visualViewport;
      const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      let availableH;
      if (isViewportFullscreen()) {
        availableH = Math.floor(visibleBottom - rect.top - 8);
      } else {
        const layoutRect = layoutRoot.getBoundingClientRect();
        availableH = Math.floor(layoutRoot.clientHeight - Math.max(0, rect.top - layoutRect.top) - 28);
        // The on-screen keyboard below the screen (both layouts) takes its share of the height.
        if (!keyboardPanel.hidden) {
          const kb = keyboardPanel.getBoundingClientRect();
          if (kb.top >= rect.top) availableH -= Math.ceil(kb.height) + 10;
        }
      }
      const maxH = Math.max(1, availableH || SCREEN_H);
      if (cssH > maxH) {
        cssH = maxH;
        cssW = Math.round(cssH * SCREEN_ASPECT);
      }
      const nextW = Math.max(1, cssW) + "px";
      const nextH = Math.max(1, cssH) + "px";
      if (canvas.style.width !== nextW) canvas.style.width = nextW;
      if (canvas.style.height !== nextH) canvas.style.height = nextH;
    }

    // The render size follows the on-screen size so the CRT filter works at the
    // display's real resolution.
    function resizeCrtCanvas() {
      resizeDisplayCanvas();
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(SCREEN_W, Math.round((rect.width || SCREEN_W) * dpr));
      const targetH = Math.max(SCREEN_H, Math.round((rect.height || SCREEN_H) * dpr));
      if (renderW !== targetW || renderH !== targetH) {
        renderW = targetW;
        renderH = targetH;
        app.setRenderSize(targetW, targetH);
      }
    }

    window.addEventListener("resize", resizeCrtCanvas);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", resizeCrtCanvas);
    requestAnimationFrame(resizeCrtCanvas);

    // ---- fullscreen ----

    function requestFullscreen(el) {
      const fn = el.requestFullscreen || el.webkitRequestFullscreen;
      return fn ? fn.call(el) : Promise.reject(new Error("Fullscreen is not supported"));
    }

    function exitFullscreen() {
      const fn = document.exitFullscreen || document.webkitExitFullscreen;
      return fn ? fn.call(document) : Promise.resolve();
    }

    function setFullscreenButton(btn, active, activeIcon, idleIcon, activeTitle, idleTitle) {
      btn.innerHTML = '<i class="fa-solid fa-' + (active ? activeIcon : idleIcon) + '"></i>';
      btn.title = active ? activeTitle : idleTitle;
      btn.setAttribute("aria-label", btn.title);
    }

    function updateFullscreenButtons() {
      setFullscreenButton(btnFullscreen, isViewportFullscreen(), "compress", "expand",
        "Exit fullscreen mode and return to the normal emulator layout.",
        "Enter fullscreen mode for the emulator display area.");
      setFullscreenButton(btnAppFullscreen, isAppFullscreen(), "compress", "window-maximize",
        "Exit fullscreen mode for the complete emulator workspace.",
        "Enter fullscreen mode for the complete emulator workspace.");
    }

    function toggleFullscreenOn(el, isActive) {
      let op;
      if (isActive()) op = exitFullscreen();
      else if (getFullscreenElement()) op = exitFullscreen().then(function () { return requestFullscreen(el); });
      else op = requestFullscreen(el);
      Promise.resolve(op).then(function () {
        updateFullscreenButtons();
        resizeCrtCanvas();
        focusCanvas();
      }).catch(function () { /* fullscreen refused: nothing to do */ });
    }

    function onFullscreenChange() {
      updateFullscreenButtons();
      resizeCrtCanvas();
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);

    function focusCanvas() { try { canvas.focus({ preventScroll: true }); } catch (e) { canvas.focus(); } }

    // ---- toolbar state ----

    function setRunPauseButton(running, pending) {
      btnStart.innerHTML = pending
        ? '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>'
        : running ? '<i class="fa-solid fa-pause"></i>' : '<i class="fa-solid fa-play"></i>';
      btnStart.classList.toggle("pending", !!pending);
      const label = pending === "pause" ? "Pausing emulation..."
        : pending === "start" ? "Starting emulation..."
          : running ? "Pause emulation. Use this button again to continue from the current state."
            : "Start emulation.";
      btnStart.title = label;
      btnStart.setAttribute("aria-label", label);
      btnStart.setAttribute("aria-busy", pending ? "true" : "false");
    }

    function updateRomUi() {
      const loaded = app.hasRom();
      romStatus.classList.toggle("loaded", loaded);
      romName.textContent = loaded ? romLabel : "No ROM";
      $("toolbarRom").title = loaded
        ? "System ROM loaded: " + romLabel + ". Click to load another Mac Plus or Mac 512Ke ROM image."
        : "No system ROM. Click to load a Mac Plus or Mac 512Ke ROM image (128 KB).";
      if (loaded && !romFailure) {
        romNotice.hidden = true;
      } else if (!romNotice.dataset.dismissed) {
        romNoticeMessage.textContent = romFailure || NO_ROM_MESSAGE;
        romNotice.hidden = false;
      }
    }

    function updateFloppyUi() {
      const info = app.getFloppyInfo(0);
      btnSaveFloppy.disabled = !info && !ejectedFloppy;
      btnSaveFloppy.title = info
        ? "Save the floppy in the internal drive (" + info.name + ") with the changes the Mac made."
        : ejectedFloppy
          ? "Save the floppy the Mac ejected (" + ejectedFloppy.name + ")."
          : "Save the floppy (no floppy is inserted).";
      const ext = app.getFloppyInfo(1);
      $("toolbarDiskOpen").title = info && ext
        ? "Both drives have a floppy (" + info.name + ", " + ext.name + "). To insert another one, eject one in the Mac first."
        : "Insert a floppy disk image (DiskCopy 4.2 .image, or raw .img/.dsk) in a free drive (the internal one first).";
    }

    function updateStatus() {
      const state = app.getState();
      const busy = !!pendingRunPause;
      setRunPauseButton(state.running, pendingRunPause);
      btnStart.disabled = !app.isReady() || pendingRunPause === "pause";
      btnReset.disabled = !app.hasRom() || busy;
      btnTurbo.classList.toggle("active", !!state.turbo);
      btnTurbo.setAttribute("aria-pressed", String(!!state.turbo));
      btnAudio.classList.toggle("active", !!state.audioEnabled);
      btnAudio.setAttribute("aria-pressed", String(!!state.audioEnabled));
      if (state.config && state.config.ramKB && ramSelect.value !== String(state.config.ramKB)) ramSelect.value = String(state.config.ramKB);
      updateRomUi();
      updateFloppyUi();
      if (state.video.width) resizeCrtCanvas();
    }

    function renderStatusLine(stats) {
      const state = app.getState();
      const parts = [];
      if (!state.ready) parts.push("No machine");
      else if (!state.running) parts.push("Paused");
      if (stats && state.ready) parts.push(stats.fps.toFixed(0) + " fps", stats.speed.toFixed(2) + "x");
      if (state.video.width) parts.push(state.video.width + "x" + state.video.height);
      if (statusMessage) parts.push(statusMessage);
      statusLine.textContent = parts.join(" · ");
    }

    function showMessage(text) {
      statusMessage = text;
      renderStatusLine(app.getStats());
    }

    app.onStateChange(function () { updateStatus(); renderStatusLine(app.getStats()); });
    app.onStats(renderStatusLine);
    app.onError(function (message) { romFailure = message; updateRomUi(); console.error("[pce_MAC]", message); });
    app.onLog(function (text) { if (window.PCE_MAC_LOG) window.PCE_MAC_LOG.push(text); });
    app.onFloppyEjected(function (floppy) {
      ejectedFloppy = floppy;
      showMessage("The Mac ejected " + floppy.name + (floppy.modified ? " (changed: save it to keep the changes)" : ""));
      updateFloppyUi();
    });

    // ---- run / pause / reset ----

    function runPauseRequest(action, request) {
      pendingRunPause = action;
      updateStatus();
      return Promise.resolve().then(request).catch(function (err) {
        console.error("Failed to " + action + " emulation:", err);
      }).finally(function () {
        pendingRunPause = null;
        updateStatus();
      });
    }

    btnStart.addEventListener("click", function () {
      if (pendingRunPause) return;
      if (app.isRunning()) runPauseRequest("pause", function () { return app.pause(); });
      else runPauseRequest("start", function () { return app.start(); });
      focusCanvas();
    });

    btnReset.addEventListener("click", function () {
      runPauseRequest("start", function () { return app.powerCycle(); });
      focusCanvas();
    });

    // ---- toggles ----

    function bindToggleButton(btn, onToggle) {
      btn.addEventListener("click", function () {
        const active = btn.classList.toggle("active");
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        onToggle(active);
      });
    }

    bindToggleButton(btnTurbo, function (active) { app.setTurbo(active); });
    bindToggleButton(btnAudio, function (active) { app.setAudioEnabled(active); });
    bindToggleButton(btnCrt, function (active) {
      crtEnabled = active;
      updateCrtButton();
      app.setCrtEnabled(active);
      writePref(KEYS.crt, active);
    });

    btnFullscreen.addEventListener("click", function () { toggleFullscreenOn(screenViewport, isViewportFullscreen); });
    btnAppFullscreen.addEventListener("click", function () { toggleFullscreenOn(document.documentElement, isAppFullscreen); });

    function setSecondaryControlsExpanded(expanded) {
      secondaryControls.hidden = !expanded;
      btnControlsCollapse.innerHTML = '<i class="fa-solid fa-chevron-' + (expanded ? "up" : "down") + '"></i>';
      const label = expanded ? "Collapse the secondary toolbar controls." : "Expand the secondary toolbar controls.";
      btnControlsCollapse.title = label;
      btnControlsCollapse.setAttribute("aria-label", label);
      btnControlsCollapse.setAttribute("aria-expanded", expanded ? "true" : "false");
      resizeCrtCanvas();
    }
    btnControlsCollapse.addEventListener("click", function () { setSecondaryControlsExpanded(secondaryControls.hidden); });

    // The RAM size restarts the machine (a brand-new Mac with the new memory).
    ramSelect.addEventListener("change", function () {
      const ramKB = Number(ramSelect.value);
      writePref(KEYS.ram, ramKB);
      runPauseRequest("start", function () { return app.configure({ ramKB: ramKB }); });
    });

    // ---- ROM ----

    function rememberRomChoice(name) {
      romChoice = name;
      writePref(KEYS.romChoice, name);
    }

    // Switches the machine to another ROM image and starts it.
    async function switchRom(bytes, label) {
      romLabel = label;
      romFailure = null;
      delete romNotice.dataset.dismissed;
      await app.loadRom(bytes);
      await app.powerCycle();
      await runPauseRequest("start", function () { return app.start(); });
    }

    async function loadRomFile(file) {
      if (!file) return;
      try {
        const bytes = await readFileBytes(file);
        const info = PCE_MACRomLibrary.describe(bytes);
        if (!info.ok) throw new Error(file.name + ": " + info.reason);
        const name = file.name.replace(/\.[^.]*$/, "") || file.name;
        await romLibrary.put(name, bytes).catch(function (err) { console.error("Could not keep the ROM:", err); });
        rememberRomChoice(name);
        await switchRom(bytes, name);
        showMessage(info.label);
        await refreshRomSelect();
      } catch (err) {
        romFailure = err.message;
        delete romNotice.dataset.dismissed;
        console.error(err);
      }
      updateStatus();
    }

    async function chooseRom(name) {
      if (!name) return;
      try {
        const record = await romLibrary.get(name);
        if (!record) throw new Error("The ROM " + name + " is not in the library.");
        rememberRomChoice(name);
        await switchRom(record.bytes, name);
      } catch (err) {
        romFailure = err.message;
        console.error(err);
      }
      await refreshRomSelect();
      updateStatus();
    }

    romSelect.addEventListener("change", function () { chooseRom(romSelect.value); });
    btnRemoveRom.addEventListener("click", async function () {
      if (!romChoice) return;
      await romLibrary.remove(romChoice);
      rememberRomChoice("");
      await refreshRomSelect();
      updateStatus();
    });

    romInput.addEventListener("change", function () {
      loadRomFile(romInput.files[0]).then(function () { romInput.value = ""; });
    });
    romNoticeLoad.addEventListener("click", function () { romInput.click(); });
    romNoticeClose.addEventListener("click", function () {
      romNotice.dataset.dismissed = "true";
      romNotice.hidden = true;
    });

    // ---- floppy ----

    diskInput.addEventListener("change", async function () {
      const file = diskInput.files[0];
      if (!file) return;
      try {
        // The floppy goes through the library (a new entry, or a new revision of the entry
        // with the same name in the library's top folder) and into the internal drive.
        let converted;
        try {
          converted = PCE_MACImage.toLibraryFile(file.name, await readFileBytes(file));
        } catch (err) {
          throw new Error("The Mac cannot use " + file.name + " (" + err.message.replace(file.name + ": ", "") + ")");
        }
        await libraryReady;
        // The first drive the Mac is not using (the page never takes a floppy out of it).
        const slot = !macHasFloppy(0) ? 0 : !macHasFloppy(1) ? 1 : -1;
        if (slot < 0) throw new Error("Both drives have a floppy. Eject one in the Mac first: drag its icon to the Trash, or choose Eject in the Finder's File menu.");
        let info;
        try {
          info = await library.addFile(converted.name, converted.bytes, "root");
        } catch (err) {
          if (!err || err.code !== "disk_library_duplicate") throw err;
          const same = library.listFiles("root").filter(function (f) { return f.name.toUpperCase() === converted.name.toUpperCase(); })[0];
          info = await library.replaceFile(same.id, converted.name, converted.bytes);
        }
        await library.mountFile(info.id, slot);
        ejectedFloppy = null;
        showMessage("Inserted " + converted.name);
      } catch (err) {
        showMessage(err.message);
        console.error("Could not insert the floppy:", err);
      }
      diskInput.value = "";
      updateStatus();
      focusCanvas();
    });

    btnSaveFloppy.addEventListener("click", async function () {
      const floppy = (await app.flushFloppy(0)) || ejectedFloppy;
      if (!floppy) return;
      downloadBytes(floppy.bytes, floppy.name);
      updateStatus();
    });

    // ---- keyboard ----

    function pointerLocked() { return document.pointerLockElement === canvas; }
    function inputActive() { return pointerLocked() || document.activeElement === canvas; }

    document.addEventListener("keydown", function (e) {
      if (!inputActive() || e.repeat || !window.PCE_MACKeymap.pceKeyName(e.code)) return;
      e.preventDefault();
      keyboard.setPhysicalKey(e.code, true);
      app.onKeyDown(e.code);
    });
    document.addEventListener("keyup", function (e) {
      if (!window.PCE_MACKeymap.pceKeyName(e.code)) return;
      if (inputActive()) e.preventDefault();
      keyboard.setPhysicalKey(e.code, false);
      app.onKeyUp(e.code);
    });
    window.addEventListener("blur", function () { releaseInput(); });

    // ---- mouse (Pointer Lock); the Mac has one button ----

    let mouseButtons = 0;

    function releaseInput() {
      keyboard.releaseAll();
      app.releaseAllKeys();
      if (mouseButtons) {
        mouseButtons = 0;
        app.mouse(0, 0, 0);
      }
    }

    function requestMouseCapture() {
      if (!app.isRunning() || pointerLocked()) return;
      const p = canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(function () { canvas.requestPointerLock(); });
    }

    function syncMouseButton() {
      const locked = pointerLocked();
      btnMouse.classList.toggle("active", locked);
      btnMouse.setAttribute("aria-pressed", String(locked));
      btnMouse.title = locked ? "Mouse captured. Press Esc to release it." : "Capture the mouse for the emulated Mac (Esc releases it).";
    }

    btnMouse.addEventListener("click", function () {
      if (pointerLocked()) document.exitPointerLock();
      else { focusCanvas(); requestMouseCapture(); }
    });
    canvas.addEventListener("click", function (e) {
      focusCanvas();
      if (e.pointerType === "touch") return;      // touch uses the trackpad mode below
      requestMouseCapture();
    });
    document.addEventListener("pointerlockchange", function () {
      if (!pointerLocked()) releaseInput();
      syncMouseButton();
    });
    document.addEventListener("mousemove", function (e) {
      if (pointerLocked()) app.mouse(e.movementX, e.movementY, mouseButtons);
    });
    // Every host button is the Mac's one button.
    function onMouseButton(e, down) {
      if (!pointerLocked()) return;
      mouseButtons = down ? 1 : 0;
      e.preventDefault();
      app.mouse(0, 0, mouseButtons);
    }
    document.addEventListener("mousedown", function (e) { onMouseButton(e, true); });
    document.addEventListener("mouseup", function (e) { onMouseButton(e, false); });
    canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });

    // ---- touch: the screen works as a trackpad ----

    const touch = { id: null, lastX: 0, lastY: 0, startX: 0, startY: 0, startTime: 0, moved: false };

    function macRatio() {
      const rect = canvas.getBoundingClientRect();
      return { x: SCREEN_W / Math.max(1, rect.width), y: SCREEN_H / Math.max(1, rect.height) };
    }

    canvas.addEventListener("pointerdown", function (e) {
      if (e.pointerType !== "touch" || touch.id !== null) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      Object.assign(touch, {
        id: e.pointerId, lastX: e.clientX, lastY: e.clientY, startX: e.clientX, startY: e.clientY,
        startTime: performance.now(), moved: false,
      });
    });
    canvas.addEventListener("pointermove", function (e) {
      if (e.pointerType !== "touch" || e.pointerId !== touch.id) return;
      e.preventDefault();
      if (Math.hypot(e.clientX - touch.startX, e.clientY - touch.startY) > TAP_MAX_MOVE_PX) touch.moved = true;
      const r = macRatio();
      app.mouse((e.clientX - touch.lastX) * r.x, (e.clientY - touch.lastY) * r.y, 0);
      touch.lastX = e.clientX;
      touch.lastY = e.clientY;
    });
    function endTouch(e) {
      if (e.pointerType !== "touch" || e.pointerId !== touch.id) return;
      const quick = performance.now() - touch.startTime < TAP_MAX_MS;
      if (e.type === "pointerup" && quick && !touch.moved) {
        app.mouse(0, 0, 1);
        setTimeout(function () { app.mouse(0, 0, 0); }, CLICK_HOLD_MS);
      }
      touch.id = null;
    }
    canvas.addEventListener("pointerup", endTouch);
    canvas.addEventListener("pointercancel", endTouch);

    // ---- start ----

    function cleanup() {
      if (didCleanup) return;
      didCleanup = true;
      app.dispose();
    }
    window.addEventListener("beforeunload", cleanup);

    updateStatus();
    syncMouseButton();
    renderStatusLine(null);
    try {
      await app.ready;
      await hdUi.restoreMounts().catch(function (err) { console.error("Hard disks unavailable:", err); });
      updateStatus();
      if (app.hasRom()) runPauseRequest("start", function () { return app.start(); });
    } catch (err) {
      romFailure = err.message;
      updateStatus();
    }
    return app;
  }

  window.PCE_MACUI = { boot: boot };
})();
