#!/usr/bin/env bash
# Build, test and lint the Soroban contracts in contracts/ (P3-T07).
#
#   scripts/contracts.sh build   release Wasm in contracts/target/wasm32v1-none/release/
#   scripts/contracts.sh test    builds the upgrade-test fixture, then runs the unit and property tests
#   scripts/contracts.sh lint    rustfmt check + clippy (pedantic, warnings are errors)
#   scripts/contracts.sh all     lint, build, test (what CI runs)
#
# Needs the Rust toolchain pinned in contracts/rust-toolchain.toml and stellar-cli >= 30.0.1
# (soroban-sdk 30 refuses to build Wasm with plain cargo).
set -euo pipefail

cd "$(dirname "$0")/../contracts"

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "error: $1 not found on PATH ($2)" >&2; exit 1; }
}

build() {
  need stellar "install stellar-cli >= 30.0.1"
  stellar contract build --package centrava-vault --locked
}

test_contracts() {
  need stellar "install stellar-cli >= 30.0.1"
  # The upgrade test installs a second Wasm (VERSION = 2). It is built in its own target directory
  # so it can never overwrite the release Wasm.
  CARGO_TARGET_DIR=target/fixture-build stellar contract build --package centrava-vault --locked \
    --features upgrade-test-fixture --out-dir target/upgrade-test-fixture
  cargo test --locked
}

lint() {
  cargo fmt --all --check
  cargo clippy --all-targets --locked -- -D warnings
}

case "${1:-}" in
  build) build ;;
  test) test_contracts ;;
  lint) lint ;;
  all) lint; build; test_contracts ;;
  *) echo "usage: $0 build|test|lint|all" >&2; exit 2 ;;
esac
