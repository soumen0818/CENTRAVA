#!/usr/bin/env bash
# Build, test and lint the Soroban contracts in contracts/ (P3-T07).
#
#   scripts/contracts.sh build   release Wasm in contracts/target/wasm32v1-none/release/
#   scripts/contracts.sh test    builds the upgrade-test fixture, then runs the unit and property tests
#   scripts/contracts.sh lint    rustfmt check + clippy (pedantic, warnings are errors)
#   scripts/contracts.sh verify  two clean builds (the second from a copy of the source at another
#                                path) must give the same Wasm, equal to the committed hash
#   scripts/contracts.sh update-hash   write the release build's hash to the committed hash file
#   scripts/contracts.sh all     lint, build, test, verify (what CI runs)
#
# Needs the Rust toolchain pinned in contracts/rust-toolchain.toml and stellar-cli >= 30.0.1
# (soroban-sdk 30 refuses to build Wasm with plain cargo), and a C compiler: Rust links with `cc`.
set -euo pipefail

cd "$(dirname "$0")/../contracts"

WASM=target/wasm32v1-none/release/centrava_vault.wasm
# The published fingerprint of the release Wasm built from this commit (sha256sum format). CI fails
# when a code change is committed without updating it: `scripts/contracts.sh update-hash`.
HASH_FILE=centrava-vault/centrava_vault.wasm.sha256

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "error: $1 not found on PATH ($2)" >&2; exit 1; }
}

# Checked first: without `cc` the build fails after a minute with "linker `cc` not found".
need_tools() {
  need cargo "install Rust from https://rustup.rs, then open a new terminal"
  need cc "install a C compiler; Ubuntu or Debian: sudo apt install build-essential, macOS: xcode-select --install"
  need stellar "install stellar-cli >= 30.0.1 from https://github.com/stellar/stellar-cli/releases"
}

build() {
  need_tools
  stellar contract build --package centrava-vault --locked
}

test_contracts() {
  need_tools
  # The upgrade test installs a second Wasm (VERSION = 2). It is built in its own target directory
  # so it can never overwrite the release Wasm.
  CARGO_TARGET_DIR=target/fixture-build stellar contract build --package centrava-vault --locked \
    --features upgrade-test-fixture --out-dir target/upgrade-test-fixture
  cargo test --locked
}

hash_of() { sha256sum "$1" | cut -d' ' -f1; }

committed_hash() { cut -d' ' -f1 "$HASH_FILE"; }

update_hash() {
  build
  echo "$(hash_of "$WASM")  centrava_vault.wasm" >"$HASH_FILE"
  echo "wrote $HASH_FILE: $(committed_hash)"
}

# Reproducibility (P3-T08): same source + pinned Rust, soroban-sdk and stellar-cli → same bytes.
verify() {
  need_tools
  local work a b
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' RETURN
  # Build 1: fresh target directory inside the repository.
  rm -rf target/repro
  CARGO_TARGET_DIR=target/repro stellar contract build --package centrava-vault --locked --out-dir "$work/a" >/dev/null
  # Build 2: a copy of the sources at a different absolute path, with its own fresh target.
  mkdir -p "$work/elsewhere/contracts"
  cp -R Cargo.toml Cargo.lock rust-toolchain.toml rustfmt.toml centrava-vault "$work/elsewhere/contracts/"
  (cd "$work/elsewhere/contracts" && stellar contract build --package centrava-vault --locked --out-dir "$work/b" >/dev/null)
  a="$(hash_of "$work/a/centrava_vault.wasm")"
  b="$(hash_of "$work/b/centrava_vault.wasm")"
  echo "build 1:   $a"
  echo "build 2:   $b"
  echo "committed: $(committed_hash)"
  if [ "$a" != "$b" ]; then echo "error: two clean builds differ: the build is not reproducible" >&2; return 1; fi
  if [ "$a" != "$(committed_hash)" ]; then
    echo "error: the build does not match $HASH_FILE; run scripts/contracts.sh update-hash and commit it" >&2
    return 1
  fi
  echo "reproducible: both clean builds match the committed hash"
}

lint() {
  cargo fmt --all --check
  cargo clippy --all-targets --locked -- -D warnings
}

case "${1:-}" in
  build) build ;;
  test) test_contracts ;;
  lint) lint ;;
  verify) verify ;;
  update-hash) update_hash ;;
  all) lint; build; test_contracts; verify ;;
  *) echo "usage: $0 build|test|lint|verify|update-hash|all" >&2; exit 2 ;;
esac
