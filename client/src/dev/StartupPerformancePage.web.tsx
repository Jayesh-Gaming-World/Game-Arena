import { useEffect, useState } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import type { StartupPerformancePageProps } from "./StartupPerformancePage";
import { readStartupMetrics } from "./startupMetrics";
import "./feedbacks.css";
import "./startupPerformance.css";

const read = () => readStartupMetrics(typeof performance === "undefined" ? undefined : performance, typeof window === "undefined" ? "" : window.location.origin);
const ms = (value: number | null) => value === null ? "Unavailable" : value.toLocaleString() + " ms";

export function StartupPerformancePage({ onBack, onClose }: StartupPerformancePageProps) {
  const [data, setData] = useState(read);
  useEffect(() => {
    // Only read the local browser timeline while this page is open.
    const timer = setInterval(() => { if (!document.hidden) setData(read()); }, 1000);
    return () => clearInterval(timer);
  }, []);
  const metrics = [
    ["Navigation", data.navigation, "Navigation type, not proof of a cold backend"],
    ["HTML delivery", data.htmlDelivery, "Browser transfer evidence"],
    ["Lobby paint", ms(data.lobbyPaint), "First visible catalog frame; warm target ≤ 1,000 ms"],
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
      <main className="devfb devstartup" id="startup-performance-page" aria-label="Startup Performance">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>Startup Performance</h1>
            </div>
          </PanelHeader>
        </header>
        <div className="devstartup-content">
          <p>Current browser navigation only. No timing data is uploaded. A reload may still hit a cold backend; compare the service gate wait, API latency and lobby paint independently.</p>
          <dl className="devstartup-grid">
            {metrics.map(([label, value, hint]) => <div className="devstartup-metric" key={label}>
              <dt>{label}</dt><dd>{value}</dd><small>{hint}</small>
            </div>)}
          </dl>
          <p>Except durations explicitly labeled latency or wait, times are relative to the start of navigation. Unavailable means the measurement has not completed or this browser did not expose it.</p>
        </div>
      </main>
    </Modal>
  );
}
