#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCAL="$ROOT/.local"
JUPITER="$ROOT/programs/brake/tests/fixtures/jupiter"
PREDICT="$ROOT/programs/brake/tests/fixtures/predict"
PHOENIX_FILES="$ROOT/programs/brake/tests/fixtures/phoenix"

RPC_PORT=${RPC_PORT:-8799}
FAUCET_PORT=${FAUCET_PORT:-9799}
GOSSIP_PORT=${GOSSIP_PORT:-8701}
PORT_RANGE=${PORT_RANGE:-8710-8760}

BRAKE=7rEY6Lo5qDEVtcDjCErAMNgRSTBzVSy5j3Bs9Hc7Dz1A
PERPS=PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu
ORACLE=DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e
PM_AMM=GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y
METADATA=metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
PHOENIX=EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih
EMBER=EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy

# Phoenix and Brake are in the bytecode format mainnet runs now (SBPF v3).
# Validators before release 4 answer every call to them "Program is not deployed".
VALIDATOR=${BRAKE_VALIDATOR:-$HOME/agave-4.4.2/solana-release/bin/solana-test-validator}
[ -x "$VALIDATOR" ] || VALIDATOR=$(command -v solana-test-validator || true)
if [ -z "$VALIDATOR" ]; then
  echo "no solana-test-validator found: install Agave 4.4.2 and set BRAKE_VALIDATOR to its solana-test-validator" >&2
  exit 1
fi
VERSION=$("$VALIDATOR" --version | cut -d" " -f2)
if [ "${VERSION%%.*}" -lt 4 ]; then
  echo "$VALIDATOR is release $VERSION, which cannot run SBPF v3 programs: install Agave 4.4.2 and set BRAKE_VALIDATOR to its solana-test-validator" >&2
  exit 1
fi

for file in "$JUPITER/perps.so" "$JUPITER/manifest.txt" "$PREDICT/pm_amm.so" "$PREDICT/token_metadata.so" "$PHOENIX_FILES/eternal.so" "$PHOENIX_FILES/ember.so" "$PHOENIX_FILES/localnet.json"; do
  if [ ! -f "$file" ]; then
    echo "missing $file: run pnpm fixtures first" >&2
    exit 1
  fi
done

mkdir -p "$LOCAL"
rm -rf "$LOCAL/accounts"
mkdir "$LOCAL/accounts"

if [ ! -f "$LOCAL/keeper.json" ]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile "$LOCAL/keeper.json"
fi

build() {
  local name=$1
  shift
  if ! "$@" > "$LOCAL/$name-build.log" 2>&1; then
    cat "$LOCAL/$name-build.log" >&2
    exit 1
  fi
}

# the chain runs target/deploy/brake.so, the file the tests load
echo "building the program and the price stand-in for the local chain (slow the first time)"
(cd "$ROOT" && build brake anchor build --ignore-keys --no-idl)
build price-stub cargo build-sbf --manifest-path "$ROOT/local/price-stub/Cargo.toml" --sbf-out-dir "$LOCAL/price-stub"

# Writes the copy of the perps program that answers to the local keeper, and
# the fixture accounts as genesis files. Prints the local keeper's address.
KEEPER=$(python3 - "$JUPITER" "$LOCAL" <<'EOF'
import base64, json, sys

fixtures, local = sys.argv[1:3]
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
FIRST_KEEPER = "DFZcDnmEYNUK1khquZzx5dQYiEyjJ3N5STqaDVLZ88ZU"
FIRST_KEEPER_AT = 2417152

def decode(text):
    n = 0
    for c in text:
        n = n * 58 + ALPHABET.index(c)
    return n.to_bytes(32, "big")

def encode(raw):
    n = int.from_bytes(raw, "big")
    text = ""
    while n:
        n, r = divmod(n, 58)
        text = ALPHABET[r] + text
    return "1" * (len(raw) - len(raw.lstrip(b"\0"))) + text

keeper = bytes(json.load(open(f"{local}/keeper.json")))[32:]

program = bytearray(open(f"{fixtures}/perps.so", "rb").read())
span = slice(FIRST_KEEPER_AT, FIRST_KEEPER_AT + 32)
if bytes(program[span]) != decode(FIRST_KEEPER):
    sys.exit("perps.so does not hold the expected keeper key; the fixture has changed")
program[span] = keeper
open(f"{local}/perps-local.so", "wb").write(program)

for line in open(f"{fixtures}/manifest.txt"):
    part = line.split()
    if part[0] != "account":
        continue
    key, owner, lamports = part[1], part[2], int(part[3])
    data = bytearray(open(f"{fixtures}/{key}.bin", "rb").read())
    if key == USDC:
        data[0:4] = (1).to_bytes(4, "little")
        data[4:36] = keeper
    account = {
        "lamports": lamports,
        "data": [base64.b64encode(bytes(data)).decode(), "base64"],
        "owner": owner,
        "executable": False,
        "rentEpoch": 18446744073709551615,
        "space": len(data),
    }
    json.dump({"pubkey": key, "account": account}, open(f"{local}/accounts/{key}.json", "w"))

print(encode(keeper))
EOF
)

cat <<EOF

Brake local chain. This is a copy for development, not mainnet.
  - Jupiter Perps is the mainnet binary with its first keeper key replaced
    by the local key $KEEPER
  - prices are written by hand through a stand-in program at the oracle address
  - USDC is the mainnet mint account with the local key as its mint authority
  - the prediction market and token metadata programs are unmodified dumps
  - Phoenix and Ember are unmodified dumps; the keeper builds an exchange on
    them from Phoenix's published test setup, signed by that file's test keys
  - Brake is the build in target/deploy, the one the tests run

RPC        http://127.0.0.1:$RPC_PORT
ledger     $LOCAL/ledger
validator  $VALIDATOR ($VERSION)

EOF

exec "$VALIDATOR" --reset --quiet \
  --ledger "$LOCAL/ledger" \
  --mint "$KEEPER" \
  --rpc-port "$RPC_PORT" \
  --faucet-port "$FAUCET_PORT" \
  --gossip-port "$GOSSIP_PORT" \
  --dynamic-port-range "$PORT_RANGE" \
  --account-dir "$LOCAL/accounts" \
  --bpf-program "$BRAKE" "$ROOT/target/deploy/brake.so" \
  --bpf-program "$PERPS" "$LOCAL/perps-local.so" \
  --bpf-program "$ORACLE" "$LOCAL/price-stub/price_stub.so" \
  --bpf-program "$PM_AMM" "$PREDICT/pm_amm.so" \
  --bpf-program "$METADATA" "$PREDICT/token_metadata.so" \
  --bpf-program "$PHOENIX" "$PHOENIX_FILES/eternal.so" \
  --bpf-program "$EMBER" "$PHOENIX_FILES/ember.so"
