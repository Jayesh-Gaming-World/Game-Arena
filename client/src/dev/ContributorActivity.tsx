import { useMemo, useState } from "react";
import { WORKFLOW_STAGES, workflowStageLabel } from "./gitWorkflowModel";
import { contributionActor, summarizeContributorActivity, type ContributionActivity } from "./contributorActivityModel";

export function ContributorActivity({ login, activity }: { login: string; activity: ContributionActivity }) {
  const [actor, setActor] = useState("");
  const [stage, setStage] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const { rows, linkedPrs, stages, actors } = useMemo(() => summarizeContributorActivity(activity.rows, login), [activity.rows, login]);
  const visible = rows.filter(row => (!actor || contributionActor(row) === actor) && (!stage || row.stage === stage));
  return (
    <section className="devpc-activity" aria-label={"Contribution activity for " + login}>
      <div className="devpc-activity-metrics">
        <div><strong>{rows.length}</strong><span>Tracked contributions</span></div>
        <div><strong>{linkedPrs}</strong><span>Linked PRs</span></div>
        <div><strong>{stages.closed ?? 0}</strong><span>Closed</span></div>
      </div>
      {rows.length > 0 ? <>
        <div className="devpc-activity-group" aria-label="Lifecycle stages">
          {WORKFLOW_STAGES.filter(([key]) => (stages[key] ?? 0) > 0).map(([key, label]) =>
            <button key={key} type="button" className="devfb-btn devpc-activity-filter" aria-pressed={stage === key}
              onClick={() => {setStage(stage === key ? "" : key); setVisibleLimit(20);}}>{label} <strong>{stages[key]}</strong></button>
          )}
        </div>
        <div className="devpc-activity-group" aria-label="Bot or human breakdown">
          {actors.map(item => <button key={item.actor} type="button" className="devfb-btn devpc-activity-filter"
            aria-pressed={actor === item.actor} onClick={() => {setActor(actor === item.actor ? "" : item.actor); setVisibleLimit(20);}}>
            {item.actor} <strong>{item.total}</strong>
          </button>)}
        </div>
        <details className="devpc-activity-details" open={Boolean(actor || stage) || undefined}>
          <summary>View contributions ({visible.length})</summary>
          <div className="devpc-activity-controls">
            <label>Actor <select value={actor} onChange={event => {setActor(event.target.value); setVisibleLimit(20);}}>
              <option value="">All actors</option>
              {actors.map(item => <option value={item.actor} key={item.actor}>{item.actor}</option>)}
            </select></label>
            <label>Stage <select value={stage} onChange={event => {setStage(event.target.value); setVisibleLimit(20);}}>
              <option value="">All stages</option>
              {WORKFLOW_STAGES.map(([key,label]) => <option value={key} key={key}>{label}</option>)}
            </select></label>
          </div>
          {visible.length === 0 ? <p className="devpc-hint">No matching contributions.</p> : <ul className="devpc-activity-rows">
            {visible.slice(0, visibleLimit).map(row => <li key={row.feedback_id} data-activity-feedback={row.feedback_id}>
              <div><strong>#{row.feedback_id}</strong> {row.message}</div>
              <div className="devpc-meta">
                <span>{workflowStageLabel(row.stage)}</span><span>{contributionActor(row)}</span>
                {row.pr_number != null && <a className="devfb-prlink" href={"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/" + row.pr_number} target="_blank" rel="noopener noreferrer">PR #{row.pr_number}</a>}
              </div>
            </li>)}
          </ul>}
          {visible.length > visibleLimit && <button type="button" className="devfb-btn" onClick={() => setVisibleLimit(n => n + 20)}>Show more</button>}
        </details>
      </> : <p className="devpc-hint">No tracked contributions for this account.</p>}
    </section>
  );
}
