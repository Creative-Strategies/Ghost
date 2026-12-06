#!/bin/sh
set -eu

# The URL service mixes TypeScript exports and CommonJS. Bun loads the
# original .ts paths, so put the compiled CommonJS there and verify each one.
cd ghost/core/core/server/services/url
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
bunx --bun tsc ./*.ts --outDir "$out" --rootDir . --module commonjs \
    --target es2022 --moduleResolution node --esModuleInterop \
    --skipLibCheck --resolveJsonModule
for source in ./*.ts; do
    compiled="$out/${source%.ts}.js"
    test -s "$compiled"
    cp "$compiled" "$source"
done
cd ../../../..
NODE_ENV=development bun -e 'for (const file of require("node:fs").readdirSync("./core/server/services/url").filter(f => f.endsWith(".ts"))) require("./core/server/services/url/" + file)'
