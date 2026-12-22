#!/usr/bin/env bash
# Build, pack and check the publishable @centrava/stellar tarball (P3-T10). Publishes nothing.
#
#   pnpm --filter @centrava/stellar pack:publish      (or `pnpm stellar:pack` from the root)
#
# 1. tsdown → publish/dist (see tsdown.config.ts); writes publish/package.json and README.md
# 2. `pnpm pack` → publish/centrava-stellar-<version>.tgz
# 3. checks the tarball: only expected files, a clean manifest (no workspace or private
#    dependencies), then installs it into an empty project with npm (scripts disabled), runs a
#    smoke test with golden values and type-checks a consumer file against its declarations
set -euo pipefail

cd "$(dirname "$0")/.."
pkg_dir="$(pwd)"
out="$pkg_dir/publish"

echo "== build (tsdown)"
rm -rf "$out"
pnpm exec tsdown --log-level warn
node scripts/write-publish-manifest.ts "$out"
cp README.npm.md "$out/README.md"

echo "== pack"
(cd "$out" && pnpm pack --pack-destination "$out" >/dev/null)
tarball="$(ls "$out"/centrava-stellar-*.tgz)"
echo "$tarball ($(du -h "$tarball" | cut -f1))"

echo "== check contents"
tar -tzf "$tarball" | sort >"$out/contents.txt"
unexpected="$(grep -vE '^package/(package\.json|README\.md|dist/.+\.(mjs|d\.mts|mjs\.map|d\.mts\.map))$' "$out/contents.txt" || true)"
if [ -n "$unexpected" ]; then echo "error: unexpected files in the tarball:" >&2; echo "$unexpected" >&2; exit 1; fi
for required in package/package.json package/README.md package/dist/index.mjs package/dist/index.d.mts \
  package/dist/testing/index.mjs package/dist/testing/index.d.mts; do
  grep -qx "$required" "$out/contents.txt" || { echo "error: $required missing from the tarball" >&2; exit 1; }
done
# Publishing stays blocked until the licence is decided (ADR-0013): see write-publish-manifest.ts.
tar -xzOf "$tarball" package/package.json | grep -q '"private": true' || {
  echo "error: the packed manifest lost its \"private\" safety latch" >&2; exit 1
}
unpacked="$out/unpacked"
mkdir -p "$unpacked" && tar -xzf "$tarball" -C "$unpacked"
# Code, declarations and manifest only: the source maps embed the original sources, which do import
# @centrava/core.
leaks="$(grep -rlE '@centrava/(core|config|db)|workspace:' --include='*.mjs' --include='*.d.mts' --include=package.json \
  "$unpacked/package" || true)"
if [ -n "$leaks" ]; then
  echo "error: these files reference a private @centrava/* package or workspace:" >&2; echo "$leaks" >&2; exit 1
fi
echo "$(wc -l <"$out/contents.txt") files, all expected"

echo "== install into an empty project and smoke test"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp scripts/package-smoke/smoke.ts scripts/package-smoke/smoke.mjs "$work/"
(
  cd "$work"
  printf '{ "name": "smoke", "private": true, "type": "module" }\n' >package.json
  npm install --no-audit --no-fund --ignore-scripts --loglevel=error "$tarball" >/dev/null
  node smoke.mjs
  printf '{ "compilerOptions": { "strict": true, "module": "nodenext", "moduleResolution": "nodenext", "target": "es2023", "noEmit": true, "skipLibCheck": false, "types": [] }, "files": ["smoke.ts"] }\n' >tsconfig.json
  "$pkg_dir/node_modules/.bin/tsc" -p tsconfig.json
  echo "types: a consumer file type-checks against the published declarations"
)
echo "ok: $tarball is ready to publish (publishing itself is a separate, manual step)"
