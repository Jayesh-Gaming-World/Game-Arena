#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLIENT="$ROOT/client"

if [[ ! -d "$CLIENT/node_modules" ]]; then
  npm --prefix "$CLIENT" install
fi

if [[ ! -d "$CLIENT/ios" ]]; then
  cd "$CLIENT"
  npx expo prebuild --platform ios --no-install
fi

if [[ ! -d "$CLIENT/ios" ]]; then
  echo "Expo did not generate the iOS project at client/ios."
  exit 1
fi

echo "Expo iOS project: $CLIENT/ios"
