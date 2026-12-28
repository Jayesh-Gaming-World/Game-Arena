// Play the exported Arena campaigns end-to-end with a synthetic guest and intercepted APIs.
// These explicit routes exercise the real controls (not injected model state).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { gameCatalog } from "./game-catalog-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = resolve(import.meta.dirname, "../web");
const build = JSON.parse(readFileSync(resolve(web, "build-info.json"), "utf8"));
const site = "https://arena.test";

const games = [
  {slug:"sunken-signal",stage:"#sunken-signal-stage"},
  {slug:"ember-circuit",stage:"#ember-circuit-stage"},
  {slug:"skybound-courier",stage:"#skybound-stage"},
  {slug:"echoes-archive",stage:"#archive-evidence"},
];

const statuses = Object.fromEntries(games.map(({ slug }) => [slug, "active"]));
const views = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true, layoutOnly:true },
];
const only = process.env.STORY_VIEWS?.split(",");
const browser = await chromium.launch();
async function routeRequest(route, catalog) {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== site) return route.abort();
  const path = url.pathname;
  if (path === "/health") return route.fulfill({ json: { status: "ok" } });
  if (path === "/api/version") return route.fulfill({ json: build });
  if (path === "/api/games/status") return route.fulfill({ json: gameCatalog(catalog), headers: { "Cache-Control": "no-store" } });
  if (path === "/api/me") return route.fulfill({ status: 401, json: {} });
  if (path === "/api/wallet/boosts") return route.fulfill({ json: { catalog: {} } });
  if (path.startsWith("/api/wallet")) return route.fulfill({ json: { balance: 500, badges: [], newly_earned: [], newly_completed: [], challenges: [], history: [] } });
  if (path.startsWith("/api/")) return route.fulfill({ json: {} });
  const file = resolve(web, path === "/" ? "index.html" : "." + decodeURIComponent(path));
  if (!file.startsWith(web + sep) || request.method() !== "GET") return route.abort();
  return route.fulfill({ path: file }).catch(() => route.abort().catch(() => {}));
}

const overlaps = (a,b) => a.x < b.x+b.width-1 && b.x < a.x+a.width-1
  && a.y < b.y+b.height-1 && b.y < a.y+a.height-1;

async function exercise({ name, viewport, touch, layoutOnly }) {
  const context = await browser.newContext({
    viewport, hasTouch: touch, isMobile: touch, serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const errors = [];
  let catalog = {};
  let step = "archived titles hidden";
  page.on("pageerror", error => errors.push(error.message));
  await context.routeWebSocket("**/*", ws => ws.close());
  await page.route("**/*", route => routeRequest(route, catalog));
  await page.addInitScript(quality => {
    localStorage.setItem("mini-basketball-name", "StoryTester");
    localStorage.setItem("arena-continue-as-guest", "1");
    localStorage.setItem("mini-basketball-cookie-choice", "declined");
    localStorage.setItem("arena_graphics_quality", quality);
    // Fixed synthetic guest identity, not an existing account; preserves ownership across reloads.
    localStorage.setItem("arena-guest-id", "af4da7e5-db1f-4a83-9c11-23f1be829100");
  }, touch ? "low" : "medium");
  const press = target => touch ? target.tap() : target.click();
  const named = label => page.getByRole("button", { name: label, exact: true });
  const text = value => page.getByText(value, { exact: true });
  const tile = slug => page.locator("#arena-tile-" + slug);
  const frame = slug => page.locator("#story-" + slug);
  const client=touch?await context.newCDPSession(page):null;
  const control=(game,id)=>page.locator(game.stage+"-control-"+id);
  const complete=()=>text("Chapter complete").waitFor({timeout:90000});
  async function numberAt(id,condition){
    await page.waitForFunction(({id,condition})=>{
      const n=Number.parseFloat(document.getElementById(id)?.textContent??"");
      return Number.isFinite(n)&&(condition.op==="gte"?n>=condition.value:n<=condition.value);
    },{id,condition},{timeout:90000});
  }
  // Send actual held keyboard events or real Chromium touch contacts. Two simultaneous
  // fingers exercise pointer capture and release without injecting game state.
  async function hold(game,ids,keys,until){
    if(touch){
      const touchPoints=[];
      for(const [i,id] of ids.entries()){
        const target=control(game,id);await target.scrollIntoViewIfNeeded();
        const b=await target.boundingBox();assert(b,"missing touch control "+id);
        touchPoints.push({x:b.x+b.width/2,y:b.y+b.height/2,id:i+1});
      }
      await client.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints});
      try{await until();}finally{await client.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});}
    }else{
      // The stage may have been opened by a focused button. Aim at the scene so
      // key events are reserved for gameplay rather than an interactive control.
      const canvas=page.locator(game.stage+"-viewport canvas");
      await canvas.scrollIntoViewIfNeeded();await canvas.click({position:{x:15,y:Math.max(5,(await canvas.boundingBox()).height-10)}});
      for(const key of keys)await page.keyboard.down(key);
      try{await until();}finally{for(const key of [...keys].reverse())await page.keyboard.up(key);}
    }
  }
  async function pulse(game,id,key,condition){
    await hold(game,[id],[key],condition);
  }

  async function openGame(game) {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await tile(game.slug).waitFor();
    await press(tile(game.slug));
    await frame(game.slug).waitFor();
    await page.locator("#game-loading").waitFor({ state: "hidden" });
  }

  // Vertical scrolling is supported and expected. Check each gameplay control has
  // a touch-sized hitbox, stays within the horizontally visible playfield, does
  // not overlap another control, and is reachable after legitimate scrolling.
  async function checkStage(game) {
    const stage = page.locator(game.stage);
    await stage.waitFor();
    const stageBox = await stage.boundingBox();
    assert(stageBox && stageBox.width > 100 && stageBox.height > 100, "gameplay area collapsed");
    assert(stageBox.x >= -1 && stageBox.x + stageBox.width <= viewport.width + 1, "playfield horizontally clipped");
    const canvas=page.locator(game.stage+"-viewport canvas");
    await canvas.waitFor({state:"visible"});
    // A visible canvas initially has the browser's default 300×150 size.
    // Wait for WebGL to size it before measuring. Flight controls stay
    // disabled by design until the pilot launches the aircraft.
    await page.waitForFunction(selector => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect && rect.width > 100 && rect.height > 150;
    }, game.stage + "-viewport canvas");
    if (game.slug !== "skybound-courier") {
      await stage.locator('[id*="-control-"]:enabled').first().waitFor();
    }
    const scene=await canvas.boundingBox();assert(scene&&scene.width>100&&scene.height>150,"3D canvas collapsed");
    const buttons = await stage.locator('[id*="-control-"]').all();
    assert(buttons.length >= 3, "missing gameplay controls");
    const boxes = [];
    for (const button of buttons) {
      const box = await button.boundingBox();
      assert(box && box.width >= 43 && box.height >= 43, "control is hidden or too small");
      assert(box.x >= stageBox.x - 1 && box.x + box.width <= stageBox.x + stageBox.width + 1, "control overflows the stage");
      assert(boxes.every(previous => !overlaps(box, previous)), "game controls overlap");
      boxes.push(box);
    }
    // The complete path ahead exercises targeting for every required input.
    // Also verify that one currently enabled control really receives pointer input at its center.
    for (const button of buttons) {
      if (!await button.isEnabled()) continue;
      await button.scrollIntoViewIfNeeded();
      assert(await button.evaluate(node => {
        const r = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
      }), "game control covered");
      break;
    }
  }

  try {
    await page.goto(site, { waitUntil: "domcontentloaded" });
    await tile("basketball").waitFor();
    for (const game of games) assert.equal(await tile(game.slug).count(), 0, "archived campaign leaked into lobby");
    catalog = statuses;
    for (const game of games) {
      step = game.slug + " opens from the active lobby";
      await openGame(game);
      await named("Start story").waitFor();
      const second = frame(game.slug).getByRole("button", { name: /^Chapter 2:.*\(locked\)$/ });
      assert(await second.isDisabled(), "future chapter must be locked");
      await press(named("Start story"));
      await text("CHAPTER 1 / 5").waitFor();
      await checkStage(game);
      await page.locator(game.stage+"-viewport").screenshot({ path: `story-${name}-${game.slug}-first.png`, animations: "disabled" });
      if(layoutOnly){
        await named("Chapter map").scrollIntoViewIfNeeded();
        await press(named("Chapter map"));
        await named("Start story").waitFor();
        continue;
      }
      step = game.slug+" real-time first chapter";
      if(game.slug==="sunken-signal"){
        // Straight beginner dive; collect beacon and extract through physical motion.
        await hold(game,["forward"],["w"],complete);
      }else if(game.slug==="ember-circuit"){
        // Hold W only until HUD near repair, then interact. Use visual HUD rather
        // than assuming wall-clock equals simulation time on software WebGL.
        await hold(game,["forward"],["w"],()=>page.getByText("Hold Repair / E beside the power station.",{exact:true}).waitFor());
        await hold(game,["repair"],["e"],complete);
      }else if(game.slug==="skybound-courier"){
        assert.equal((await page.locator("#skybound-distance").innerText()).trim(),"0 m");
        await press(named("Launch flight"));
        await numberAt("skybound-distance",{op:"gte",value:20});
        await press(named("Pause flight"));
        const paused=(await page.locator("#skybound-distance").innerText()).trim();
        await page.waitForTimeout(350);
        assert.equal((await page.locator("#skybound-distance").innerText()).trim(),paused,"flight advanced while paused");
        await press(named("Resume flight"));
        await numberAt("skybound-distance",{op:"gte",value:275});
        assert.equal((await page.locator("#skybound-checkpoints").innerText()).trim(),"4 / 4");
        await hold(game,["land"],["l"],complete);
      }else{
        for(const [i,clue] of ["Bell","Ink","Letter"].entries()){
          await hold(game,["forward"],["w"],()=>page.getByText("INSPECT · "+clue,{exact:true}).waitFor());
          await pulse(game,"inspect","e",()=>page.getByText("EVIDENCE "+(i+1)+"/3",{exact:true}).waitFor());
          // Wait for the next target rather than retaining a held inspect action.
          await page.waitForTimeout(120);
        }
        await hold(game,["forward"],["w"],()=>page.getByText(/Chronicle terminal · [012] m/).waitFor());
        await pulse(game,"inspect","e",complete);
      }
      await text("1 of 5 chapters completed").waitFor();
      await page.screenshot({path:`story-${name}-${game.slug}-complete.png`,animations:"disabled"});
      step = game.slug+" checkpoint survives fresh navigation";
      await openGame(game);
      await text("1 of 5 chapters completed").waitFor();
      await named("Continue story").waitFor();
      await press(named("Continue story"));
      await text("CHAPTER 2 / 5").waitFor();
      await checkStage(game);
      await page.locator(game.stage+"-viewport").screenshot({path:`story-${name}-${game.slug}-chapter2.png`,animations:"disabled"});
      await press(named("Restart chapter"));
      await checkStage(game);
      await press(named("Chapter map"));
      await named("Continue story").waitFor();
      assert.deepEqual(errors, [], "uncaught browser error");
      console.log(`${name}: ${game.slug} — 3D rendering, real input, playable first chapter, checkpoint and touch layout passed`);
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(name + " / " + step + ": " + error.message, errors);
    await page.screenshot({ path: `failure-story-${name}.png`, timeout: 30000 }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
try {
  for (const view of views.filter(view => !only || only.includes(view.name))) await exercise(view);
} finally {
  await browser.close();
}
