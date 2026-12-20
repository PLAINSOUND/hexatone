#!/usr/bin/env bash
# Build Hexatone's DFM1-enabled SuperSonic 0.106.3 core.
set -euo pipefail
LAB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPSTREAM_DIR="${HEXATONE_SUPERSONIC_UPSTREAM:-$LAB_DIR/upstream-106}"
PLUGIN_DIR="$LAB_DIR/sc3-plugins"
test "$(git -C "$UPSTREAM_DIR" rev-parse HEAD)" = 2cbb6a2eec440bd20f85b457f580d4aacb986cb0
test "$(git -C "$PLUGIN_DIR" rev-parse HEAD)" = fa926d6b554acef35b2fd9deb2f996085fa86bd7
test "$(git -C "$UPSTREAM_DIR/clockwork" rev-parse HEAD)" = a8ccc959f841b63d1b98f8e35eb7125a66963496

if git -C "$UPSTREAM_DIR" apply --check "$LAB_DIR/dfm1-registration-105.patch"; then
  git -C "$UPSTREAM_DIR" apply "$LAB_DIR/dfm1-registration-105.patch"
else
  git -C "$UPSTREAM_DIR" apply --reverse --check "$LAB_DIR/dfm1-registration-105.patch"
fi

DEST="$UPSTREAM_DIR/dsp/scsynth/synth/plugins/HexatoneDFM1"
mkdir -p "$DEST"
for file in TJUGens.cpp TJUGens.h Dfm1.cpp Dfm1.h Dfm1Lut.cpp Dfm1Lut.h NoiseGen.cpp NoiseGen.h; do
  cp "$PLUGIN_DIR/source/TJUGens/$file" "$DEST/$file"
done
patch -d "$DEST" -p1 < "$LAB_DIR/dfm1-interface.patch"
cd "$UPSTREAM_DIR"
bash scripts/build-web.sh --release
rm -rf "$LAB_DIR/generated/dfm1-core-106"
mkdir -p "$LAB_DIR/generated/dfm1-core-106"
cp -R packages/supersonic-scsynth-core/. "$LAB_DIR/generated/dfm1-core-106/"
cp "$PLUGIN_DIR/license.txt" "$LAB_DIR/generated/dfm1-core-106/DFM1-COPYING"
