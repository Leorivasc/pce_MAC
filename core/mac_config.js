// Builds the configuration text (PCE's libini format) for the Mac Plus core.
// Shared by Node (tests, automation) and the browser (worker).
//
//   PCE_MACConfig.build({
//     romFile:  "/mac/mac-plus.rom",       // required: the 128 KB Mac Plus ROM (user supplied)
//     ramKB:    4096,                      // 1024, 2048, 2560 or 4096
//     floppies: ["/disks/fd1.image", null] // internal and external drive (IWM), null = empty
//     hardDisk: null,                      // SCSI ID 6 (with its disk section)
//     scsi:     false,                     // true: the SCSI controller without disks; the glue
//                                          // attaches them at run time (pce_mac_hd_attach)
//     pramFile: "/mac/pram.dat"            // parameter RAM (created on first save)
//   })
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PCE_MACConfig = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const RAM_SIZES = [1024, 2048, 2560, 4096];

  function quote(text) {
    if (/["\n]/.test(text)) throw new Error("Invalid character in path: " + text);
    return '"' + text + '"';
  }

  function build(options) {
    const o = Object.assign({
      romFile: null,
      ramKB: 4096,
      floppies: [null, null],
      hardDisk: null,
      scsi: false,
      pramFile: "/mac/pram.dat"
    }, options || {});

    if (!o.romFile) throw new Error("romFile is required");
    if (RAM_SIZES.indexOf(o.ramKB) < 0) throw new Error("ramKB must be one of " + RAM_SIZES.join(", "));
    if (!Array.isArray(o.floppies) || o.floppies.length > 2) throw new Error("floppies must be an array of up to 2 paths");

    const lines = [
      "system {", '  model = "mac-plus"', "  memtest = 0", "}",
      "cpu {", '  model = "68000"', "  speed = 1", "}",
      "ram {", "  address = 0", "  size = " + o.ramKB + "K", "  default = 0x00", "}",
      "rom {", "  file = " + quote(o.romFile), "  address = 0x400000", "  size = 256K", "  default = 0xff", "}"
    ];

    lines.push(
      "terminal {", '  driver = "null"', "}",
      "sound {", "  lowpass = 8000", '  driver = "null"', "}",
      "keyboard {", "  model = 0", "  intl = 0", "  keypad_motion = 0", "}",
      "rtc {", "  file = " + quote(o.pramFile), "  romdisk = 0", "}",
      "video {", "  color0 = 0x000000", "  color1 = 0xffffff", "  brightness = 1000", "}",
      "iwm {"
    );

    // Floppies use the real IWM controller (GCR). PCE's "sony" shortcut is not configured.
    for (let d = 1; d <= 2; d++) {
      const file = o.floppies[d - 1] || null;
      lines.push("  drive {", "    drive = " + d, "    disk = " + d, "    inserted = " + (file ? 1 : 0), "    auto_rotate = 1", "  }");
    }
    lines.push("}");

    for (let d = 1; d <= 2; d++) {
      const file = o.floppies[d - 1] || null;
      if (file) lines.push("disk {", "  drive = " + d, '  type = "auto"', "  file = " + quote(file), "  optional = 0", "}");
    }

    if (o.scsi && !o.hardDisk) lines.push("scsi {", "}");

    if (o.hardDisk) {
      lines.push(
        "scsi {", "  device {", "    id = 6", "    drive = 128", "  }", "}",
        "disk {", "  drive = 128", '  type = "auto"', "  file = " + quote(o.hardDisk), "  optional = 0", "}"
      );
    }

    return lines.join("\n") + "\n";
  }

  return { build: build, RAM_SIZES: RAM_SIZES.slice() };
});
