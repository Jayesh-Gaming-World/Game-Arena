import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { ReviewKnowledgeProps } from "./ReviewKnowledgeTool";
import "./feedbacks.css";
import "./reviewKnowledge.css";

type Source = { kind: string; feedback_id?: number; pr_number?: number; review_id?: number; url?: string };
type Rule = { id: number; rule: string; paths: string[]; scope: string | null; game: string | null; scopes?: string[]; games?: string[]; tags: string[]; hit_count: number; sources: Source[] };
type Week = { week: string; actor: string; prs: number; completed_prs?: number; timed_follow_ups?: number; timed_first_requests?: number;
  average_review_rounds: number | null; first_pass_approval_rate: number | null; average_follow_up_seconds: number | null;
  average_first_requested_changes_seconds: number | null; repeat_rule_hits: number | null };
type Snapshot = { rules: Rule[]; weekly: Week[]; total: number; coverage: { recorded_reviews: number; recorded_prs: number; note: string } };
const PAGE = 100;
const nice = (v: string) => v.replace(/[_-]/g, " ");
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const count = (v: unknown) => number(v) ? String(v) : "Unknown";
function safeSource(s: Source) {
  if (!s.url || !number(s.pr_number) || !Number.isInteger(s.pr_number) || s.pr_number < 1) return null;
  const base = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/" + s.pr_number;
  if (s.url === base) return base;
  if (number(s.review_id) && Number.isSafeInteger(s.review_id) && s.review_id > 0 &&
      s.url === base + "#pullrequestreview-" + s.review_id) return s.url;
  return null;
}
function Sources({ sources }: {sources: Source[]}) {
  return <div className="devrk-sources">{sources.map((s, i) => {
    const url = safeSource(s);
    return <span key={i} className="devrk-chip">{s.feedback_id ? `Feedback #${s.feedback_id}` : s.pr_number ? url ?
      <a href={url} target="_blank" rel="noopener noreferrer" className="devfb-prlink">PR #{s.pr_number}{s.review_id ? " · review" : ""}</a> :
      `PR #${s.pr_number}` : nice(s.kind)}</span>;
  })}{!sources.length && <span>No source recorded</span>}</div>;
}
const timeLabel = (v: number) => v >= 3600 ? (v / 3600).toFixed(1) + " h" : v >= 60 ? (v / 60).toFixed(1) + " min" : Math.round(v) + " s";
const metrics: {key: keyof Week; title: string; label: (x: number) => string; sample: (w: Week) => string}[] = [
  {key:"average_review_rounds",title:"Average review rounds",label:x=>x.toFixed(1),sample:w=>count(w.completed_prs ?? w.prs)+" PRs"},
  {key:"first_pass_approval_rate",title:"First-pass approval rate",label:x=>Math.round(x*100)+"%",sample:w=>count(w.completed_prs ?? w.prs)+" PRs"},
  {key:"average_follow_up_seconds",title:"Average follow-up interval",label:timeLabel,sample:w=>count(w.timed_follow_ups)+" measured"},
  {key:"average_first_requested_changes_seconds",title:"Time to first requested changes",label:timeLabel,sample:w=>count(w.timed_first_requests)+" measured"},
  {key:"repeat_rule_hits",title:"Repeat rule hits",label:x=>String(x),sample:w=>count(w.prs)+" PRs"},
];
function Trend({ rows, metric }: {rows: Week[]; metric: typeof metrics[number]}) {
  const values = rows.map(w=>w[metric.key]).filter(number);
  const max = metric.key === "first_pass_approval_rate" ? 1 : Math.max(1, ...values);
  return <section className="devrk-card"><h2>{metric.title}</h2>
    {rows.length ? <div className="devrk-chart" aria-label={metric.title}>{rows.map(w=>{
      const v=w[metric.key]; return <div className="devrk-chart-row" key={w.week}>
        <span className="devrk-week">{w.week.slice(0,10)}</span><div className="devrk-track" aria-hidden="true">{number(v) && <div className="devrk-bar" style={{width:Math.min(100, v/max*100)+"%"}}/>}</div>
        <strong>{number(v) ? metric.label(v) : "Unknown"}</strong><small>{metric.sample(w)}</small>
      </div>;
    })}</div> : <p>No observations for this actor yet.</p>}
  </section>;
}
function errorMessage(e: unknown) {
  return isApiError(e) && e.status === 401 ? "Your session has expired. Sign in again."
    : isApiError(e) && e.status === 403 ? "Developer access is required."
    : "Could not load review knowledge. Retry shortly.";
}
export function ReviewKnowledgeTool({ apiBase, token, onBack, onClose }: ReviewKnowledgeProps) {
  const [data,setData]=useState<Snapshot|null>(null);
  const [view,setView]=useState<"rules"|"trends">("rules");
  const [q,setQ]=useState(""); const [game,setGame]=useState(""); const [tag,setTag]=useState(""); const [actor,setActor]=useState("overall");
  const [offset,setOffset]=useState(0); const [error,setError]=useState(""); const [loading,setLoading]=useState(false);
  const request=useRef<AbortController|null>(null);
  const load=useCallback(async()=>{
    if(request.current || document.hidden) return;
    const c=new AbortController(); request.current=c; setLoading(true);
    const query=new URLSearchParams({offset:String(offset),limit:String(PAGE)});
    if(q.trim())query.set("q",q.trim());
    if(game.trim())query.set("game",game.trim());
    if(tag.trim())query.set("tag",tag.trim());
    try {
      const next=await apiRequest<Snapshot>(apiBase,"/api/dev/review-knowledge?"+query,{headers:authHeaders(token),cache:"no-store",signal:c.signal});
      if(!c.signal.aborted){setData(next);setError("");}
    } catch(e) { if(!c.signal.aborted){if(isApiError(e)&&[401,403].includes(e.status))setData(null);setError(errorMessage(e));} }
    finally { if(request.current===c){request.current=null;setLoading(false);} }
  },[apiBase,token,q,game,tag,offset]);
  useEffect(()=>{
    setData(null);setError("");setLoading(true);
    const timer=setTimeout(()=>void load(),250);
    const poll=setInterval(()=>void load(),15000);
    document.addEventListener("visibilitychange",load);
    return()=>{clearTimeout(timer);clearInterval(poll);document.removeEventListener("visibilitychange",load);request.current?.abort();request.current=null;};
  },[load]);
  const rows=(data?.weekly??[]).filter(w=>w.actor===actor).sort((a,b)=>a.week.localeCompare(b.week));
  const actors=[...new Set(["overall",...(data?.weekly??[]).map(w=>w.actor)])];
  const rules=[...(data?.rules??[])].sort((a,b)=>b.hit_count-a.hit_count || a.id-b.id);
  return <Modal visible transparent animationType="fade" onRequestClose={onBack}>
    <div className="devfb devrk" id="dev-review-knowledge" role="dialog" aria-label="Review Knowledge">
      <header className="devfb-bar"><PanelHeader label="Close Review Knowledge" onClose={onClose}>
        <div className="devfb-heading"><button className="devfb-btn devfb-back" aria-label="Back to Developer" onClick={onBack}><span aria-hidden="true">←</span><em>Developer</em></button>
        <h1>Review Knowledge</h1><button className="devfb-btn devfb-refresh" aria-label="Refresh review knowledge" disabled={loading} onClick={()=>void load()}><span aria-hidden="true">↻</span><em>Refresh</em></button></div>
      </PanelHeader></header>
      <main className="devrk-body">
        <div className="devrk-tabs"><button className="devfb-btn" aria-pressed={view==="rules"} onClick={()=>setView("rules")}>Rules {data && `(${data.total})`}</button><button className="devfb-btn" aria-pressed={view==="trends"} onClick={()=>setView("trends")}>Review trends</button></div>
        {error && <div className="devfb-banner" data-tone="error" role="alert"><span>{error}{data && " Showing last successful data."}</span><button className="devfb-btn" onClick={()=>void load()}>Retry</button></div>}
        {view==="rules" ? <>
          <div className="devrk-filters">
            <label className="devfb-field"><span>Search rules</span><input type="search" maxLength={120} value={q} onChange={e=>{setQ(e.target.value);setOffset(0);}} placeholder="Rule, area or path"/></label>
            <label className="devfb-field"><span>Game</span><input value={game} maxLength={60} onChange={e=>{setGame(e.target.value);setOffset(0);}} placeholder="All games"/></label>
            <label className="devfb-field"><span>Tag</span><input value={tag} maxLength={32} onChange={e=>{setTag(e.target.value);setOffset(0);}} placeholder="All tags"/></label>
          </div>
          {data && <><small className="devrk-muted">{data.total ? `Showing ${offset+1}–${Math.min(offset+rules.length,data.total)} of ${data.total} rules · Most used first`:"No matching rules"}</small>
            <div className="devrk-grid">{rules.map(r=><article className="devrk-card" key={r.id} data-rule-id={r.id}>
              <div className="devrk-head"><strong>Rule #{r.id}</strong><span className="devrk-hit">{r.hit_count} {r.hit_count===1?"hit":"hits"}</span></div>
              <p>{r.rule}</p><small>{[...(r.scopes ?? [r.scope]),...(r.games ?? [r.game])].filter(Boolean).map(v=>nice(v!)).join(" · ")||"General"}</small>
              {r.paths.length>0 && <div className="devrk-paths">{r.paths.map(path=><code key={path}>{path}</code>)}</div>}
              <div className="devrk-tags">{r.tags.map(t=><button className="devrk-chip" key={t} onClick={()=>{setTag(t);setOffset(0);}}>{t}</button>)}</div>
              <Sources sources={r.sources}/>
            </article>)}</div>
            <div className="devrk-pages"><button className="devfb-btn" disabled={offset===0||loading} onClick={()=>setOffset(Math.max(0,offset-PAGE))}>Previous</button><button className="devfb-btn" disabled={offset+PAGE>=data.total||loading} onClick={()=>setOffset(offset+PAGE)}>Next</button></div>
          </>}
        </> : <>
          <label className="devfb-field devrk-actor"><span>Actor</span><select value={actor} onChange={e=>setActor(e.target.value)}>{actors.map(a=><option key={a} value={a}>{a==="overall"?"Overall":a}</option>)}</select></label>
          {data && <><p className="devrk-muted">Recorded coverage: {data.coverage.recorded_reviews} reviews · {data.coverage.recorded_prs} PRs. {data.coverage.note}</p>
            <div className="devrk-grid">{metrics.map(m=><Trend key={m.key} metric={m} rows={rows}/>)}</div>
          </>}
        </>}
        {loading && !data && <p role="status">Loading review knowledge…</p>}
      </main>
    </div>
  </Modal>;
}
