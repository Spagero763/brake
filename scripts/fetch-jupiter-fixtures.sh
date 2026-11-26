#!/usr/bin/env bash
set -euo pipefail

RPC=${RPC:-https://api.mainnet-beta.solana.com}
OUT="$(cd "$(dirname "$0")/.." && pwd)/programs/brake/tests/fixtures/jupiter"
mkdir -p "$OUT"

program=PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu
accounts=(
  H4ND9aYttUVLFmNypZqLjZ52FYiGvdEB45GmwNoKEjTj
  5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq
  7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz
  G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa
  BUvduFTd2sWFagCunBPLupG8fBTJqweLw9DuhruNFSCm
  WzWUoCmtVv7eqAbU3BfKPU3fhLP6CXR8NCJH78UK9VS
  FYq2BWQ1V5P1WFBqr3qB2Kb5yHVvSv7upzKodgQE5zXh
  6Jp2xZUTWdDD2ZyUPRzeMdc6AFQ5K3pFgZxk2EijfjnM
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
)

solana program dump -u "$RPC" "$program" "$OUT/perps.so" >/dev/null

# the dump is zero padded to the allocated size; the image ends with its section headers
field() { od -An -t "$1" -j "$2" -N "$3" "$OUT/perps.so" | tr -d ' '; }
truncate -s $(($(field u8 40 8) + $(field u2 58 2) * $(field u2 60 2))) "$OUT/perps.so"
sha256sum "$OUT/perps.so"

# the tests are recorded against the committed snapshot, so it is kept unless asked for
if [[ -f "$OUT/manifest.txt" && -z "${ACCOUNTS:-}" ]]; then
  echo "account snapshot kept; run with ACCOUNTS=1 to fetch today's state"
  exit 0
fi
sleep 2

: > "$OUT/manifest.txt"

for a in "${accounts[@]}"; do
  info=$(solana account -u "$RPC" "$a" -o "$OUT/$a.bin" 2>&1 || true)
  if echo "$info" | grep -q "Owner:"; then
    owner=$(echo "$info" | awk '/^Owner:/ {print $2}')
    lamports=$(solana balance -u "$RPC" --lamports "$a" | awk '{print $1}')
    echo "account $a $owner $lamports" >> "$OUT/manifest.txt"
  else
    echo "missing $a" >> "$OUT/manifest.txt"
  fi
  sleep 2
done

sleep 20
bt=$(solana block-time -u "$RPC")
slot=$(echo "$bt" | awk '/^Block:/ {print $2}')
time=$(date -d "$(echo "$bt" | awk '/^Date:/ {print $2}')" +%s)
echo "clock $slot $time" >> "$OUT/manifest.txt"
cat "$OUT/manifest.txt"
