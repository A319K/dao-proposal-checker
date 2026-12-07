#!/usr/bin/env bash
# copies the abis teammates need out of forges out/ folder into a top level abis/ folder
# run from anywhere: ./contracts/script/export-abis.sh
set -euo pipefail

# work from contracts/ no matter where this was run from
cd "$(dirname "$0")/.."

forge build

mkdir -p ../abis
for c in GovToken MockUSDC DAOGovernor ProtocolConfig TimelockController ReviewManager; do
  forge inspect "$c" abi --json > "../abis/$c.json"
  echo "wrote abis/$c.json"
done