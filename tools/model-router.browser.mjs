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
    const installed = ["local:v1"];
    const remoteId = "ollama-abcd1234abcd";
    const remoteModels = ["local:v1"];
    const report = n => Object.fromEntries(Object.keys(totals).map(k => [k,{...counts,input_tokens:n}]));
    let remoteOnline = true;
    let decision;
    let externalDecision;
    const local = {enabled:false,key_set:false,actor:"",endpoint:origin+"/mcp",selected:[],requests:[],
      tools:[{group:"files",name:"files_write",description:"Write a file",mutating:true},
             {group:"terminal",name:"terminal_run",description:"Run a command",mutating:true},
             {group:"docker",name:"docker_test",description:"Run tests",mutating:true}]};
    const state = {track_usage:true,profiles:[],local_mcp:local,providers:[{id:"gemini",model:"demo"},{id:"grok",model:"offline"}],apps:[],schedules:[],
      tools:[{id:"arena",name:"Game Arena",enabled:true,connected:true,authorized:true,count:12,write:true}],
      usage_names:{},usage:{web:totals,gemini:totals}};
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
      if (url.pathname === "/local/usage/tracking") {
        state.track_usage = input.enabled;
        return route.fulfill({json:{track_usage:state.track_usage}});
      }
      if (url.pathname === "/local/agents/providers") {
        probes++;
        const providers = [{id:"web",models:["Luna"]},{id:"gemini",models:["demo"]}];
        for (const {id,name,enabled} of state.providers) {
          if (enabled === false) continue;
          if (id === "ollama" || id === remoteId && remoteOnline) {
            providers.push({id,name,models:id === "ollama" ? installed : remoteModels});
          }
        }
        return route.fulfill({json:{providers}});
      }
      if (url.pathname === "/local/ollama/test") {
        if (input.ip === "127.0.0.1" || !remoteOnline && input.id === remoteId)
          return route.fulfill({status:502,json:{detail:"Ollama unavailable."}});
        if (input.ip === "192.168.1.8") {
          assert.ok(["ollama-new","ollama"].includes(input.id));
          assert.equal(input.port,12000);
          return route.fulfill({json:{models:installed}});
        }
        assert.ok(["ollama-new",remoteId].includes(input.id));
        assert.equal(input.ip,"10.1.2.3");
        assert.equal(input.port,12400);
        return route.fulfill({json:{models:remoteModels}});
      }
      if (url.pathname === "/local/providers") {
        const id = input.id === "ollama-new" ? (state.providers.some(p => p.id === "ollama") ? remoteId : "ollama") : input.id;
        if (input.delete) {
          state.providers = state.providers.filter(p => p.id !== id);
          state.usage_names[id] += " (removed)";
          return route.fulfill({json:{}});
        }
        if ("enabled" in input) {
          state.providers.find(p => p.id === id).enabled = input.enabled;
          return route.fulfill({json:{id}});
        }
        assert.deepEqual(Object.keys(input).sort(),["id","ip","name","port"]);
        const saved = state.providers.find(p => p.id === id);
        if (saved) Object.assign(saved,input);
        else state.providers.push({...input,id});
        state.usage_names[id] = input.name;
        state.usage[id] = report(id === "ollama" ? 1000 : 3000);
        return route.fulfill({json:{id}});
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
      if (url.pathname === "/local/agent/profiles") {
        const current = state.profiles.find(p => p.actor === input.actor);
        assert.equal(input.revision,current?.revision || 0);
        assert.equal(input.unattended_writes,undefined);
        assert.equal(input.model,undefined);
        state.profiles = state.profiles.filter(p => p !== current);
        if (input.delete) return route.fulfill({json:{ok:true}});
        const saved = {...input,revision:input.revision+1};
        state.profiles.push(saved);
        return route.fulfill({json:saved});
      }
      if (url.pathname === "/local/agent/status") {
        assert.deepEqual(input,{actor:"test-agent",model:"gemini/demo",...(input.setup ? {setup:true} : {})});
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
          assert.deepEqual(input.agent,{actor:"test-agent",profile_revision:1,unattended_writes:false});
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
    assert.ok(await get("#servers input").isChecked());
    assert.equal(await get("#online-providers .active").count(),2);
    assert.doesNotMatch(await get("#online-providers").innerText(),/Grok/);
    assert.equal(await get("#prompt-form #model option").count(),2);
    assert.equal(await get("#online-providers select").count(),0);
    assert.equal(await get("#servers .active").innerText(),"Active");
    assert.equal(await get("#providers > details > summary").count(),5);
    await get("#apps summary").first().click();
    assert.equal(await get("#apps input").count(),2);
    await get("#apps summary").first().click();
    await get("#sidebar-toggle").click();
    assert.ok(await get("#sidebar").isHidden());
    if (width > 768) await get("#sidebar-toggle").click();
    assert.deepEqual(await get("#meter strong").allTextContents(), ["ChatGPT Web","Gemini","All providers"]);
    const sizes = () => page.evaluate(() => ["#transcript",".usage"].map(id => Math.round(document.querySelector(id).getBoundingClientRect().height)));
    const [chatHeight,usageHeight] = await sizes();
    console.log("Transcript and usage heights",width,chatHeight,usageHeight);
    if (process.argv.includes("--screenshots")) await page.screenshot({path:"usage-"+width+".png",fullPage:true});
    assert.ok(usageHeight < 155);
    if (width !== 844) assert.ok(chatHeight > 300);
    await get("#usage-toggle").click();
    assert.ok(await get("#usage-table").isHidden());
    assert.match(await get("#usage-summary").innerText(), /4,100 this session/);
    assert.ok((await sizes())[1] < 50);
    await get("#usage-toggle").click();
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
    await get("#setup-agent").click();
    await get("#agent-status").getByText(/Maintainer/).waitFor();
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
    await get("#profile-save").click();
    await get("#profile-status").getByText("Profile saved").waitFor();
    assert.ok(await get("#profile-save").isDisabled());
    await get("#local-tools input[value=terminal_run]").check();
    await get("#local-save").click();
    await get("#local-saved").getByText(/Saved · 2 selected/).waitFor();
    assert.ok(!await get("#enable-terminal").isChecked());
    assert.deepEqual(state.profiles,[{actor:"test-agent",permissions:{files:"ask"},tool_ids:[],local_tools:["files_write"],budget:20000,revision:1}]);
    await get("#back-to-prompt").click();
    assert.equal(await get("#prompt-profile").inputValue(),"test-agent");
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
    assert.equal(await get("#actor").getAttribute("readonly"),"");
    await get("#profile-title").click();
    await get("#profile-title").click();
    await get("#mode-files").selectOption("auto");
    await get("#budget").fill("23000");
    await get("#enable-github").check();
    await get("#profile-save").click();
    await get("#profile-status").getByText("Profile saved").waitFor();
    assert.deepEqual(state.profiles,[{actor:"test-agent",permissions:{github:"read",files:"auto"},tool_ids:[],local_tools:["files_write"],budget:23000,revision:2}]);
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
    assert.deepEqual(state.schedules[0].agent,{actor:"test-agent",profile_revision:2,unattended_writes:true});
    assert.equal(await get("#unattended").isChecked(),false);
    assert.equal(probes,1);
    if (width < 768) await get("#sidebar-toggle").tap();
    await get("#configure-providers > summary").click();
    await get("#ollama > summary").click();
    const add = get("#connection-ollama-new");
    assert.equal(await get("#ollama-new-ip").inputValue(),"127.0.0.1");
    assert.equal(await get("#ollama-new-port").inputValue(),"11434");
    assert.equal(await get("#ollama-new-name").inputValue(),"Ollama");
    assert.equal(await get("#ollama input").count(),3);
    await add.getByText("Test connection").click();
    await add.getByText("Ollama unavailable.").waitFor();
    await get("#ollama-new-ip").fill("192.168.1.8");
    await get("#ollama-new-port").fill("12000");
    await add.getByText("Test connection").click();
    await add.getByText("1 model available.").waitFor();
    assert.equal(await get("#model option").count(),2);
    await add.getByText("Save connection").click();
    await get("#online-providers").getByText(/Ollama/).waitFor();
    assert.equal(await get("#online-providers .active").count(),3);
    assert.equal(await get("#model option").count(),3);
    const primary = get("#connection-ollama");
    installed.push("second:latest");
    await primary.getByText("Refresh models").click();
    await get('#model option[value="ollama/second:latest"]').waitFor({state:"attached"});
    await add.locator("summary").click();
    await get("#ollama-new-name").fill("Office GPU");
    await get("#ollama-new-ip").fill("10.1.2.3");
    await get("#ollama-new-port").fill("12400");
    await add.getByText("Test connection").click();
    await add.getByText("1 model available.").waitFor();
    await add.getByText("Save connection").click();
    await get("#online-providers").getByText(/Office GPU/).waitFor();
    const remote = get("#connection-"+remoteId);
    const remoteRoute = remoteId + "/local:v1";
    assert.equal(await get("#online-providers .active").count(),4);
    assert.equal(await get("#model option").count(),5);
    assert.equal(await get('#model option[value="ollama/local:v1"]').textContent(),"Ollama · local:v1");
    assert.equal(await get('#model option[value="'+remoteRoute+'"]').textContent(),"Office GPU · local:v1");
    assert.equal(await get('#apps input[value="'+remoteRoute+'"]').count(),1);
    const active = get("#"+remoteId+"-enabled");
    assert.ok(await active.isChecked());
    await active.click();
    await get('#model option[value="'+remoteRoute+'"]').waitFor({state:"detached"});
    assert.ok(!await active.isChecked());
    assert.ok(await get("#ollama-enabled").isChecked());
    assert.equal(await get('#model option[value="ollama/local:v1"]').count(),1);
    await active.click();
    await get('#model option[value="'+remoteRoute+'"]').waitFor({state:"attached"});
    assert.ok(await active.isChecked());
    assert.equal(await get("#ollama-ip").inputValue(),"192.168.1.8");
    assert.equal(await get("#ollama-port").inputValue(),"12000");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (width < 768) await get("#sidebar-toggle").tap();
    await get("#model").selectOption(remoteRoute);
    await get("#usage-filter").selectOption(remoteId);
    assert.deepEqual(await get("#meter strong").allTextContents(), ["Office GPU"]);
    assert.equal((await get("#meter b").first().innerText()).replace(/\D/g,""),"3250");
    if (width < 768) await get("#sidebar-toggle").tap();
    await get("#"+remoteId+"-name").fill("Lab GPU");
    await remote.getByText("Save changes").click();
    await get("#online-providers").getByText(/Lab GPU/).waitFor();
    assert.equal(await get("#model").inputValue(),remoteRoute);
    assert.equal(await get("#usage-filter").inputValue(),remoteId);
    assert.deepEqual(await get("#meter strong").allTextContents(), ["Lab GPU"]);
    remoteOnline = false;
    await remote.getByText("Refresh models").click();
    await remote.getByText("Ollama unavailable.").waitFor();
    await get('#model option[value="'+remoteRoute+'"]').waitFor({state:"detached"});
    assert.equal(await get("#model").inputValue(),"");
    assert.equal(await get('#model option[value="ollama/local:v1"]').count(),1);
    remoteOnline = true;
    await remote.getByText("Refresh models").click();
    await get('#model option[value="'+remoteRoute+'"]').waitFor({state:"attached"});
    if (width < 768) await get("#sidebar-toggle").tap();
    await get("#model").selectOption("ollama/second:latest");
    assert.equal(await get("#model").inputValue(),"ollama/second:latest");
    assert.ok(await get("#agent-mode").isChecked());
    assert.equal(await get("#prompt-profile").inputValue(),"test-agent");
    assert.equal(await get("#budget").inputValue(),"23000");
    assert.equal(await get("#agent-status").textContent(),"");
    await get("#usage-filter").selectOption("ollama");
    assert.deepEqual(await get("#meter strong").allTextContents(), ["Ollama"]);
    assert.equal((await get("#meter b").first().innerText()).replace(/\D/g,""),"1250");
    if (width < 768) await get("#sidebar-toggle").tap();
    await get("#apps summary").first().click();
    await get("#servers summary").first().click();
    await get("#downstream > summary").click();
    await get("#ollama-ip").fill("10.8.7.6");
    await get("#sidebar-toggle").click();
    await page.reload();
    await get("#meter b").first().waitFor({state:"attached"});
    assert.ok(await get("#sidebar").isHidden());
    await get("#sidebar-toggle").click();
    for (const id of ["configure-providers","ollama","local-mcp","agent-settings","schedules"]) {
      assert.equal(await get("#"+id).getAttribute("open"),"",id);
    }
    assert.equal(await get("#downstream").getAttribute("open"),null);
    assert.equal(await get("#apps details").first().getAttribute("open"),"");
    assert.equal(await get("#servers details").first().getAttribute("open"),"");
    assert.equal(await get("#ollama-ip").inputValue(),"192.168.1.8");
    assert.equal(await get("#"+remoteId+"-name").inputValue(),"Lab GPU");
    assert.equal(await get("#"+remoteId+"-ip").inputValue(),"10.1.2.3");
    page.once("dialog", dialog => dialog.accept());
    await remote.getByText("Remove").click();
    await remote.waitFor({state:"detached"});
    assert.equal(await get("#ollama-ip").inputValue(),"192.168.1.8");
    assert.equal(await get('#model option[value="ollama/local:v1"]').count(),1);
    assert.equal(await get('#usage-filter option[value="'+remoteId+'"]').textContent(),"Lab GPU (removed)");
    assert.ok(await page.evaluate(() => Object.entries(localStorage)
      .filter(([key]) => key.startsWith("game-arena.router.panel."))
      .every(([,value]) => ["0","1"].includes(value))));
    assert.equal(await get("#profile-picker").inputValue(),"test-agent");
    assert.equal(await get("#mode-files").inputValue(),"auto");
    assert.equal(await get("#budget").inputValue(),"23000");
    assert.ok(!await get("#unattended").isChecked());
    await get("#profile-picker").selectOption("");
    await get("#actor").fill("secondary");
    await get("#enable-files").uncheck();
    assert.equal(await get('#profile-tools input[value="files_write"]').count(),0);
    await get("#profile-save").click();
    await get("#profile-status").getByText("Profile saved").waitFor();
    assert.equal(state.profiles.length,2);
    assert.deepEqual(state.profiles[1].local_tools,["terminal_run"]);
    await get("#profile-picker").selectOption("test-agent");
    assert.equal(await get("#budget").inputValue(),"23000");
    await get("#profile-picker").selectOption("secondary");
    page.once("dialog", dialog => dialog.accept());
    await get("#profile-delete").click();
    await get("#profile-status").getByText("Profile deleted").waitFor();
    assert.equal(state.profiles.length,1);
    assert.equal(await page.evaluate(() => localStorage.getItem("game-arena.router.agent-profile")),null);
    assert.deepEqual(errors,[]);
    console.log("Router chat, tools, schedule and usage passed at",width);
    await page.close();
  }
} finally {
  await browser.close();
}
