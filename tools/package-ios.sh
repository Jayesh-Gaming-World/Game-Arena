#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [[ ! -d node_modules/@capacitor/cli ]]; then
  npm install
fi
node tools/package-ios.mjs
npx cap sync ios
echo "iOS web assets synced. Open ios/App/App.xcodeproj on macOS."
