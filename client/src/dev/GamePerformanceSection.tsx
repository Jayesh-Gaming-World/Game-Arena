import { useState } from "react";
import { GAME_ASSETS, type GateGame } from "../gameAssets";
import type { Run } from "../gamePerformance";

const games = Object.keys(GAME_ASSETS) as GateGame[];
const time = (n?: number) => n === undefined ? "—" : n < 1000 ? Math.round(n) + " ms" : (n / 1000).toFixed(2) + " s";

function detail(run: Run) {
  return {
    "Graphics": run.quality,
    [GAME_ASSETS[run.game].svg ? "Screen mounted" : "Assets ready"]: time(run.assets),
    "Transferred": (run.bytes / 1e6).toFixed(2) + " MB",
    "Packs decoded": run.packs,
    "Worker decode": run.packs ? time(run.decode) : "—",
    "Render FPS": run.elapsed >= 500 ? Math.round(run.frames * 1000 / run.elapsed) : "—",
    "Slow frames": run.frames ? run.slow + " / " + run.frames : "—",
    "Sample": time(run.elapsed),
  };
}

/** Render the existing per-tab measurements; collection stays in GameGate and the
 * Developer parent owns the single visible refresh interval and export. */
export function GamePerformanceSection({ visits, onClear }: { visits: readonly Run[]; onClear: () => void }) {
  const [selected, select] = useState<GateGame>();
  const completed = new Set(visits.map(run => run.game)).size;
  return (
    <section id="arena-performance" className="devperf-games" aria-labelledby="devperf-games-heading">
      <div className="devperf-section-heading">
        <h2 id="devperf-games-heading">Game performance</h2>
        <span className="devfb-count">{completed} / {games.length} games visited</span>
        <button type="button" className="devfb-btn" disabled={!visits.length}
          onClick={() => { select(undefined); onClear(); }}>Clear visits</button>
      </div>
      <p>Open a game twice in this tab to compare time to play. Select any row for the latest visit.</p>
      <div className="devperf-game-table">
        <div className="devperf-game-grid devperf-game-labels"><span>Game</span><span>First</span><span>Repeat</span></div>
        {games.map(game => {
          const runs = visits.filter(r => r.game === game);
          const last = runs.at(-1);
          const active = selected === game;
          const detailId = "devperf-details-" + game;
          return <div key={game}>
            <button type="button" className="devperf-game-grid devperf-game-row"
              aria-expanded={active} aria-controls={active ? detailId : undefined}
              onClick={() => select(active ? undefined : game)}>
              <strong>{GAME_ASSETS[game].title}</strong>
              <span>{time(runs[0]?.play)}</span>
              <span className="devperf-repeat">{time(runs.length > 1 ? last?.play : undefined)}</span>
            </button>
            {active && <div id={detailId} className="devperf-game-detail">
              {last ? <dl className="devperf-detail-grid">
                {Object.entries(detail(last)).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
              </dl> : <p>Open {GAME_ASSETS[game].title} to record a visit.</p>}
            </div>}
          </div>;
        })}
      </div>
      <p>Cricket starts timing at match launch. Pool, table tennis, archery and mini golf measure entry to the first interactive screen and sample FPS during shots and rallies. Assets and transfers cover game entry through readiness, including setup. Cached transfers may show zero. FPS samples up to 10 seconds of visible rendering. Slow frames exceed 33 ms.</p>
    </section>
  );
}
