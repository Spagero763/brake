#!/usr/bin/env bash
set -euo pipefail

RPC=${RPC:-https://api.mainnet-beta.solana.com}
OUT="$(cd "$(dirname "$0")/.." && pwd)/programs/brake/tests/fixtures/phoenix"
mkdir -p "$OUT"

# the perps engine, and the program that wraps USDC into the token it takes as collateral
programs=(
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih eternal"
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy ember"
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

# The exchange the tests trade on is not a copy of mainnet. It is built fresh under these binaries
# by replaying the setup instructions Phoenix publishes for local testing, and the tests are
# recorded against the committed copy of that file, so it is kept unless asked for.
commit=eb1f1f85bcfc76ea8e23e617ab2de42f23168e3a
setup=https://raw.githubusercontent.com/Ellipsis-Labs/rise-public/$commit/rust/litesvm-test/test-fixtures/default-localnet.json
if [[ ! -f "$OUT/localnet.json" || -n "${SETUP:-}" ]]; then
  curl -fsSL "$setup" -o "$OUT/localnet.json"
fi
echo "20c1b873dae14b356ec0adf61ebf409f96e4a2948125ebf32a19c1347605f21f  $OUT/localnet.json" | sha256sum -c -

# mainnet's global config, read for its native SOL collateral settings only
config=2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ
if [[ ! -f "$OUT/global_config.bin" || -n "${ACCOUNTS:-}" ]]; then
  solana account -u "$RPC" "$config" -o "$OUT/global_config.bin" >/dev/null
fi
sha256sum "$OUT/global_config.bin"
