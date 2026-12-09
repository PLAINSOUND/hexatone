#!/usr/bin/env bash
# Build Hexatone's DFM1-enabled SuperSonic 0.105 core.
set -euo pipefail
LAB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPSTREAM_DIR="${HEXATONE_SUPERSONIC_UPSTREAM:-$LAB_DIR/upstream-105}"
PLUGIN_DIR="$LAB_DIR/sc3-plugins"
test "$(git -C "$UPSTREAM_DIR" rev-parse HEAD)" = 468afc743cde5e7532184aac9874d487c6d85a93
test "$(git -C "$PLUGIN_DIR" rev-parse HEAD)" = fa926d6b554acef35b2fd9deb2f996085fa86bd7
test "$(git -C "$UPSTREAM_DIR/clockwork" rev-parse HEAD)" = 9723b75bf64a14522f920d831f84e48e3f70cb3f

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
rm -rf "$LAB_DIR/generated/dfm1-core-105"
mkdir -p "$LAB_DIR/generated/dfm1-core-105"
cp -R packages/supersonic-scsynth-core/. "$LAB_DIR/generated/dfm1-core-105/"
cp "$PLUGIN_DIR/license.txt" "$LAB_DIR/generated/dfm1-core-105/DFM1-COPYING"
