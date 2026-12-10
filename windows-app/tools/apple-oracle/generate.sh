#!/bin/bash
# Regenerates the synthetic fixtures and reference values from the Apple code.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/build.sh"
"$here/.build/oracle" fixtures "$here/../../tests/compat/fixtures"
"$here/.build/oracle" portmap-pdf "$here/../../tests/compat/fixtures/apple-full.camplan" "$here/../../tests/compat/fixtures/apple-portmap.pdf"
"$here/.build/oracle" reference "$here/../../tests/reference/apple-reference.json"
