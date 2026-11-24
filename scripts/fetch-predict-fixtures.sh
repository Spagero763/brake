#!/usr/bin/env bash
set -euo pipefail

RPC=${RPC:-https://api.mainnet-beta.solana.com}
OUT="$(cd "$(dirname "$0")/.." && pwd)/programs/brake/tests/fixtures/predict"
mkdir -p "$OUT"

# the market program, and the metadata program it calls when a market is created
programs=(
  "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y pm_amm"
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s token_metadata"
)

for entry in "${programs[@]}"; do
  read -r program name <<< "$entry"
  file="$OUT/$name.so"
  solana program dump -u "$RPC" "$program" "$file" >/dev/null

  # the dump is zero padded to the allocated size; the image ends with its section headers
  field() { od -An -t "$1" -j "$2" -N "$3" "$file" | tr -d ' '; }
  truncate -s $(($(field u8 40 8) + $(field u2 58 2) * $(field u2 60 2))) "$file"
  sha256sum "$file"
  sleep 2
done
