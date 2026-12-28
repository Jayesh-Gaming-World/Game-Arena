import { useEffect, useState } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import type { StartupPerformancePageProps } from "./StartupPerformancePage";
import { readStartupMetrics } from "./startupMetrics";
import { history } from "../gamePerformance";
import { GamePerformanceSection } from "./GamePerformanceSection";
import "./feedbacks.css";
import "./startupPerformance.css";

const read = () => {
  const timing = typeof performance === "undefined" ? undefined : performance;
  const lobby = timing?.getEntriesByName?.("arena:lobby:preferences")[0]?.duration;
  return {
    startup: readStartupMetrics(timing, typeof window === "undefined" ? "" : window.location.origin),
    lobby: typeof lobby === "number" && Number.isFinite(lobby) && lobby >= 0 ? Math.round(lobby) : null,
    visits: history.map(run => ({ ...run })),
  };
};

function exportSession() {
  const link = document.createElement("a");
  // The snapshot contains coarse timing/graphics data only, not APIs, URLs or identities.
  link.href = URL.createObjectURL(new Blob([JSON.stringify(read(), null, 2)], { type: "application/json" }));
  link.download = "arena-performance.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
const ms = (value: number | null) => value === null ? "Unavailable" : value.toLocaleString() + " ms";

export function StartupPerformancePage({ onBack, onClose }: StartupPerformancePageProps) {
  const [session, setSession] = useState(read);
  const data = session.startup;
  useEffect(() => {
    // Only read the local browser timeline while this page is open.
    const timer = setInterval(() => { if (!document.hidden) setSession(read()); }, 1000);
    return () => clearInterval(timer);
  }, []);
  const metrics = [
    ["Navigation", data.navigation, "Navigation type, not proof of a cold backend"],
    ["HTML delivery", data.htmlDelivery, "Browser transfer evidence"],
    ["Lobby paint", ms(data.lobbyPaint), "First visible catalog frame; warm target ≤ 1,000 ms"],
    ["Lobby preferences", ms(session.lobby), "Time to restore local preferences"],
    ["HTML first byte", ms(data.htmlFirstByte), "Time from navigation start"],
    ["HTML received", ms(data.htmlEnd), "Time from navigation start"],
    ["First contentful paint", ms(data.firstPaint), "Browser-reported; may precede the lobby"],
    ["Catalog settled", ms(data.catalogSettled), "First game-status result, including failure"],
    ["Catalog ready", ms(data.catalogReady), "First accepted game-status snapshot"],
    ["Catalog latency", ms(data.catalogLatency), "Request (including observable preload) to first settled result"],
    ["Backend readiness wait", ms(data.serviceWait), "Service gate wait on the first observed catalog response"],
    ["Auth settled", ms(data.authSettled), "First session restoration result"],
    ["Wallet settled", ms(data.walletSettled), "First balance result, including failure"],
  ];
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <main className="devfb devstartup" id="startup-performance-page" aria-label="Performance">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>Performance</h1>
            </div>
          </PanelHeader>
        </header>
        <div className="devstartup-content">
          <div className="devperf-session">
            <div>
              <h2>Current session</h2>
              <p>Measurements stay in this browser tab until reload. No timing data is uploaded.</p>
            </div>
            <button type="button" className="devfb-btn" onClick={exportSession}>Export JSON</button>
          </div>
          <section aria-labelledby="devperf-startup-heading">
            <h2 id="devperf-startup-heading">Startup performance</h2>
            <p>A reload may still hit a cold backend; compare the service gate wait, API latency and lobby paint independently.</p>
          <dl className="devstartup-grid">
            {metrics.map(([label, value, hint]) => <div className="devstartup-metric" key={label}>
              <dt>{label}</dt><dd>{value}</dd><small>{hint}</small>
            </div>)}
          </dl>
          <p>Except durations explicitly labeled latency or wait, times are relative to the start of navigation. Unavailable means the measurement has not completed or this browser did not expose it.</p>
          </section>
          <GamePerformanceSection visits={session.visits} onClear={() => { history.length = 0; setSession(read()); }} />
        </div>
      </main>
    </Modal>
  );
}
