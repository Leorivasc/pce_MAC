// Macintosh SCSI hard-disk images: raw files of 512-byte blocks, as PCE uses them.
//
// A disk initialized by a disk setup program (for example Apple HD SC Setup) starts with an
// Apple partition map:
//   block 0      Driver Descriptor Map: "ER", block size (16 bits), block count (32 bits)
//   block 1...   one map entry per block: "PM", 2 reserved bytes, number of map entries
//                (32 bits), first block (32 bits), block count (32 bits), name (32 bytes),
//                type (32 bytes, for example "Apple_partition_map", "Apple_Driver43",
//                "Apple_HFS", "Apple_Free")
// An "Apple_HFS" partition holds an HFS (or MFS) volume, read with PCE_MACImage. The
// driver partition holds Apple's driver: without it the Mac does not mount the disk. That
// is why the page cannot make a ready-to-use disk: a new disk is blank (all zeros), and the
// user initializes it in the Mac with a disk setup program.
(function (root) {
  "use strict";

  const BLOCK = 512;
  const MB = 1024 * 1024;
  const MIN_BYTES = 1024;
  const MAX_BYTES = 128 * MB;
  const MAX_MAP_ENTRIES = 256;

  function toBytes(data) {
    if (!data) return null;
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (Array.isArray(data)) return Uint8Array.from(data);
    return null;
  }

  function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function cString(b, o, length) {
    let text = "";
    for (let i = 0; i < length && b[o + i]; i++) text += String.fromCharCode(b[o + i]);
    return text;
  }

  function imageLib() {
    let lib = root.PCE_MACImage;
    if (!lib && typeof require === "function") lib = require("./mac_image.js");   // Node
    if (!lib) throw new Error("PCE_MACImage (mac_image.js) must be loaded first");
    return lib;
  }

  // null when the size is fine, or the reason it is not.
  function checkSize(length) {
    if (length % BLOCK !== 0 || length < MIN_BYTES || length > MAX_BYTES) {
      return "A hard-disk image is a multiple of 512 bytes, from 1 KB to " + (MAX_BYTES / MB) + " MB.";
    }
    return null;
  }

  // A blank disk of sizeMB megabytes (all zeros), to be initialized in the Mac.
  function create(options) {
    const sizeMB = options && options.sizeMB;
    if (!Number.isInteger(sizeMB) || sizeMB < 1 || sizeMB * MB > MAX_BYTES) {
      throw new Error("The size of a new hard disk is 1 to " + (MAX_BYTES / MB) + " MB.");
    }
    return new Uint8Array(sizeMB * MB);
  }

  // The partition map: { blockSize, blockCount, entries: [{ name, type, start, count }] },
  // or null when the image has none (block 0 is not "ER" or block 1 is not "PM").
  function partitionMap(bytes) {
    const b = toBytes(bytes);
    if (!b || b.length < 2 * BLOCK) return null;
    if (b[0] !== 0x45 || b[1] !== 0x52 || b[BLOCK] !== 0x50 || b[BLOCK + 1] !== 0x4d) return null;
    const count = Math.min(u32(b, BLOCK + 4), MAX_MAP_ENTRIES);
    const entries = [];
    for (let i = 1; i <= count && (i + 1) * BLOCK <= b.length; i++) {
      const o = i * BLOCK;
      if (b[o] !== 0x50 || b[o + 1] !== 0x4d) break;
      entries.push({ name: cString(b, o + 16, 32), type: cString(b, o + 48, 32), start: u32(b, o + 8), count: u32(b, o + 12) });
    }
    return { blockSize: u16(b, 2), blockCount: u32(b, 4), entries: entries };
  }

  function isBlank(b) {
    for (let i = 0; i < Math.min(b.length, 2 * BLOCK); i++) if (b[i] !== 0) return false;
    return true;
  }

  // The volumes of a disk, in partition-map order: [{ start, count, kind, name }] in blocks.
  // A disk without a partition map can hold one volume from block 0.
  function volumes(b, map) {
    const lib = imageLib();
    const out = [];
    function add(start, count) {
      const end = Math.min(b.length, (start + count) * BLOCK);
      if (start * BLOCK >= end) return;
      const data = b.subarray(start * BLOCK, end);
      const kind = lib.volumeKind(data, 0);
      if (!kind) return;
      const volume = lib.openVolume(data);
      out.push({ start: start, count: (end / BLOCK) - start, kind: kind, name: volume ? volume.label : "" });
    }
    if (map) map.entries.forEach(function (e) { if (e.type === "Apple_HFS") add(e.start, e.count); });
    else add(0, b.length / BLOCK);
    return out;
  }

  // What a hard-disk image holds:
  //   { size, state, driver, partitions, volumes }
  // state: "blank" (all zeros at the start: not initialized yet), "partitioned" (a partition
  // map), "volume" (a volume with no partition map; the Mac cannot use it without a driver)
  // or "unknown". driver: true when the map has an Apple driver partition.
  function describe(bytes) {
    const b = toBytes(bytes);
    if (!b) throw new Error("No image");
    const map = partitionMap(b);
    const found = volumes(b, map);
    let state = "unknown";
    if (map) state = "partitioned";
    else if (found.length) state = "volume";
    else if (isBlank(b)) state = "blank";
    return {
      size: b.length,
      state: state,
      driver: !!map && map.entries.some(function (e) { return /^Apple_Driver/.test(e.type); }),
      partitions: map ? map.entries : [],
      volumes: found,
    };
  }

  // Opens volume `index` (default 0) of the disk with PCE_MACImage.openVolume, or null.
  function openVolume(bytes, index) {
    const b = toBytes(bytes);
    if (!b) return null;
    const v = volumes(b, partitionMap(b))[index || 0];
    if (!v) return null;
    return imageLib().openVolume(b.subarray(v.start * BLOCK, (v.start + v.count) * BLOCK));
  }

  const api = {
    BLOCK: BLOCK,
    MIN_BYTES: MIN_BYTES,
    MAX_BYTES: MAX_BYTES,
    checkSize: checkSize,
    create: create,
    partitionMap: partitionMap,
    describe: describe,
    openVolume: openVolume,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACHardDisk = api;
})(typeof self !== "undefined" ? self : this);
