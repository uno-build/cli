#!/bin/bash
# Compile the project's PNG into the standard and Retina representations of a Mac app icon.
set -euo pipefail

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
iconset="$tmp/AppIcon.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
    base="$iconset/icon_${size}x${size}"
    sips -z "$size" "$size" "$1" --out "$base.png" >/dev/null
    sips -z "$((size * 2))" "$((size * 2))" "$1" --out "$base@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$2"
