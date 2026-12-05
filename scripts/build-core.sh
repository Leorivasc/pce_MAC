#!/bin/bash
# Builds PCE's Macintosh Plus core as a WASM library.
#
# Usage:  scripts/build-core.sh
# Optional variables:
#   PCE_SRC    PCE source tree       (default third_party/pce, the vendored copy)
#   EMSDK_DIR  emsdk installation    (default ~/emsdk)
#   JOBS       make jobs             (default nproc)
#   PCE_MAC_BUILD_DIR  work directory (copy of PCE, objects, logs); see below
#
# Output in build/out/: pce_mac_core.js (module, MODULARIZE, factory PCE_MACCoreFactory)
# and pce_mac_core.wasm.
# PCE's main(), its main loop and SDL are not used: core/mac_glue.c is linked.
# It does not modify PCE_SRC: it builds a copy of it (working tree, so uncommitted
# patches are included; a .git directory is left out).
#
# Work directory (scripts/build_dirs.sh): build/ on Linux and when the project is inside
# WSL; on WSL with the project on a Windows drive (/mnt/*), a directory in WSL's own cache
# (~/.cache/pce_mac_build/...), because emcc's last step can fail on /mnt/c (NOTES.md,
# "Building on a Windows drive"). Either way the core ends up in build/out/, and only when
# the build succeeds: a failed build leaves the previous core in place.

set -euo pipefail

PROJECT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PCE_SRC=${PCE_SRC:-$PROJECT_DIR/third_party/pce}
EMSDK_DIR=${EMSDK_DIR:-$HOME/emsdk}
JOBS=${JOBS:-$(nproc)}

# shellcheck source=build_dirs.sh
source "$PROJECT_DIR/scripts/build_dirs.sh"
IS_WSL=0
pce_mac_is_wsl && IS_WSL=1
BUILD_DIR=$(pce_mac_work_dir "$PROJECT_DIR" "$IS_WSL")
SRC_DIR=$BUILD_DIR/pce-src
STAGE_DIR=$BUILD_DIR/stage
OUT_DIR=$PROJECT_DIR/build/out

if ! command -v emcc >/dev/null 2>&1; then
  [[ -f $EMSDK_DIR/emsdk_env.sh ]] || { echo "ERROR: cannot find emcc or $EMSDK_DIR/emsdk_env.sh" >&2; exit 1; }
  # shellcheck disable=SC1091
  source "$EMSDK_DIR/emsdk_env.sh" >/dev/null 2>&1
fi
echo "emcc: $(emcc --version | head -1)"

[[ -f $PCE_SRC/configure && -d $PCE_SRC/src/arch/macplus ]] \
  || { echo "ERROR: $PCE_SRC is not a PCE source tree" >&2; exit 1; }
echo "PCE: $PCE_SRC"
echo "Work directory: $BUILD_DIR"

# Fresh copy of the source, without artifacts from earlier builds. build/out/ is not
# touched until the new core is complete.
rm -rf "$SRC_DIR" "$STAGE_DIR"
mkdir -p "$SRC_DIR" "$STAGE_DIR" "$BUILD_DIR/bin"
tar -C "$PCE_SRC" --exclude=./.git -cf - . | tar -x -C "$SRC_DIR"

# PCE's scripts call "python".
ln -sf "$(command -v python3)" "$BUILD_DIR/bin/python"
export PATH=$BUILD_DIR/bin:$PATH

# -DEMSCRIPTEN: modern Emscripten only defines __EMSCRIPTEN__ and PCE uses
#   "#ifdef EMSCRIPTEN" in sysdep.c (no sleeping, no real-time synchronization).
CFLAGS="-O2 -DEMSCRIPTEN -Qunused-arguments -include src/include/pcedeps.h"

cd "$SRC_DIR"
emconfigure ./configure CFLAGS="$CFLAGS" EMSCRIPTEN=yes --prefix="$BUILD_DIR/install" \
  --enable-macplus --disable-atarist --disable-ibmpc --disable-cpm80 --disable-rc759 \
  --disable-sim405 --disable-sims32 --disable-simarm --disable-spectrum --disable-vic20 \
  --disable-char-termios --disable-char-tcp --disable-char-pty --disable-char-ppp --disable-char-slip \
  --disable-tun --disable-sound-oss --disable-readline --without-x --without-sdl \
  > "$BUILD_DIR/configure.log" 2>&1 || { tail -20 "$BUILD_DIR/configure.log"; exit 1; }

# The Mac Plus objects according to PCE's own Makefile, without main.o (the glue replaces it).
OBJS=$(make -s --eval 'print-objs: ; @echo $(PCE_MACPLUS_OBJ) $(PCE_MACPLUS_OBJ_EXT)' print-objs \
  | tr ' ' '\n' | grep -v '/macplus/main\.o$' | tr '\n' ' ')

# cmd_68k.c holds the PCE.js fork's browser main loop, which needs SDL. That loop is not
# used (the page's worker runs the machine), so this one file is compiled without EMSCRIPTEN.
if [[ -f src/arch/macplus/cmd_68k.c ]]; then
  emcc ${CFLAGS/-DEMSCRIPTEN/} -I src -I . -c src/arch/macplus/cmd_68k.c -o src/arch/macplus/cmd_68k.o \
    > "$BUILD_DIR/cmd_68k.log" 2>&1 || { cat "$BUILD_DIR/cmd_68k.log"; exit 1; }
fi

# Only the objects the core needs (PCE's own executable is not linked).
# shellcheck disable=SC2086
make -j"$JOBS" CFLAGS="$CFLAGS" $OBJS > "$BUILD_DIR/make.log" 2>&1 \
  || { grep -E "error" "$BUILD_DIR/make.log" | cut -c1-200 | head -20; echo "ERROR: make failed (see $BUILD_DIR/make.log)" >&2; exit 1; }

emcc $CFLAGS -I src -I . -c "$PROJECT_DIR/core/mac_glue.c" -o "$BUILD_DIR/mac_glue.o"

EXPORTS=$(grep -o 'pce_mac_[a-z0-9_]*' "$PROJECT_DIR/core/mac_glue.c" | sort -u \
  | grep -v '^pce_mac_$' | sed 's/^/_/' | paste -sd, -)
EXPORTS="$EXPORTS,_malloc,_free"

# shellcheck disable=SC2086
emcc $CFLAGS $OBJS "$BUILD_DIR/mac_glue.o" -lm -o "$STAGE_DIR/pce_mac_core.js" \
  --no-entry -Wl,--wrap=time -Wl,--wrap=iwm_drv_save -Wl,--wrap=dsk_write_lba -Wl,--wrap=dsk_read_lba \
  -sMODULARIZE=1 -sEXPORT_NAME=PCE_MACCoreFactory \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,UTF8ToString,stringToUTF8,lengthBytesUTF8 \
  > "$BUILD_DIR/link.log" 2>&1 || { cut -c1-250 "$BUILD_DIR/link.log" | head -20; echo "ERROR: link failed" >&2; exit 1; }

# Only now replace the previous core. A plain copy (no rename), which is safe on /mnt/c.
mkdir -p "$OUT_DIR"
cp "$STAGE_DIR/pce_mac_core.js" "$STAGE_DIR/pce_mac_core.wasm" "$OUT_DIR/"

echo "OK -> $OUT_DIR"
ls -la "$OUT_DIR"
