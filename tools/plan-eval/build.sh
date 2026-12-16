#!/bin/bash
# Builds plan-eval: the app's PlanRecognition core (read by path, unchanged) plus the synthetic
# plan generator and metrics from the test target, optimised.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
mkdir -p "$here/.build"
swiftc -O -swift-version 5 -o "$here/.build/plan-eval" \
  "$root/Site Planning/PlanRecognition/Core"/*.swift \
  "$root/Site Planning/PlanRecognition/Apple/RGBAImage+CoreGraphics.swift" \
  "$root/Site Planning/PlanRecognition/Apple/VisionTextReader.swift" \
  "$root/MyAppTests/PlanRecognition/Synthetic"/*.swift \
  "$here/main.swift"
echo "built $here/.build/plan-eval"
