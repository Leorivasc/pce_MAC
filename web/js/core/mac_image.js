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

  // Checks an image. The file system itself (HFS, MFS) is not walked yet.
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
    if (!info.volume) report.warnings.push("No HFS or MFS volume (a blank or unformatted floppy)");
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
    EXTENSIONS: EXTENSIONS.slice(),
    SIZE_400K: SIZE_400K,
    SIZE_800K: SIZE_800K,
    HEADER: HEADER,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PCE_MACImage = api;
})(typeof self !== "undefined" ? self : this);
