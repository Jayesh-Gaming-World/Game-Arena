import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
