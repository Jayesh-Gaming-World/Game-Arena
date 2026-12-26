// Run against a disposable local preview with Playwright installed as for lobby-smoke.mjs.
// Each page has an independent browser context so the guest identities cannot collide.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const site = new URL(process.argv[2]);
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(site.hostname) &&
    site.protocol === "http:",
);
assert.ok(
  site.port && site.port !== "8000",
  "Use a separate test server and database.",
);
const engines = createRequire(import.meta.url)("playwright");
const engine = process.env.ARENA_TEST_ENGINE ?? "chromium";
assert.ok(["chromium", "firefox", "webkit"].includes(engine));
const browser = await engines[engine].launch();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const failures = [];
async function player(width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => failures.push(error.name));
  page.on("response", (res) => {
    if (res.status() >= 500) failures.push(res.status());
  });
  await page.addInitScript(() => {
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("mini-basketball-name", "ArenaTester");
  });
  await page.goto(site.href, { waitUntil: "domcontentloaded" });
  await page.locator("#arena-tile-pool-masters").click();
  await button(page, "Find opponent").click();
  return page;
}
async function inReach(page, name) {
  const control = button(page, name);
  await control.waitFor();
  const visible = await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.left >= -1 &&
      r.top >= -1 &&
      r.right <= innerWidth + 1 &&
      r.bottom <= innerHeight + 1 &&
      el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      )
    );
  });
  assert.ok(
    visible,
    name + " is clipped or covered at " + JSON.stringify(page.viewportSize()),
  );
}

try {
  const [a, b] = await Promise.all([player(844, 390), player(390, 844)]);
  const accept = (p) => button(p, "Join Pool Masters");
  await Promise.all([accept(a).waitFor(), accept(b).waitFor()]);
  await accept(a).click();
  await a.getByText("Confirming…", { exact: true }).first().waitFor();
  await accept(b).click();
  await Promise.all([inReach(a, "Shoot"), button(b, "Rival aiming").waitFor()]);
  for (const page of [a, b]) {
    await inReach(page, "Leave");
    await button(page, "Maximize").click();
    await inReach(page, "Minimize");
    await inReach(page, "Leave");
    await button(page, "Minimize").click();
  }
  await button(a, "Shoot").click();
  await Promise.all([
    button(a, "Shoot").waitFor({ state: "hidden" }),
    button(b, "Rival aiming").waitFor({ state: "hidden" }),
  ]);
  await button(b, "Shoot").click();
  await a
    .getByText(/Shot in motion/)
    .first()
    .waitFor();
  await button(b, "Leave").click();
  await button(b, "Leave duel").click();
  await button(a, "Match setup").waitFor();
  assert.deepEqual(failures, []);
  console.log(
    "Passed two-window Pool Masters, turn exchange, fullscreen, controls and leave.",
  );
} finally {
  await browser.close();
}
