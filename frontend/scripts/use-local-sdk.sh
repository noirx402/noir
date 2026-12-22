#!/usr/bin/env bash
#
# use-local-sdk.sh — Build ../sdk/agent-sdk and put it in place of the
# @noirx402/agent-sdk that yarn installed from npm.
#
# The app imports SDK 0.4.0 (payment requests, NTAG 424 checks), which is not
# on npm yet, so CI and local checks test against the SDK in this repo.
# EAS builds run it too (the eas-build-post-install script in package.json),
# so release builds ship this SDK without an npm publish.
#
# Run from frontend/ after `yarn install`.
set -euo pipefail
cd "$(dirname "$0")/.."
SDK=../sdk/agent-sdk
DEST=node_modules/@noirx402/agent-sdk

npm ci --prefix "$SDK" --no-audit --no-fund
npm run build --prefix "$SDK"

rm -rf "$DEST"
mkdir -p "$DEST/node_modules/@noble"
cp -R "$SDK/dist" "$DEST/dist"
cp "$SDK/package.json" "$DEST/package.json"
# The SDK's own runtime dependency, resolved from its folder like an npm install would.
cp -R "$SDK/node_modules/@noble/ciphers" "$DEST/node_modules/@noble/ciphers"

echo "Using @noirx402/agent-sdk $(node -p "require('./$DEST/package.json').version") from $SDK"
