// Offline browser regression for the standalone local router. No account or key is needed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { resolve } from "node:path";

const assets = resolve(import.meta.dirname, "../backend/app/gateway_web");
const origin = "http://127.0.0.1:9001";
const browser = await chromium.launch({headless:true});
try {
  for (const width of [1280,390,844]) {
    const page = await browser.newPage({viewport:{width,height:width === 844 ? 390 : 844},hasTouch:width < 1000});
    const errors = [];
    const counts = {input_tokens:1800,output_tokens:250,cached_input_tokens:300};
    const totals = {session:counts,today:counts,week:counts,lifetime:counts};
    const state = {providers:[{id:"gemini",model:"demo"}],apps:[],schedules:[],
      tools:[{id:"arena",name:"Game Arena",enabled:true,connected:true}],
      usage:{web:totals,gemini:totals}};
    page.on("pageerror", e => errors.push(e));
    await page.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      assert.equal(url.origin,origin);
      if (url.pathname === "/") return route.fulfill({path:resolve(assets,"index.html")});
      if (["/assets/gateway.js","/assets/gateway.css"].includes(url.pathname))
        return route.fulfill({path:resolve(assets,url.pathname.slice(8))});
      if (url.pathname === "/local/session") return route.fulfill({json:{
        account:"Developer",connected:true,models:[{id:"Luna"}],csrf:"local",base_url:origin+"/v1"}});
      assert.equal(req.headers()["x-gateway-csrf"],"local");
      if (url.pathname === "/local/router") return route.fulfill({json:state});
      const input = req.postDataJSON();
      if (url.pathname === "/local/schedules") {
        state.schedules = [{id:"1",...state.schedules[0],...input}];
        return route.fulfill({json:{id:"1"}});
      }
      if (url.pathname === "/local/chat") {
        assert.deepEqual(input.tool_ids,["arena"]);
        return route.fulfill({contentType:"text/event-stream",body:
          'data: {"tool_activity":"arena__list_feedback"}\n\ndata: {"choices":[{"delta":{"content":"No open reports."}}]}\n\ndata: [DONE]\n\n'});
      }
      throw Error(url.pathname);
    });
    await page.goto(origin);
    const get = selector => page.locator(selector);
    await get("#meter b").first().waitFor();
    if (width < 768) await get("#sidebar-toggle").tap();
    for (const id of ["upstream","downstream","tools"]) {
      const summary = get("#"+id+" > summary");
      await summary.click();
      assert.equal(await get("#"+id).getAttribute("open"),null);
      await summary.click();
    }
    assert.ok(await get("#servers input").isChecked());
    assert.equal(await get("#providers summary").count(),4);
    await get("#apps summary").first().click();
    assert.equal(await get("#apps input").count(),2);
    await get("#apps summary").first().click();
    await get("#sidebar-toggle").click();
    assert.ok(await get("#sidebar").isHidden());
    if (width > 768) await get("#sidebar-toggle").click();
    await get("#usage-filter").selectOption("web");
    assert.equal((await get("#meter b").first().innerText()).replace(/\D/g,""),"2050");
    await get("#breakdown").click();
    assert.match(await get("#meter").innerText(), /300 of input cached/);
    await get("#breakdown").click();
    await get("#prompt").fill("List the open feedback.");
    await get("#send").click();
    await page.getByText("No open reports.",{exact:true}).waitFor();
    await get("#schedule").check();
    assert.equal(await get("#at option").count(),60);
    await get("#frequency").selectOption("daily");
    assert.equal(await get("#at option").count(),24);
    await get("#at").selectOption("8");
    await get("#prompt").fill("Summarize new feedback.");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.argv.includes("--screenshots")) await page.screenshot({path:"router-"+width+".png",fullPage:true});
    await get("#send").click();
    await get("#schedule-list article").waitFor();
    assert.equal(state.schedules[0].at,8);
    assert.deepEqual(state.schedules[0].tool_ids,["arena"]);
    await get("#schedule-list button").first().click();
    await page.getByRole("button",{name:"Resume",exact:true}).waitFor();
    assert.equal(state.schedules[0].enabled,false);
    assert.deepEqual(errors,[]);
    console.log("Router chat, tools, schedule and usage passed at",width);
    await page.close();
  }
} finally {
  await browser.close();
}
