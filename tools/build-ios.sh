#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "xcodebuild is required. Run this script on macOS with Xcode installed."
  exit 1
fi

cd "$ROOT/ios/Engine"
swift test

cd "$ROOT"
xcodebuild \
  -project ios/MiniBasketball.xcodeproj \
  -scheme MiniBasketball \
  -sdk iphonesimulator \
  -configuration Debug \
  -destination "generic/platform=iOS Simulator" \
  CODE_SIGNING_ALLOWED=NO \
  build
