#!/usr/bin/env bash
# Packs @centrava/sdk and checks the tarball as a customer gets it (P9-T01). Publishes nothing.
#
#   pnpm sdk:pack
#
# Only expected files, no dependencies, then installed into an empty project with npm (scripts
# disabled): run with `import` and `require`, and type-checked with and without the DOM types.
set -euo pipefail

cd "$(dirname "$0")/.."
pkg_dir="$(pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "== build and pack"
pnpm clean
pnpm build
pnpm pack --pack-destination "$work" >/dev/null
tarball="$(ls "$work"/centrava-sdk-*.tgz)"
echo "$(basename "$tarball") ($(du -h "$tarball" | cut -f1))"

echo "== check contents"
tar -tzf "$tarball" | sort >"$work/contents.txt"
unexpected="$(grep -vE '^package/(package\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md|dist/.+\.(js|d\.ts|js\.map))$' "$work/contents.txt" || true)"
if [ -n "$unexpected" ] || grep -q '\.test\.' "$work/contents.txt"; then
  echo "error: unexpected files in the tarball:" >&2; echo "$unexpected" >&2; exit 1
fi
for required in README.md LICENSE THIRD_PARTY_NOTICES.md dist/index.js dist/index.d.ts dist/api.js dist/api.d.ts \
  dist/webhooks.js dist/webhooks.d.ts; do
  grep -qx "package/$required" "$work/contents.txt" || { echo "error: $required is missing" >&2; exit 1; }
done
tar -xzOf "$tarball" package/package.json >"$work/manifest.json"
node -e '
  const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (m.license !== "Apache-2.0" || m.private === true) throw new Error("wrong licence, or marked private");
  if (m.dependencies || m.peerDependencies) throw new Error("the SDK must have no dependencies");
' "$work/manifest.json"
echo "$(wc -l <"$work/contents.txt") files, all expected; no dependencies"

echo "== install into an empty project"
mkdir "$work/project"
cp scripts/package-smoke/* "$work/project/"
cd "$work/project"
printf '{ "name": "smoke", "private": true, "type": "module" }\n' >package.json
npm install --no-audit --no-fund --ignore-scripts --offline --loglevel=error "$tarball" >/dev/null
node smoke.mjs
node require.cjs
# Node types without the DOM, as on a server; then the DOM without Node types.
for setup in '"lib": ["es2023"], "types": ["node"], "typeRoots": ["'"$pkg_dir"'/node_modules/@types"], "exactOptionalPropertyTypes": true' \
  '"lib": ["es2023", "dom", "dom.iterable"], "types": []'; do
  printf '{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "es2023", "noEmit": true, "skipLibCheck": false, %s }, "files": ["consumer.ts"] }\n' "$setup" >tsconfig.json
  "$pkg_dir/node_modules/.bin/tsc" -p tsconfig.json
done
echo "types: a consumer type-checks against the published declarations"
echo "ok: ready to publish (publishing is a separate, manual step)"
