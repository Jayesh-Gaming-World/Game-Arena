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
    let probes = 0;
    let decision;
    let externalDecision;
    const local = {enabled:false,key_set:false,actor:"",endpoint:origin+"/mcp",selected:[],requests:[],
      tools:[{group:"files",name:"files_write",description:"Write a file",mutating:true},
             {group:"terminal",name:"terminal_run",description:"Run a command",mutating:true},
             {group:"docker",name:"docker_test",description:"Run tests",mutating:true}]};
    const state = {track_usage:true,local_mcp:local,providers:[{id:"gemini",model:"demo"},{id:"grok",model:"offline"}],apps:[],schedules:[],
      tools:[{id:"arena",name:"Game Arena",enabled:true,connected:true,authorized:true,count:12,write:true}],
      usage:{web:totals,gemini:totals}};
    const centralPolicy = {role:"maintainer",can_edit:true,revision:1,history:[],
      groups:{terminal:["terminal_run"],arena:["list_feedback"]},policies:{maintainer:{},contributor:{}}};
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
      if (url.pathname === "/local/tool-policy") {
        if (input.policies) {
          assert.ok(centralPolicy.can_edit);
          assert.equal(input.revision,centralPolicy.revision);
          centralPolicy.policies = input.policies;
          centralPolicy.revision++;
        }
        return route.fulfill({json:centralPolicy});
      }
      if (url.pathname === "/local/usage/tracking") {
        state.track_usage = input.enabled;
        return route.fulfill({json:{track_usage:state.track_usage}});
      }
      if (url.pathname === "/local/agents/providers") {
        probes++;
        return route.fulfill({json:{providers:[{id:"web",models:["Luna"]},{id:"gemini",models:["demo"]}]}});
      }
      if (url.pathname === "/local/tools/refresh") return route.fulfill({json:state.tools[0]});
      if (url.pathname === "/local/mcp/config") {
        Object.assign(local,input);
        return route.fulfill({json:local});
      }
      if (url.pathname === "/local/mcp/key") {
        local.key_set = !input.revoke;
        local.actor = input.actor || "";
        return route.fulfill({json:input.revoke ? {ok:true} : {key:"demo-mcp-key"}});
      }
      if (url.pathname === "/local/mcp/decision") {
        externalDecision = input;
        local.requests = [];
        return route.fulfill({json:{ok:true}});
      }
      if (url.pathname === "/local/agent/status") {
        assert.deepEqual(input,{actor:"test-agent",model:"gemini/demo"});
        return route.fulfill({json:{login:"tester",arena:{maintainer:true,login:"tester",registered:true,roles:["build"]}}});
      }
      if (url.pathname === "/local/agent/decision") {
        decision = input;
        return route.fulfill({json:{ok:true}});
      }
      if (url.pathname === "/local/schedules") {
        state.schedules = [{id:"1",...state.schedules[0],...input}];
        return route.fulfill({json:{id:"1"}});
      }
      if (url.pathname === "/local/chat") {
        if (input.agent) {
          assert.deepEqual(input.tool_ids,[]);
          assert.deepEqual(input.agent,{actor:"test-agent",permissions:{files:"ask"},local_tools:["files_write"],budget:20000,unattended_writes:false});
          return route.fulfill({json:{approval:{id:"one",tool:"files",arguments:{file:"<b>demo</b>"}}}});
        }
        assert.deepEqual(input.tool_ids,["arena"]);
        return route.fulfill({contentType:"text/event-stream",body:
          'data: {"run_usage":{"web":{"input_tokens":5,"output_tokens":3}}}\n\n' +
          'data: {"tool_activity":"arena__list_feedback"}\n\n' +
          'data: {"tool_completed":"arena__list_feedback"}\n\n' +
          'data: {"run_usage":{"web":{"input_tokens":15,"output_tokens":9,"cached_input_tokens":4}}}\n\n' +
          'data: {"choices":[{"delta":{"content":"No open reports."}}]}\n\ndata: [DONE]\n\n'});
      }
      throw Error(url.pathname);
    });
    // Hold a mock SSE stream open until the user responds to the confirmation.
    await page.addInitScript(() => {
      const send = window.fetch;
      let finish;
      window.fetch = async (url, options) => {
        const response = await send(url, options);
        if (url === "/local/agent/decision") finish();
        if (url !== "/local/chat" || !JSON.parse(options.body).agent) return response;
        const data = await response.json();
        return new Response(new ReadableStream({start(controller) {
          const emit = text => controller.enqueue(new TextEncoder().encode("data: " + text + "\n\n"));
          emit(JSON.stringify({activity:{tool:"run",status:"starting"}}));
          emit(JSON.stringify(data));
          finish = () => {
            emit(JSON.stringify({activity:{tool:"files_write",status:"running",detail:"files"},input_preview:{password:"secret-value"}}));
            emit(JSON.stringify({activity:{tool:"files_write",status:"done"}}));
            emit(JSON.stringify({choices:[{delta:{content:"Tool completed."}}]}));
            emit("[DONE]");
            controller.close();
          };
        }}),{headers:{"Content-Type":"text/event-stream"}});
      };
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
    await get("#tool-policy > summary").click();
    await get("#policy-filter").fill("list_feedback");
    const rule = get('#policy-groups select[data-key="arena.list_feedback"]');
    await rule.selectOption("ask");
    await get("#policy-role").selectOption("maintainer");
    await rule.selectOption("read");
    await get("#policy-role").selectOption("contributor");
    assert.equal(await rule.inputValue(),"ask");
    await get("#policy-save").click();
    await get("#policy-message").getByText(/Revision 2/).waitFor();
    assert.deepEqual(centralPolicy.policies,{contributor:{"arena.list_feedback":"ask"},maintainer:{"arena.list_feedback":"read"}});
    await rule.selectOption("disabled");
    centralPolicy.revision++;
    await get("#policy-refresh").click();
    await get("#policy-message").getByText(/changed elsewhere/).waitFor();
    assert.equal(await rule.inputValue(),"disabled");
    assert.ok(await get("#policy-save").isDisabled());
    await get("#policy-discard").click();
    assert.equal(await rule.inputValue(),"ask");
    centralPolicy.role = "contributor";
    centralPolicy.can_edit = false;
    centralPolicy.policies.contributor = {terminal:"disabled"};
    await get("#policy-refresh").click();
    await get("#policy-message").getByText(/Only authorized/).waitFor();
    assert.ok(await rule.isDisabled());
    assert.ok(await get("#policy-save").isHidden());
    assert.ok(await get("#mode-terminal option[value=auto]").isDisabled());
    centralPolicy.policies.contributor = {};
    centralPolicy.revision++;
    await get("#policy-refresh").click();
    await page.waitForFunction(() => !document.querySelector("#mode-terminal option[value=auto]").disabled);
    await get("#tool-policy > summary").click();
    assert.ok(await get("#servers input").isChecked());
    assert.equal(await get("#online-providers .active").count(),2);
    assert.doesNotMatch(await get("#online-providers").innerText(),/Grok/);
    assert.equal(await get("#prompt-form #model option").count(),2);
    assert.equal(await get("#online-providers select").count(),0);
    assert.equal(await get("#servers .active").innerText(),"Active");
    assert.equal(await get("#providers summary").count(),4);
    await get("#apps summary").first().click();
    assert.equal(await get("#apps input").count(),2);
    await get("#apps summary").first().click();
    await get("#sidebar-toggle").click();
    assert.ok(await get("#sidebar").isHidden());
    if (width > 768) await get("#sidebar-toggle").click();
    assert.deepEqual(await get("#meter strong").allTextContents(), ["ChatGPT Web","Gemini","All providers"]);
    await get("#usage-filter").selectOption("web");
    assert.deepEqual(await get("#meter strong").allTextContents(), ["ChatGPT Web"]);
    assert.equal((await get("#meter b").first().innerText()).replace(/\D/g,""),"2050");
    await get("#breakdown").click();
    assert.match(await get("#meter").innerText(), /300 of input cached/);
    await get("#breakdown").click();
    await get("#prompt").fill("List the open feedback.");
    await get("#prompt").press("Shift+Enter");
    assert.equal(await get("#prompt").inputValue(),"List the open feedback.\n");
    await get("#prompt").press("Enter");
    await page.getByText("No open reports.",{exact:true}).waitFor();
    assert.equal(await get("#meter b").nth(1).innerText(),"24");
    const worked = get("#transcript .run-progress").last();
    const heading = worked.locator("summary");
    assert.match(await heading.innerText(), /Worked for .*?(?:sec|ms)\s*\(24 tok\)/);
    const tokens = worked.locator(".run-breakdown");
    assert.ok(await tokens.isHidden());
    await heading.click();
    assert.equal(await tokens.innerText(),"15 input · 9 output · 4 of input cached");
    await get("#usage-tracking").click();
    await get('#usage-tracking[aria-checked="false"]').waitFor();
    assert.ok(await tokens.isHidden());
    assert.doesNotMatch(await heading.innerText(), /tok/);
    await get("#usage-tracking").click();
    await get('#usage-tracking[aria-checked="true"]').waitFor();
    assert.ok(await tokens.isVisible());
    await heading.click();
    await get("#usage-filter").selectOption("gemini");
    assert.equal(await get("#meter b").nth(1).innerText(),"0");
    await get("#usage-filter").selectOption("web");
    const progress = get(".run-progress").last();
    const status = progress.locator("summary");
    assert.match(await status.innerText(),/Worked for/);
    assert.equal(await progress.getAttribute("open"),null);
    await status.click();
    assert.match(await progress.locator("ol").innerText(),/Running arena__list_feedback[\s\S]*Receiving response/);
    await status.click();
    await get("#schedule").check();
    assert.equal(await get("#at option").count(),60);
    await get("#frequency").selectOption("minutely");
    assert.equal(await get("#at option").count(),59);
    assert.equal(await get("#at option").first().getAttribute("value"),"1");
    await get("#frequency").selectOption("daily");
    assert.equal(await get("#at option").count(),24);
    await get("#at").selectOption("8");
    await get("#prompt").fill("Summarize new feedback.");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.argv.includes("--screenshots")) await page.screenshot({path:"router-"+width+".png",fullPage:true});
    await get("#send").click();
    await get("#schedule-list article").waitFor();
    assert.equal(state.schedules[0].at,8);
    assert.equal(await get("#meter b").nth(1).innerText(),"24");
    assert.deepEqual(state.schedules[0].tool_ids,["arena"]);
    await get("#schedule-list button").first().click();
    await page.getByRole("button",{name:"Resume",exact:true}).waitFor();
    assert.equal(state.schedules[0].enabled,false);
    assert.equal(state.schedules[0].weekday,undefined);
    await get("#usage-tracking").click();
    await get('#usage-tracking[aria-checked="false"]').waitFor();
    await get("#prompt").fill("Check again with tracking off.");
    await get("#prompt").press("Enter");
    await get("#transcript .run-progress").nth(1).waitFor();
    await get("#usage-tracking").click();
    await get('#usage-tracking[aria-checked="true"]').waitFor();
    assert.equal(await get("#transcript .run-progress").last().locator(".run-tokens").count(),0);
    assert.match(await get("#transcript .run-progress").first().locator("summary").innerText(), /24 tok/);
    await get("#model").selectOption("gemini/demo");
    await get("#agent-mode").check();
    await get("#actor").fill("test-agent");
    await get("#verify-agent").click();
    await get("#agent-status").getByText(/Maintainer/).waitFor();
    await get("#local-mcp > summary").click();
    assert.equal(await get("#local-state").innerText(),"Off");
    assert.deepEqual(await get("#local-tools legend").allTextContents(),["Filesystem","Terminal","Docker"]);
    await get("#local-enabled").check();
    await get("#local-tools input[value=files_write]").check();
    await get("#local-save").click();
    await get("#local-state.active").waitFor();
    assert.deepEqual(local.selected,["files_write"]);
    await get("#local-refresh").click();
    await get("#local-saved").getByText("Refreshed").waitFor();
    assert.ok(await get("#enable-files").isChecked());
    assert.equal(await get("#mode-files").inputValue(),"ask");
    await get("#local-external > summary").click();
    await get("#local-actor").fill("test-agent");
    await get("#local-create").click();
    await get("#local-key").waitFor();
    assert.equal(await get("#local-key").inputValue(),"demo-mcp-key");
    await get("#local-hide").click();
    assert.equal(await get("#local-key").inputValue(),"");
    local.requests.push({id:"a",actor:"test-agent",tool:"files_write",arguments:{path:"<b>file</b>"}});
    await get("#local-refresh").click();
    await get("#local-requests summary").click();
    assert.equal(await get("#local-requests b").count(),0);
    await get("#local-requests").getByText("Deny").click();
    await get("#local-requests").waitFor({state:"hidden"});
    assert.deepEqual(externalDecision,{id:"a",allow:false});
    page.once("dialog", dialog => dialog.accept());
    await get("#local-revoke").click();
    await get("#local-revoke").waitFor({state:"hidden"});
    assert.equal(local.key_set,false);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await get("#back-to-prompt").click();
    await get("#prompt").fill("Check a file.");
    await get("#send").click();
    await get("#approve").waitFor();
    assert.match(await status.innerText(),/Waiting for approval/);
    await status.click();
    assert.doesNotMatch(await progress.innerText(),/demo/);
    assert.equal(await get("#approval b").count(),0);
    await get("#approve").click();
    await page.getByText("Tool completed.",{exact:true}).waitFor();
    assert.deepEqual(decision,{id:"one",allow:true});
    assert.equal(await get("#transcript .run-progress").last().locator(".run-tokens").count(),0);
    assert.match(await status.innerText(),/Worked for/);
    assert.match(await progress.innerText(),/Running files_write/);
    assert.doesNotMatch(await progress.innerText(),/demo|secret-value/);
    await get("#configure-agent").click();
    await get("#mode-files").selectOption("auto");
    await get("#back-to-prompt").click();
    await get("#schedule").check();
    assert.equal(await get("#unattended").isChecked(),false);
    await get("#unattended").check();
    await get("#frequency").selectOption("weekly");
    await get("#weekday").selectOption({index:3});
    await get("#prompt").fill("Update the report.");
    await get("#send").click();
    await get("#schedule-list").getByText("Update the report.").waitFor();
    assert.equal(state.schedules[0].weekday,3);
    assert.equal(state.schedules[0].agent.unattended_writes,true);
    assert.deepEqual(state.schedules[0].agent.local_tools,["files_write"]);
    assert.equal(await get("#unattended").isChecked(),false);
    assert.equal(probes,1);
    assert.deepEqual(errors,[]);
    console.log("Router chat, tools, schedule and usage passed at",width);
    await page.close();
  }
} finally {
  await browser.close();
}
