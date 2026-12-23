#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/tools/package-ios.sh"

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "xcodebuild is required to compile the iOS app. Run this script on macOS with Xcode installed."
  echo "On a Mac, you can also run: cd client && npm run ios"
  exit 1
fi

cd "$ROOT/client/ios"
if [[ -f Podfile ]]; then
  pod install
fi

if [[ -d *.xcworkspace ]]; then
  WORKSPACE="$(ls -d *.xcworkspace | head -n 1)"
  xcodebuild \
    -workspace "$WORKSPACE" \
    -scheme "$(basename "$WORKSPACE" .xcworkspace)" \
    -sdk iphonesimulator \
    -configuration Debug \
    -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO \
    build
else
  PROJECT="$(ls -d *.xcodeproj | head -n 1)"
  xcodebuild \
    -project "$PROJECT" \
    -scheme "$(basename "$PROJECT" .xcodeproj)" \
    -sdk iphonesimulator \
    -configuration Debug \
    -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO \
    build
fi
