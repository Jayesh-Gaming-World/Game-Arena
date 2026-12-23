#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/tools/package-ios.sh"

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "xcodebuild is required to compile the iOS app. Run this script on macOS with Xcode installed."
  exit 1
fi

cd "$ROOT/ios/App"
if [[ -f Podfile ]]; then
  pod install
fi

if [[ -d App.xcworkspace ]]; then
  xcodebuild \
    -workspace App.xcworkspace \
    -scheme App \
    -sdk iphonesimulator \
    -configuration Debug \
    -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO \
    build
else
  xcodebuild \
    -project App.xcodeproj \
    -scheme App \
    -sdk iphonesimulator \
    -configuration Debug \
    -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO \
    build
fi
