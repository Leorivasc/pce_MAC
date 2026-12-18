// SCSI hard disks for the Neon Deck page, without DOM. The same rules as the hard-disk panel
// of index.html (js/app/harddisk_ui.js), whose logic is repeated here because that module
// builds its own HTML:
//   - at page load the remembered disks are attached before the machine starts;
//   - the Mac only looks for SCSI disks when it starts, so a mount or an unmount on a
//     running machine waits for a restart, and the deck offers to restart now;
//   - the Mac's writes reach the image at once; the disk is saved into the library when
//     the Mac has stopped writing for QUIET_MS, and when it leaves the machine;
//   - a new disk is blank: the user initializes it in the Mac with a disk setup program.
// Not here: the server copies (harddisks/ folder of remote sync). index.html has them.
// The HARD DISKS panel (deck_panels.js) reads getView() and calls the actions.
(function () {
  "use strict";

  const QUIET_MS = 3000;
  const CHECK_MS = 1000;
  const LED_HOLD_MS = 900;
  const SCSI_IDS = [6, 5];       // unit -> SCSI ID
  const SIZES_MB = [20, 40, 80];

  let app = null;
  let library = null;
  let log = function () {};
  let confirmFn = function () { return Promise.resolve(false); };
  let io = null;

  // What the machine holds (inMachine) and what it will hold after a restart (pendingIds;
  // undefined = no change), by library id.
  const inMachine = [null, null];
  const pendingIds = [undefined, undefined];
  let disks = [];                 // library list
  let mounts = [null, null];      // what the library remembers for each unit
  let busy = "";
  let status = "";
  const lastWrites = [-1, -1];
  const lastChange = [0, 0];
  const saving = [false, false];
  const activity = [null, null];  // { write, until } per unit

  function unitName(unit) {
    return "SCSI ID " + SCSI_IDS[unit];
  }

  function errorText(err) {
    return err && err.message ? err.message : String(err);
  }

  function setStatus(text, level) {
    status = text || "";
    if (text) log("HARD DISK", text, level);
  }

  // A short note on what an image holds (null when it is ready to use).
  function imageNote(bytes) {
    let info;
    try { info = window.PCE_MACHardDisk.describe(bytes); } catch (err) { return null; }
    if (info.state === "blank") return "it is blank: initialize it in the Mac with a disk setup program";
    if (info.state === "volume") return "it has no partition map or driver: the Mac cannot mount it";
    if (info.state === "unknown") return "it does not look like a Mac hard disk";
    if (!info.driver) return "it has no driver: the Mac cannot mount it";
    return null;
  }

  async function reload() {
    disks = await library.list();
    mounts = await library.getMounts();
  }

  function task(label, work) {
    if (busy || !app) return Promise.resolve();
    busy = label;
    status = label + "...";
    return Promise.resolve().then(work).catch(function (err) {
      setStatus(errorText(err), "error");
    }).finally(function () {
      busy = "";
      return reload().catch(function () { /* the list stays as it was */ });
    });
  }

  async function askRestart(text) {
    const ok = await Promise.resolve(confirmFn("RESTART", text + " The Mac only looks for hard disks when it starts. Restart now?"));
    if (!ok) {
      setStatus("The change waits for the next restart (RESTART in the MACHINE panel).");
      return;
    }
    await app.powerCycle();
    setStatus("The machine restarted with the new hard disks.");
  }

  async function saveFromMachine(unit) {
    const id = inMachine[unit];
    if (!id || saving[unit]) return;
    saving[unit] = true;
    try {
      const disk = await app.flushHardDisk(unit);
      if (disk && inMachine[unit] === id && await library.get(id)) await library.save(id, disk.bytes);
    } catch (err) {
      log("HARD DISK", "Could not save the hard disk: " + errorText(err), "error");
    } finally {
      saving[unit] = false;
    }
  }

  // ---- actions ----

  function mount(unit, id) {
    return task("MOUNTING", async function () {
      await library.setMount(unit, id);
      const rec = await library.get(id);
      const result = await app.mountHardDisk(unit, rec.bytes, rec.name);
      if (!result || !result.ok) {
        await library.setMount(unit, inMachine[unit]).catch(function () { /* keep the rules' answer */ });
        throw new Error("The machine did not accept the hard disk.");
      }
      if (result.pending) {
        pendingIds[unit] = id;
        setStatus(rec.name + " goes into " + unitName(unit) + " at the next restart.");
        await askRestart(rec.name + " will be in " + unitName(unit) + " when the machine restarts.");
      } else {
        inMachine[unit] = id;
        const note = imageNote(rec.bytes);
        setStatus(rec.name + " is in " + unitName(unit) + (note ? "; " + note : "") + ".", note ? "warning" : "info");
      }
    });
  }

  function unmount(unit) {
    return task("UNMOUNTING", async function () {
      await library.setMount(unit, null);
      const result = await app.unmountHardDisk(unit);
      if (result && result.pending) {
        pendingIds[unit] = null;
        setStatus(unitName(unit) + " will be empty after the next restart.");
        await askRestart(unitName(unit) + " will be empty when the machine restarts.");
        return;
      }
      const id = inMachine[unit];
      inMachine[unit] = null;
      if (id && result && result.bytes && await library.get(id)) await library.save(id, result.bytes);
      setStatus(unitName(unit) + " is empty.");
    });
  }

  function create(name, sizeMB) {
    return task("CREATING", async function () {
      const size = SIZES_MB.indexOf(Number(sizeMB)) >= 0 ? Number(sizeMB) : 20;
      const added = await library.add(String(name || "").trim() || "Hard disk.img", window.PCE_MACHardDisk.create({ sizeMB: size }));
      setStatus("Created " + added.name + " (" + size + " MB, blank). Mount it and initialize it in the Mac with a disk setup program.");
    });
  }

  function addImage(name, bytes) {
    return task("ADDING", async function () {
      const added = await library.add(name, bytes);
      const note = imageNote(bytes);
      setStatus("Added " + added.name + (note ? "; " + note : "") + ".", note ? "warning" : "info");
    });
  }

  async function upload() {
    const files = await io.pickFiles("", false);
    if (!files.length) return;
    await addImage(files[0].name, await io.readFileBytes(files[0]));
  }

  function download(id) {
    return task("DOWNLOADING", async function () {
      const unit = inMachine.indexOf(id);
      if (unit >= 0) await saveFromMachine(unit);
      const rec = await library.get(id);
      io.downloadBytes(rec.bytes, rec.name);
      setStatus("Downloaded " + rec.name + ".");
    });
  }

  function remove(id) {
    return task("DELETING", async function () {
      if (mounts.indexOf(id) >= 0) throw new Error("Unmount the disk first.");
      const d = disks.find(function (x) { return x.id === id; });
      await library.remove(id);
      setStatus("Deleted " + (d ? d.name : "the disk") + ".");
    });
  }

  // Attaches the remembered disks. Call it before the machine starts: they are then in
  // place when the Mac starts, with no restart.
  async function restoreMounts() {
    await library.init();
    const remembered = await library.getMounts();
    for (let u = 0; u < 2; u++) {
      const id = remembered[u];
      if (!id) continue;
      const rec = await library.get(id);
      if (!rec) {
        await library.setMount(u, null);     // a disk that is gone is forgotten
        continue;
      }
      const result = await app.mountHardDisk(u, rec.bytes, rec.name);
      if (result && result.ok) {
        if (result.pending) pendingIds[u] = id;
        else inMachine[u] = id;
      }
    }
    await reload();
  }

  // ---- the view for the panel ----

  function getActivity(unit) {
    const a = activity[unit];
    if (!a || a.until < performance.now()) return null;
    return a.write ? "write" : "read";
  }

  // { disks: [{ id, name, size, unit }], units: [{ name, size, modified, pending }], busy, status }
  function getView() {
    const machineState = app ? app.getState() : null;
    return {
      disks: disks.map(function (d) {
        return { id: d.id, name: d.name, size: d.size, unit: mounts.indexOf(d.id) };
      }),
      units: [0, 1].map(function (u) {
        const info = machineState && machineState.hardDisks ? machineState.hardDisks[u] : null;
        const disk = info && info.disk;
        const pending = info && info.pending;
        return {
          scsiId: SCSI_IDS[u],
          name: disk ? disk.name : "",
          size: disk ? disk.size : 0,
          modified: !!(disk && disk.modified),
          remembered: !!mounts[u],
          pending: pending ? (pending.action === "mount" ? "mount " + pending.name : "unmount") : "",
        };
      }),
      busy: busy,
      status: status,
    };
  }

  function attach(options) {
    app = options.app;
    library = options.library;
    log = options.log || log;
    confirmFn = options.confirm || confirmFn;
    io = { pickFiles: options.pickFiles, readFileBytes: options.readFileBytes, downloadBytes: options.downloadBytes };

    app.onHardDiskActivity(function (event) {
      const unit = event && event.unit;
      if (unit !== 0 && unit !== 1) return;
      activity[unit] = { write: event.operation === "write", until: performance.now() + LED_HOLD_MS };
    });
    // A disk left the machine at a restart: keep its last contents.
    app.onHardDiskReleased(function (released) {
      const id = inMachine[released.unit];
      if (!id) return;
      library.get(id).then(function (rec) { return rec ? library.save(id, released.bytes) : null; }).catch(function (err) {
        log("HARD DISK", "Could not save the hard disk: " + errorText(err), "error");
      });
      inMachine[released.unit] = null;
    });
    app.onStateChange(function (machineState) {
      [0, 1].forEach(function (u) {
        const info = machineState.hardDisks && machineState.hardDisks[u];
        if (!info) return;
        if (pendingIds[u] !== undefined && !info.pending) {          // the restart happened
          inMachine[u] = pendingIds[u];
          pendingIds[u] = undefined;
        }
        const writes = info.disk ? info.disk.writes : -1;
        if (writes !== lastWrites[u]) {
          lastWrites[u] = writes;
          lastChange[u] = Date.now();
        }
      });
    });
    setInterval(function () {
      const machineState = app.getState();
      [0, 1].forEach(function (u) {
        const info = machineState.hardDisks && machineState.hardDisks[u];
        if (info && info.disk && info.disk.modified && Date.now() - lastChange[u] >= QUIET_MS) saveFromMachine(u);
      });
    }, CHECK_MS);
    window.addEventListener("pagehide", function () {
      [0, 1].forEach(function (u) { if (inMachine[u]) saveFromMachine(u); });  // best effort
    });
    reload().catch(function (err) { setStatus("The hard-disk library is unavailable: " + errorText(err), "error"); });
  }

  window.PCE_MACDeckHardDisks = {
    SCSI_IDS: SCSI_IDS.slice(),
    SIZES_MB: SIZES_MB.slice(),
    attach: attach,
    restoreMounts: restoreMounts,
    reload: reload,
    getView: getView,
    getActivity: getActivity,
    mount: mount,
    unmount: unmount,
    create: create,
    addImage: addImage,
    upload: upload,
    download: download,
    remove: remove,
  };
})();
