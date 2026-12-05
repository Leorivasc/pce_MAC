// Macintosh floppy images: DiskCopy 4.2 (".image") and raw sector images (".img", ".dsk").
//
// DiskCopy 4.2 is an 84-byte header followed by the data (512 bytes per block) and the
// tags (12 bytes per block, or none). Header (big-endian):
//   0   name (Pascal string, up to 63 characters)
//   64  data size        68  tag size
//   72  data checksum    76  tag checksum (the first 12 tag bytes are not counted)
//   80  disk format (0 = 400K, 1 = 800K, 2 = 720K, 3 = 1440K)
//   81  format byte (0x02 = Mac 400K, 0x22 = Mac 800K)
//   82  0x0100 (private word)
// The checksum: for each big-endian 16-bit word, sum = ror32(sum + word, 1).
// PCE refuses an image whose data checksum is wrong (implementation/NOTES.md, finding 9).
//
// PCE loads a raw image only if it holds an HFS or MFS volume (signature at offset 1024);
// any other raw image (for example a blank one) is given a DiskCopy header here
// (finding 7).
(function (root) {
  "use strict";

  const HEADER = 84;
  const SIZE_400K = 409600;
  const SIZE_800K = 819200;
  const EXTENSIONS = ["image", "dc42", "img", "dsk"];

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (Array.isArray(data)) return Uint8Array.from(data);
    return new Uint8Array(0);
  }

  function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function put32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }

  // DiskCopy checksum of bytes[start, end).
  function checksum(bytes, start, end) {
    let sum = 0;
    for (let i = start; i + 1 < end; i += 2) {
      sum = (sum + ((bytes[i] << 8) | bytes[i + 1])) >>> 0;
      sum = ((sum >>> 1) | (sum << 31)) >>> 0;
    }
    return sum;
  }

  function getExtension(name) {
    const value = String(name || "");
    const dot = value.lastIndexOf(".");
    return dot >= 0 ? value.substring(dot + 1).toLowerCase() : "";
  }

  function baseName(name) {
    const value = String(name || "").trim();
    const dot = value.lastIndexOf(".");
    return dot > 0 ? value.substring(0, dot) : value;
  }

  // "HFS", "MFS" or null: the volume signature at offset 1024 of the data.
  function volumeKind(data, offset) {
    const b = toBytes(data);
    const o = (offset || 0) + 1024;
    if (b.length < o + 2) return null;
    const sig = u16(b, o);
    return sig === 0x4244 ? "HFS" : sig === 0xd2d7 ? "MFS" : null;
  }

  // The header of a DiskCopy 4.2 image, or null if the bytes are not one.
  function parseDiskCopy(data) {
    const b = toBytes(data);
    if (b.length < HEADER || b[82] !== 0x01 || b[83] !== 0x00) return null;
    const nameLength = b[0];
    if (nameLength > 63) return null;
    const dataSize = u32(b, 64);
    const tagSize = u32(b, 68);
    if (dataSize === 0 || dataSize % 512 !== 0 || HEADER + dataSize + tagSize !== b.length) return null;
    let name = "";
    for (let i = 0; i < nameLength; i++) name += String.fromCharCode(b[1 + i]);
    const dataChecksum = u32(b, 72);
    const tagChecksum = u32(b, 76);
    const tagStart = HEADER + dataSize;
    return {
      name: name,
      dataSize: dataSize,
      tagSize: tagSize,
      diskFormat: b[80],
      formatByte: b[81],
      dataChecksum: dataChecksum,
      tagChecksum: tagChecksum,
      dataChecksumOk: checksum(b, HEADER, tagStart) === dataChecksum,
      tagChecksumOk: tagSize === 0 || checksum(b, tagStart + 12, tagStart + tagSize) === tagChecksum,
    };
  }

  // A DiskCopy 4.2 image of 400K or 800K data. options: { name, tags (Uint8Array or null) }.
  function createDiskCopy(data, options) {
    const opts = options || {};
    const d = toBytes(data);
    if (d.length !== SIZE_400K && d.length !== SIZE_800K) throw new Error("A Mac floppy holds 400K or 800K of data, not " + d.length + " bytes");
    const tags = opts.tags ? toBytes(opts.tags) : new Uint8Array(0);
    const out = new Uint8Array(HEADER + d.length + tags.length);
    const name = String(opts.name || "Untitled").replace(/[^\x20-\x7e]/g, "?").substring(0, 63);
    out[0] = name.length;
    for (let i = 0; i < name.length; i++) out[1 + i] = name.charCodeAt(i);
    put32(out, 64, d.length);
    put32(out, 68, tags.length);
    out.set(d, HEADER);
    out.set(tags, HEADER + d.length);
    put32(out, 72, checksum(out, HEADER, HEADER + d.length));
    put32(out, 76, tags.length ? checksum(out, HEADER + d.length + 12, out.length) : 0);
    const big = d.length === SIZE_800K;
    out[80] = big ? 1 : 0;
    out[81] = big ? 0x22 : 0x02;
    out[82] = 0x01;
    out[83] = 0x00;
    return out;
  }

  // A blank (unformatted) floppy: the Mac offers to initialize it when it is inserted.
  function createBlankFloppy(options) {
    const opts = options || {};
    const size = opts.sizeKB === 400 ? SIZE_400K : SIZE_800K;
    return createDiskCopy(new Uint8Array(size), { name: opts.name || "Blank" });
  }

  // What a file is: { kind: "diskcopy" | "raw", data size, volume } or { kind: null, reason }.
  function identify(data) {
    const b = toBytes(data);
    const dc = parseDiskCopy(b);
    if (dc) return { kind: "diskcopy", dataSize: dc.dataSize, volume: volumeKind(b, HEADER), header: dc };
    if (b.length === SIZE_400K || b.length === SIZE_800K) return { kind: "raw", dataSize: b.length, volume: volumeKind(b, 0) };
    return { kind: null, reason: "not a DiskCopy 4.2 image and not a raw 400K or 800K image (" + b.length + " bytes)" };
  }

  // The name and bytes the library keeps for an uploaded file. DiskCopy images get the
  // ".image" extension; raw images with a volume stay raw; raw images without a volume
  // become DiskCopy images (PCE cannot load them raw). Throws for other files.
  function toLibraryFile(name, bytes) {
    const b = toBytes(bytes);
    const info = identify(b);
    if (!info.kind) throw new Error(name + ": " + info.reason);
    const ext = getExtension(name);
    if (info.kind === "diskcopy") {
      return { name: ext === "image" || ext === "dc42" ? name : baseName(name) + ".image", bytes: b, converted: false };
    }
    if (info.volume) {
      return { name: ext === "img" || ext === "dsk" ? name : baseName(name) + ".img", bytes: b, converted: false };
    }
    return { name: baseName(name) + ".image", bytes: createDiskCopy(b, { name: baseName(name) }), converted: true };
  }

  // ---- file systems (read only) ----

  // Mac Roman characters 0x80-0xFF (file and volume names).
  const MAC_ROMAN_HIGH =
    "ÄÅÇÉÑÖÜáàâäãåçéè" +
    "êëíìîïñóòôöõúùûü" +
    "†°¢£§•¶ß®©™´¨≠ÆØ" +
    "∞±≤≥¥µ∂∑∏π∫ªºΩæø" +
    "¿¡¬√ƒ≈∆«»… ÀÃÕŒœ" +
    "–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ" +
    "‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ" +
    "ÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

  function macRoman(b, start, length) {
    let text = "";
    for (let i = 0; i < length; i++) {
      const c = b[start + i];
      text += c < 0x80 ? String.fromCharCode(c) : MAC_ROMAN_HIGH.charAt(c - 0x80);
    }
    return text;
  }

  function osType(b, o) {
    return macRoman(b, o, 4);
  }

  // Mac dates are seconds since 1904-01-01 (local time on the Mac; taken as UTC here).
  function macDate(seconds) {
    return seconds ? (seconds - 2082844800) * 1000 : 0;
  }

  // The data area of an image: after the header for DiskCopy, the whole file for raw.
  function volumeData(bytes) {
    const b = toBytes(bytes);
    const dc = parseDiskCopy(b);
    return dc ? b.subarray(HEADER, HEADER + dc.dataSize) : b;
  }

  // Copies extents ({ start, count } in allocation blocks) into one fork of `length` bytes.
  // Throws when an extent is outside the volume or the extents are too short.
  function readExtents(d, firstBlock, blockSize, extents, length, label) {
    const out = new Uint8Array(length);
    let filled = 0;
    for (let i = 0; i < extents.length && filled < length; i++) {
      const e = extents[i];
      const from = firstBlock + e.start * blockSize;
      const size = e.count * blockSize;
      if (from < 0 || from + size > d.length) throw new Error(label + ": an extent is outside the volume");
      const part = d.subarray(from, from + Math.min(size, length - filled));
      out.set(part, filled);
      filled += part.length;
    }
    if (filled < length) throw new Error(label + ": its extents are shorter than its length");
    return out;
  }

  function extentRecord(b, o) {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const count = u16(b, o + i * 4 + 2);
      if (count) out.push({ start: u16(b, o + i * 4), count: count });
    }
    return out;
  }

  // The records of every leaf node of an HFS B-tree, in order: [{ node, offset }].
  function btreeLeafRecords(tree, label) {
    if (tree.length < 512) return [];
    const nodeSize = u16(tree, 32);
    if (nodeSize < 512 || nodeSize % 512 !== 0) throw new Error(label + ": bad node size");
    const out = [];
    const seen = new Set();
    for (let n = u32(tree, 24); n !== 0; ) {
      if (seen.has(n) || (n + 1) * nodeSize > tree.length) throw new Error(label + ": the leaf chain is broken");
      seen.add(n);
      const node = tree.subarray(n * nodeSize, (n + 1) * nodeSize);
      if (node[8] !== 0xff) throw new Error(label + ": a leaf link points to a node that is not a leaf");
      const count = u16(node, 10);
      for (let i = 0; i < count; i++) out.push({ node: node, offset: u16(node, nodeSize - 2 * (i + 1)) });
      n = u32(node, 0);
    }
    return out;
  }

  function openHfs(d) {
    const m = 1024;
    const blockSize = u32(d, m + 20);
    const firstBlock = u16(d, m + 28) * 512;
    if (!blockSize || blockSize % 512 !== 0) throw new Error("HFS: bad allocation block size");
    const label = macRoman(d, m + 37, Math.min(d[m + 36], 27));
    const extentsTree = readExtents(d, firstBlock, blockSize, extentRecord(d, m + 134), u32(d, m + 130), "the extents file");
    const catalogTree = readExtents(d, firstBlock, blockSize, extentRecord(d, m + 150), u32(d, m + 146), "the catalog");

    // Extents beyond the first three of a fork: key (fork type, file number) -> extents.
    const overflow = new Map();
    btreeLeafRecords(extentsTree, "the extents file").forEach(function (r) {
      const node = r.node, o = r.offset;
      if (node[o] < 7) return;
      const key = node[o + 1] + ":" + u32(node, o + 2);
      const list = overflow.get(key) || [];
      list.push({ firstAllocBlock: u16(node, o + 6), extents: extentRecord(node, o + 8) });
      overflow.set(key, list);
    });

    const byParent = new Map();
    btreeLeafRecords(catalogTree, "the catalog").forEach(function (r) {
      const node = r.node, o = r.offset;
      const keyLength = node[o];
      if (keyLength < 6) return;
      const parent = u32(node, o + 2);
      const name = macRoman(node, o + 7, Math.min(node[o + 6], 31));
      let p = o + keyLength + 1;
      if (p & 1) p++;
      const type = node[p];
      let entry = null;
      if (type === 1) {
        entry = { name: name, isDir: true, id: u32(node, p + 6), items: u16(node, p + 4), modified: macDate(u32(node, p + 14)) };
      } else if (type === 2) {
        entry = {
          name: name, isDir: false, id: u32(node, p + 20),
          type: osType(node, p + 4), creator: osType(node, p + 8),
          size: u32(node, p + 26), resourceSize: u32(node, p + 36), modified: macDate(u32(node, p + 48)),
          extents: extentRecord(node, p + 74), resourceExtents: extentRecord(node, p + 86),
        };
      }
      if (!entry) return;
      const list = byParent.get(parent) || [];
      list.push(entry);
      byParent.set(parent, list);
    });

    function fork(entry, resource) {
      const length = resource ? entry.resourceSize : entry.size;
      let extents = (resource ? entry.resourceExtents : entry.extents).slice();
      const more = (overflow.get((resource ? 0xff : 0) + ":" + entry.id) || []).slice()
        .sort(function (a, b) { return a.firstAllocBlock - b.firstAllocBlock; });
      more.forEach(function (rec) { extents = extents.concat(rec.extents); });
      return readExtents(d, firstBlock, blockSize, extents, length, entry.name);
    }

    return {
      kind: "HFS",
      label: label,
      rootId: 2,
      list: function (dirId) { return (byParent.get(dirId === undefined ? 2 : dirId) || []).map(publicEntry); },
      read: function (entry) { return fork(entry, false); },
      readResource: function (entry) { return fork(entry, true); },
    };
  }

  function openMfs(d) {
    const m = 1024;
    const fileCount = u16(d, m + 12);
    const dirStart = u16(d, m + 14);
    const dirBlocks = u16(d, m + 16);
    const blockCount = u16(d, m + 18);
    const blockSize = u32(d, m + 20);
    const firstBlock = u16(d, m + 28) * 512;
    if (!blockSize || blockSize % 512 !== 0) throw new Error("MFS: bad allocation block size");
    const label = macRoman(d, m + 37, Math.min(d[m + 36], 27));

    // The block map: one 12-bit entry per allocation block, from block 2: the next block of
    // the file, 1 for its last block, 0 for a free block.
    function nextBlock(n) {
      const index = n - 2;
      const bit = index * 12;
      const o = m + 64 + (bit >> 3);
      return index & 1 ? ((d[o] & 0x0f) << 8) | d[o + 1] : (d[o] << 4) | (d[o + 1] >> 4);
    }

    const files = [];
    for (let blk = 0; blk < dirBlocks; blk++) {
      const base = (dirStart + blk) * 512;
      let p = 0;
      while (p + 51 <= 512) {
        const o = base + p;
        if (!(d[o] & 0x80)) break;
        const nameLength = d[o + 50];
        files.push({
          name: macRoman(d, o + 51, nameLength), isDir: false, id: u32(d, o + 18),
          type: osType(d, o + 2), creator: osType(d, o + 6),
          start: u16(d, o + 22), size: u32(d, o + 24),
          resourceStart: u16(d, o + 32), resourceSize: u32(d, o + 34), modified: macDate(u32(d, o + 46)),
        });
        p += 51 + nameLength;
        if (p & 1) p++;
      }
    }
    if (files.length !== fileCount) throw new Error("MFS: the directory has " + files.length + " files, the volume says " + fileCount);

    function fork(entry, resource) {
      const length = resource ? entry.resourceSize : entry.size;
      const extents = [];
      const seen = new Set();
      let n = resource ? entry.resourceStart : entry.start;
      while (extents.reduce(function (s, e) { return s + e.count; }, 0) * blockSize < length) {
        if (n < 2 || n >= blockCount + 2 || seen.has(n)) throw new Error(entry.name + ": its block chain is broken");
        seen.add(n);
        extents.push({ start: n - 2, count: 1 });
        n = nextBlock(n);
      }
      return readExtents(d, firstBlock, blockSize, extents, length, entry.name);
    }

    return {
      kind: "MFS",
      label: label,
      rootId: 0,
      // MFS has no folders (the Finder only shows them): every file is in the root.
      list: function (dirId) { return dirId ? [] : files.map(publicEntry); },
      read: function (entry) { return fork(entry, false); },
      readResource: function (entry) { return fork(entry, true); },
    };
  }

  // What list() gives: the entry's data, plus the private fields the volume needs to read it.
  function publicEntry(e) {
    return Object.assign({}, e);
  }

  // The file system of an image (DiskCopy or raw), or null if there is none or it cannot be
  // read. volume: { kind: "HFS" | "MFS", label, rootId, list(dirId), read(entry),
  // readResource(entry) }. An entry: { name, isDir, id, size, resourceSize, type, creator,
  // modified (ms since 1970), items (folders) }. read() gives the data fork; it throws if
  // the file's blocks are outside the volume.
  function openVolume(bytes) {
    const d = volumeData(bytes);
    const kind = volumeKind(d, 0);
    if (!kind) return null;
    try {
      return kind === "HFS" ? openHfs(d) : openMfs(d);
    } catch (err) {
      return null;
    }
  }

  // Every file of a volume with its path: [{ path, entry }] (folders first, depth-first).
  function walk(volume, onError) {
    const out = [];
    const seen = new Set();
    (function visit(dirId, prefix, depth) {
      if (seen.has(dirId) || depth > 32) { if (onError) onError(prefix + ": folders loop or are nested too deeply"); return; }
      seen.add(dirId);
      volume.list(dirId).forEach(function (entry) {
        const path = prefix ? prefix + ":" + entry.name : entry.name;
        if (entry.isDir) visit(entry.id, path, depth + 1);
        else out.push({ path: path, entry: entry });
      });
    })(volume.rootId, "", 0);
    return out;
  }

  // Checks an image: the DiskCopy header and checksums, the size, and the file system (every
  // fork of every file is read).
  function verify(data) {
    const b = toBytes(data);
    const report = {
      valid: false, filesystemKnown: false, errors: [], warnings: [],
      checkedFiles: 0, checkedSectors: 0, files: [], label: "", format: null, volume: null,
    };
    const info = identify(b);
    if (!info.kind) {
      report.errors.push("Not a Mac floppy image: " + info.reason);
      return report;
    }
    report.format = info.kind;
    report.volume = info.volume;
    if (info.kind === "diskcopy") {
      const h = info.header;
      report.label = h.name;
      if (!h.dataChecksumOk) report.errors.push("The data checksum does not match the data (the Mac cannot use this image)");
      if (!h.tagChecksumOk) report.warnings.push("The tag checksum does not match the tags");
      if (h.dataSize !== SIZE_400K && h.dataSize !== SIZE_800K) report.errors.push("The data is " + h.dataSize + " bytes, not 400K or 800K");
    }
    report.checkedSectors = info.dataSize / 512;
    if (!info.volume) {
      report.warnings.push("No HFS or MFS volume (a blank or unformatted floppy)");
    } else {
      let volume = null;
      try {
        const d = volumeData(b);
        volume = info.volume === "HFS" ? openHfs(d) : openMfs(d);
      } catch (err) {
        report.errors.push("The " + info.volume + " volume cannot be read: " + err.message);
      }
      if (volume) {
        report.filesystemKnown = true;
        report.label = volume.label;
        walk(volume, function (message) { report.errors.push(message); }).forEach(function (item) {
          try {
            volume.read(item.entry);
            volume.readResource(item.entry);
          } catch (err) {
            report.errors.push(item.path + ": " + err.message.replace(item.entry.name + ": ", ""));
          }
          report.files.push({ path: item.path, size: item.entry.size, resourceSize: item.entry.resourceSize });
          report.checkedFiles++;
        });
      }
    }
    report.valid = report.errors.length === 0;
    return report;
  }

  const api = {
    checksum: checksum,
    parseDiskCopy: parseDiskCopy,
    createDiskCopy: createDiskCopy,
    createBlankFloppy: createBlankFloppy,
    identify: identify,
    volumeKind: volumeKind,
    toLibraryFile: toLibraryFile,
    verify: verify,
    openVolume: openVolume,
    walk: walk,
    macRoman: macRoman,
    EXTENSIONS: EXTENSIONS.slice(),
    SIZE_400K: SIZE_400K,
    SIZE_800K: SIZE_800K,
    HEADER: HEADER,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACImage = api;
})(typeof self !== "undefined" ? self : this);
