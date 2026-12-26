import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const expo = JSON.parse(read("client/app.json")).expo;

test("the package, lockfile and Expo project agree on Game Arena", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.name, "game-arena");
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(expo.slug, pkg.name);
  assert.equal(expo.name, "Game Arena");
  assert.equal(expo.web.name, expo.name);
});

test("the renamed native projects keep the installed app IDs and sign-in scheme", () => {
  const id = "com.minibasketball.game";
  assert.equal(expo.ios.bundleIdentifier, id);
  assert.equal(expo.android.package, id);
  assert.equal(expo.scheme, "minibasketball");
  assert.ok(read("client/android/app/build.gradle").includes("applicationId '" + id + "'"));
  assert.match(read("client/android/settings.gradle"), /rootProject\.name = 'Game-Arena'/);
  const ios = "client/ios/";
  const project = ios + "GameArena.xcodeproj/";
  const scheme = read(project + "xcshareddata/xcschemes/GameArena.xcscheme");
  assert.ok(scheme.includes('ReferencedContainer = "container:GameArena.xcodeproj"'));
  assert.ok(scheme.includes('BuildableName = "GameArena.app"'));
  assert.ok(read(project + "project.pbxproj").includes('PRODUCT_BUNDLE_IDENTIFIER = "' + id + '"'));
  assert.ok(read(ios + "GameArena/Info.plist").includes("<string>Game Arena</string>"));
  assert.match(read(ios + "Podfile"), /target 'GameArena' do/);
  const pods = JSON.parse(read(ios + "Podfile.properties.json"));
  assert.equal(JSON.parse(pods["expo.inlineModules.xcodeProjectTargets"]).mainTarget, "GameArena");
});

test("native callback handlers match the sign-in redirect and retain the iOS bundle scheme", () => {
  const auth = read("client/src/auth.ts");
  assert.ok(auth.includes(`makeRedirectUri({ scheme: "${expo.scheme}" })`));
  const plist = read("client/ios/GameArena/Info.plist");
  const schemes = plist.match(/<key>CFBundleURLSchemes<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1];
  for (const value of [expo.scheme, expo.ios.bundleIdentifier]) {
    assert.ok(schemes?.includes(`<string>${value}</string>`), `Missing iOS scheme ${value}`);
  }

  const manifest = read("client/android/app/src/main/AndroidManifest.xml");
  const activity = manifest.match(/<activity [^>]*android:name="\.MainActivity"[^>]*>([\s\S]*?)<\/activity>/)?.[1];
  const filters = activity?.match(/<intent-filter>[\s\S]*?<\/intent-filter>/g);
  const callback = filters?.find(filter => filter.includes(`android:scheme="${expo.scheme}"`));
  assert.ok(callback, "Register the sign-in callback on MainActivity");
  for (const value of ["action.VIEW", "category.DEFAULT", "category.BROWSABLE"]) {
    assert.ok(callback.includes(`android:name="android.intent.${value}"`));
  }
});

test("iOS builds select the renamed workspace after pod install, otherwise the project", {
  skip: process.platform === "win32",
}, t => {
  const root = mkdtempSync(join(tmpdir(), "arena ios "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tools = join(root, "tools");
  const ios = join(root, "client", "ios");
  mkdirSync(tools);
  for (const path of ["GameArena.xcodeproj", "Old.xcworkspace", "AStale.xcodeproj"]) {
    mkdirSync(join(ios, path), { recursive: true });
  }
  writeFileSync(join(tools, "build-ios.sh"), read("tools/build-ios.sh"));
  const stub = (file, body) => writeFileSync(join(tools, file), "#!/bin/bash\n" + body, { mode: 0o755 });
  stub("package-ios.sh", "exit 0");
  stub("pod", '[[ "$1" == install ]] && mkdir GameArena.xcworkspace');
  stub("xcodebuild", 'echo "$@"');
  const build = () => execFileSync("bash", [join(tools, "build-ios.sh")], {
    env: { PATH: tools + ":" + process.env.PATH }, encoding: "utf8",
  });
  assert.match(build(), /^-project GameArena\.xcodeproj -scheme GameArena /);
  writeFileSync(join(ios, "Podfile"), "");
  assert.match(build(), /^-workspace GameArena\.xcworkspace -scheme GameArena /);
});
