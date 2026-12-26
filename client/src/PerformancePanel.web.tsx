import { useEffect, useState } from "react";
import { GAME_ASSETS, type GateGame } from "./gameAssets";
import { history, type Run } from "./gamePerformance";

const games = Object.keys(GAME_ASSETS) as GateGame[];
const time = (n?: number) => n === undefined ? "—" : n < 1000 ? Math.round(n) + " ms" : (n / 1000).toFixed(2) + " s";
const gold = "#ffd77d";
const muted = "#b5c6de";
const button = { background: "#172b46", color: "#fff", border: "1px solid #3c526b", borderRadius: 8, padding: "9px 12px", cursor: "pointer" };
const grid = { display: "grid", gridTemplateColumns: "1.6fr 1fr 1fr", gap: 4, alignItems: "center", textAlign: "right" as const };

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

export function PerformancePanel() {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<GateGame>();
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => refresh(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [open]);
  const lobby = performance.getEntriesByName?.("arena:lobby:preferences")[0]?.duration;
  const completed = new Set(history.map(run => run.game)).size;
  return <section id="arena-performance" style={{ marginTop: 12, font: "13px/1.5 system-ui", color: "#f6f9ff" }}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      style={{ ...button, width: "100%", display: "flex", justifyContent: "space-between", color: gold }}>
      <strong>Performance dashboard</strong><span>{completed} / {games.length} {open ? "▴" : "▾"}</span>
    </button>
    {open && <div style={{ background: "#09182c", padding: 10, borderRadius: 10, fontVariantNumeric: "tabular-nums" }}>
      <div style={{ color: muted }}>Lobby preferences · {time(lobby)}</div>
      <p>Open a game twice in this tab to compare time to play. Select a row for the latest visit.</p>
      <div style={{ ...grid, color: muted, padding: "4px 6px" }}>
        <span style={{ textAlign: "left" }}>Game</span><span>First</span><span>Repeat</span>
      </div>
      {games.map(game => {
        const runs = history.filter(r => r.game === game);
        const last = runs.at(-1);
        const active = selected === game;
        return <div key={game}>
          <button type="button" onClick={() => select(active ? undefined : game)} aria-expanded={active}
            style={{ ...grid, width: "100%", background: active ? "#204268" : "transparent", color: "inherit", border: 0,
              borderTop: "1px solid #263954", padding: "11px 6px", cursor: "pointer", font: "inherit" }}>
            <strong style={{ textAlign: "left", color: active ? gold : "#fff" }}>{GAME_ASSETS[game].title}</strong>
            <span>{time(runs[0]?.play)}</span><span style={{ color: "#80e3c5" }}>{time(runs.length > 1 ? last?.play : undefined)}</span>
          </button>
          {active && (last ? <div style={{ padding: 9, background: "#122940", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {Object.entries(detail(last)).map(([key, value]) => <div key={key}><div style={{ color: muted }}>{key}</div><b>{value}</b></div>)}
          </div> : <p>Open {GAME_ASSETS[game].title} to record a visit.</p>)}
        </div>;
      })}
      <p style={{ color: muted }}>Cricket starts timing at match launch. Pool, table tennis, archery and mini golf measure entry to the first interactive screen and sample FPS during shots and rallies. Assets and transfers cover game entry through readiness, including setup. Cached transfers may show zero. FPS samples up to 10 seconds of visible rendering. Slow frames exceed 33 ms.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button type="button" style={button} disabled={!history.length} onClick={() => {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(new Blob([JSON.stringify({ lobby, visits: history }, null, 2)], { type: "application/json" }));
          link.download = "arena-performance.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }}>Export JSON</button>
        <button type="button" style={button} onClick={() => { history.length = 0; select(undefined); refresh(n => n + 1); }}>Clear visits</button>
      </div>
    </div>}
  </section>;
}
