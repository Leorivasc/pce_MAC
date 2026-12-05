/* global module */
// Builds small HFS and MFS floppy images for tests (no Apple software): only the structures
// a reader needs, laid out as on a real volume.
//
//   hfsImage({ label, dirs: [{ id, parent, name }], files: [{ parent, name, data, rsrc,
//              type, creator, extents }] })  -> raw 800K image (Uint8Array)
//   mfsImage({ label, files: [{ name, data, rsrc, type, creator }] }) -> raw 400K image
//
// HFS: allocation blocks of 1024 bytes from sector 4; the extents file in block 0, the
// catalog from block 1. A file's `extents` (default 1) splits its data fork into that many
// pieces with a free block between them; pieces after the third go to the extents file.
// Folder ids start at 16; the root folder is id 2. Dates are fixed (1990-01-01).
"use strict";

const SIZE_800K = 819200;
const SIZE_400K = 409600;
const MAC_DATE = 2713996800; // 1990-01-01 00:00:00 in seconds since 1904

function put16(b, o, v) { b[o] = (v >> 8) & 255; b[o + 1] = v & 255; }
function put32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
function putString(b, o, text) { for (let i = 0; i < text.length; i++) b[o + i] = text.charCodeAt(i) & 255; }
function bytesOf(x) { return x ? Uint8Array.from(x) : new Uint8Array(0); }

// B-tree nodes of 512 bytes: a header node and leaf nodes holding `records` (Uint8Arrays).
function btree(records) {
  const leaves = [];
  let current = [];
  let used = 14;
  records.forEach(function (r) {
    if (used + r.length + 2 * (current.length + 2) > 512) { leaves.push(current); current = []; used = 14; }
    current.push(r);
    used += r.length;
  });
  if (current.length || !leaves.length) leaves.push(current);
  const tree = new Uint8Array(512 * (1 + leaves.length));
  // Header node: type 1, one header record.
  tree[8] = 1;
  put16(tree, 10, 3);
  put16(tree, 14, 1);                         // depth
  put32(tree, 16, records.length ? 1 : 0);    // root
  put32(tree, 20, records.length);            // records
  put32(tree, 24, records.length ? 1 : 0);    // first leaf
  put32(tree, 28, leaves.length);             // last leaf
  put16(tree, 32, 512);                       // node size
  put32(tree, 36, 1 + leaves.length);         // nodes
  put16(tree, 510, 14);
  if (!records.length) return tree;
  leaves.forEach(function (recs, i) {
    const n = (1 + i) * 512;
    put32(tree, n, i + 1 < leaves.length ? i + 2 : 0);   // forward link
    put32(tree, n + 4, i ? i : 0);                         // backward link
    tree[n + 8] = 0xff;                                     // leaf
    tree[n + 9] = 1;
    put16(tree, n + 10, recs.length);
    let p = 14;
    recs.forEach(function (r, k) {
      tree.set(r, n + p);
      put16(tree, n + 512 - 2 * (k + 1), p);
      p += r.length;
    });
    put16(tree, n + 512 - 2 * (recs.length + 1), p);
  });
  return tree;
}

function catalogKey(parent, name) {
  let length = 7 + name.length;
  if (length & 1) length++;
  const key = new Uint8Array(length);
  key[0] = 6 + name.length;
  put32(key, 2, parent);
  key[6] = name.length;
  putString(key, 7, name);
  return key;
}

function join(a, b) { const out = new Uint8Array(a.length + b.length); out.set(a, 0); out.set(b, a.length); return out; }

function putExtents(b, o, list) {
  list.slice(0, 3).forEach(function (e, i) { put16(b, o + i * 4, e.start); put16(b, o + i * 4 + 2, e.count); });
}

function hfsImage(options) {
  const opts = options || {};
  const img = new Uint8Array(SIZE_800K);
  const BLOCK = 1024, FIRST = 4;
  const blockCount = Math.floor((SIZE_800K - FIRST * 512) / BLOCK);
  const at = function (n) { return FIRST * 512 + n * BLOCK; };
  let next = 8;                       // blocks 0-7 hold the extents file and the catalog
  const overflowRecords = [];
  let fileNumber = 100;

  function place(data, pieces, fork, fileNum) {
    const total = Math.max(1, Math.ceil(data.length / BLOCK));
    const n = Math.min(pieces || 1, total);
    const per = Math.ceil(total / n);
    const extents = [];
    let done = 0;
    while (done < total) {
      const count = Math.min(per, total - done);
      extents.push({ start: next, count: count });
      img.set(data.subarray(done * BLOCK, Math.min(data.length, (done + count) * BLOCK)), at(next));
      next += count + 1;               // a free block between pieces
      done += count;
    }
    if (!data.length) return [];
    for (let i = 3; i < extents.length; i += 3) {
      const rec = new Uint8Array(8 + 12);
      rec[0] = 7; rec[1] = fork; put32(rec, 2, fileNum);
      put16(rec, 6, extents.slice(0, i).reduce(function (s, e) { return s + e.count; }, 0));
      putExtents(rec, 8, extents.slice(i, i + 3));
      overflowRecords.push(rec);
    }
    return extents;
  }

  const records = [];
  (opts.dirs || []).forEach(function (dir) {
    const data = new Uint8Array(70);
    data[0] = 1;
    put16(data, 4, (opts.files || []).filter(function (f) { return f.parent === dir.id; }).length);
    put32(data, 6, dir.id);
    put32(data, 14, MAC_DATE);
    records.push(join(catalogKey(dir.parent, dir.name), data));
  });
  (opts.files || []).forEach(function (f) {
    const num = fileNumber++;
    const dataFork = bytesOf(f.data), rsrcFork = bytesOf(f.rsrc);
    const d = new Uint8Array(102);
    d[0] = 2;
    putString(d, 4, (f.type || "TEXT").padEnd(4).substring(0, 4));
    putString(d, 8, (f.creator || "ttxt").padEnd(4).substring(0, 4));
    put32(d, 20, num);
    put32(d, 26, dataFork.length);
    put32(d, 36, rsrcFork.length);
    put32(d, 48, MAC_DATE);
    putExtents(d, 74, place(dataFork, f.extents, 0, num));
    putExtents(d, 86, place(rsrcFork, 1, 0xff, num));
    records.push(join(catalogKey(f.parent === undefined ? 2 : f.parent, f.name), d));
  });

  const extentsTree = btree(overflowRecords);
  const catalogTree = btree(records);
  if (extentsTree.length > BLOCK || catalogTree.length > 7 * BLOCK) throw new Error("fixture: too many records");
  img.set(extentsTree, at(0));
  img.set(catalogTree, at(1));

  const m = 1024;
  put16(img, m, 0x4244);
  put16(img, m + 18, blockCount);
  put32(img, m + 20, BLOCK);
  put16(img, m + 28, FIRST);
  const label = opts.label || "Test Volume";
  img[m + 36] = label.length;
  putString(img, m + 37, label);
  put32(img, m + 130, BLOCK);
  putExtents(img, m + 134, [{ start: 0, count: 1 }]);
  put32(img, m + 146, Math.ceil(catalogTree.length / BLOCK) * BLOCK);
  putExtents(img, m + 150, [{ start: 1, count: Math.ceil(catalogTree.length / BLOCK) }]);
  return img;
}

function mfsImage(options) {
  const opts = options || {};
  const img = new Uint8Array(SIZE_400K);
  const BLOCK = 1024, DIR_START = 4, DIR_BLOCKS = 2, FIRST = DIR_START + DIR_BLOCKS;
  const blockCount = Math.floor((SIZE_400K - FIRST * 512) / BLOCK);
  const m = 1024;
  const at = function (n) { return FIRST * 512 + (n - 2) * BLOCK; };
  let next = 2;

  function setMap(n, value) {
    const index = n - 2, o = m + 64 + ((index * 12) >> 3);
    if (index & 1) { img[o] = (img[o] & 0xf0) | (value >> 8); img[o + 1] = value & 255; }
    else { img[o] = value >> 4; img[o + 1] = (img[o + 1] & 0x0f) | ((value & 15) << 4); }
  }

  function place(data) {
    if (!data.length) return 0;
    const first = next;
    const total = Math.ceil(data.length / BLOCK);
    for (let i = 0; i < total; i++) {
      img.set(data.subarray(i * BLOCK, Math.min(data.length, (i + 1) * BLOCK)), at(next));
      setMap(next, i + 1 < total ? next + 1 : 1);
      next++;
    }
    return first;
  }

  let p = 0, blk = 0, number = 1;
  (opts.files || []).forEach(function (f) {
    const size = 51 + f.name.length + ((51 + f.name.length) & 1);
    if (p + size > 512) { blk++; p = 0; }
    const o = (DIR_START + blk) * 512 + p;
    const dataFork = bytesOf(f.data), rsrcFork = bytesOf(f.rsrc);
    img[o] = 0x80;
    putString(img, o + 2, (f.type || "TEXT").padEnd(4).substring(0, 4));
    putString(img, o + 6, (f.creator || "ttxt").padEnd(4).substring(0, 4));
    put32(img, o + 18, number++);
    put16(img, o + 22, place(dataFork));
    put32(img, o + 24, dataFork.length);
    put16(img, o + 32, place(rsrcFork));
    put32(img, o + 34, rsrcFork.length);
    put32(img, o + 46, MAC_DATE);
    img[o + 50] = f.name.length;
    putString(img, o + 51, f.name);
    p += size;
  });

  put16(img, m, 0xd2d7);
  put16(img, m + 12, (opts.files || []).length);
  put16(img, m + 14, DIR_START);
  put16(img, m + 16, DIR_BLOCKS);
  put16(img, m + 18, blockCount);
  put32(img, m + 20, BLOCK);
  put16(img, m + 28, FIRST);
  const label = opts.label || "MFS Volume";
  img[m + 36] = label.length;
  putString(img, m + 37, label);
  return img;
}

module.exports = { hfsImage: hfsImage, mfsImage: mfsImage, MAC_DATE: MAC_DATE };
