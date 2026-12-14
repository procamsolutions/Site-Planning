#!/bin/bash
# Compiles the Apple app's own model, geometry and export files (read-only, by path)
# together with main.swift. Nothing in the Apple project is modified.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$here/../../../Site Planning"
mkdir -p "$here/.build"
swiftc -swift-version 5 -o "$here/.build/oracle" \
  "$app"/Models/*.swift \
  "$app"/Optics/*.swift \
  "$app"/Export/InstallationSchedule.swift \
  "$app"/Export/PortMapDocument.swift \
  "$app"/Blueprint/FloorOutline.swift \
  "$app"/Blueprint/BlueprintGeometry.swift \
  "$here"/main.swift
echo "built $here/.build/oracle"
