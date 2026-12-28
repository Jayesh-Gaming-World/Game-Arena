import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import {
  accountBadge, displaySpecs, filterPlayers, formatDuration, formatFreshness, playerIdentity, statusBadge,
  type ActivePlayer, type PlayerFilter,
} from "../presence/presenceModel";
import type { ActivePlayersPageProps } from "./ActivePlayersPage";
import { activePlayersErrorMessage, listActivePlayers, type ActivePlayersResponse } from "./activePlayersApi";
import "./feedbacks.css";
import "./activePlayers.css";

const REFRESH_MS = 10_000;

const FILTERS: { id: PlayerFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "playing", label: "Playing" },
  { id: "hanging_out", label: "Hanging Out" },
  { id: "1v1", label: "1v1" },
  { id: "dual", label: "Dual" },
  { id: "solo", label: "Solo" },
];

const DEVICE_GLYPH: Record<string, string> = { desktop: "🖥", mobile: "📱", tablet: "▭" };
const DEVICE_LABEL: Record<string, string> = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet" };

function initials(name: string) {
  const parts = name.replace(/^Guest\s+/i, "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

type TipPosition = { left: number; top: number; placement: "above" | "below" };

/** The parenthesised OAuth identity. Hover, keyboard focus or tap reveals the email in a fixed tooltip. */
function ActualName({ actualName, email }: { actualName: string; email: string | null }) {
  const tipId = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TipPosition | null>(null);

  useLayoutEffect(() => {
    if (!open || !email) return;
    const place = () => {
      const target = anchor.current?.getBoundingClientRect();
      const box = tip.current?.getBoundingClientRect();
      if (!target || !box) return;
      const margin = 8;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const left = Math.max(margin, Math.min(target.left + target.width / 2 - box.width / 2, width - box.width - margin));
      const below = target.bottom + 6;
      const fitsBelow = below + box.height <= height - margin;
      const top = fitsBelow ? below : Math.max(margin, target.top - box.height - 6);
      setPosition({ left, top, placement: fitsBelow ? "below" : "above" });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, email]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const outside = (event: PointerEvent) => {
      if (anchor.current && !anchor.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);

  if (!email) return <span className="devap-actual" data-email="false">({actualName})</span>;
  return (
    <span
      ref={anchor}
      className="devap-actual"
      data-email="true"
      tabIndex={0}
      title={email}
      aria-label={"(" + actualName + "), email " + email}
      aria-describedby={open ? tipId : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => { if (document.activeElement !== anchor.current) setOpen(false); }}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={(event) => { event.stopPropagation(); setOpen(true); }}
    >
      ({actualName})
      {open ? (
        <span
          ref={tip}
          id={tipId}
          role="tooltip"
          className="devap-email-tip"
          data-placement={position?.placement ?? "below"}
          style={position ? { left: position.left, top: position.top } : { left: 0, top: 0, visibility: "hidden" }}
        >
          <small>Email</small>{email}
        </span>
      ) : null}
    </span>
  );
}

function PlayerName({ player }: { player: ActivePlayer }) {
  const identity = playerIdentity(player);
  if (!identity.actualName) {
    return <span className="devap-name" title={identity.gameName}><span className="devap-game-name">{identity.gameName}</span></span>;
  }
  return (
    <span className="devap-name" data-identity="true">
      <span className="devap-game-name" title={identity.gameName}>{identity.gameName}</span>
      {" "}
      <ActualName actualName={identity.actualName} email={identity.email} />
    </span>
  );
}

function PlayerCard({ player, elapsed }: { player: ActivePlayer; elapsed: number }) {
  const specs = displaySpecs(player);
  const playing = player.activity_state === "playing";
  const guest = player.user_id === null || player.account_type === "guest";
  const activityWord = playing ? "In game" : "Here";
  return (
    <li className="devap-card" data-state={player.activity_state} data-mode={playing ? player.game_mode : "none"}>
      <div className="devap-who">
        <span className="devap-avatar" aria-hidden="true" data-guest={guest}>{initials(player.display_name)}</span>
        <div className="devap-who-text">
          <PlayerName player={player} />
          <span className="devap-account" data-guest={guest}>{accountBadge(player)}</span>
        </div>
      </div>
      <div className="devap-status">
        <span className="devap-badge" data-state={player.activity_state} data-mode={playing ? player.game_mode : "none"}>
          {statusBadge(player)}
        </span>
      </div>
      <div className="devap-time">
        <span className="devap-session"><small>Session</small> {formatDuration(player.session_duration_seconds + elapsed)}</span>
        <span className="devap-activity"><small>{activityWord}</small> {formatDuration(player.activity_duration_seconds + elapsed)}</span>
        <span className="devap-seen">seen {formatFreshness(player.last_seen_seconds_ago + elapsed)}</span>
      </div>
      <div className="devap-device">
        <div className="devap-device-line">
          <span className="devap-device-pill" data-device={player.device_type}>
            <span aria-hidden="true">{DEVICE_GLYPH[player.device_type] ?? "🖥"}</span> {DEVICE_LABEL[player.device_type] ?? player.device_type}
          </span>
          <span className="devap-os">{player.os_name} · {player.browser_name}</span>
        </div>
        {specs.screen ? <div className="devap-specs">{specs.screen}</div> : null}
        {specs.hardware.length ? (
          <div className="devap-specs devap-hardware">{specs.hardware.map((spec, index) => <span key={index}>{spec}</span>)}</div>
        ) : null}
      </div>
    </li>
  );
}

export function ActivePlayersPage({ apiBase, token, onBack, onClose }: ActivePlayersPageProps) {
  const [data, setData] = useState<ActivePlayersResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [filter, setFilter] = useState<PlayerFilter>("all");
  const [search, setSearch] = useState("");
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const next = await listActivePlayers(apiBase, token);
      if (id !== request.current) return;
      setData(next);
      setError("");
      setFetchedAt(Date.now());
      setNow(Date.now());
    } catch (failure) {
      if (id !== request.current) return;
      setError(activePlayersErrorMessage(failure));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [apiBase, token]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, load]);

  // Tick durations every second between refreshes.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const elapsed = Math.max(0, Math.floor((now - fetchedAt) / 1000));
  const players = data?.players ?? [];
  const visible = useMemo(() => filterPlayers(players, filter, search), [players, filter, search]);
  const summary = data?.summary;
  const loaded = data !== null;

  const stats: { label: string; value: number | undefined; tone: string; detail?: string; filter?: PlayerFilter }[] = [
    { label: "Total Online", value: summary?.total_online, tone: "online", filter: "all" },
    {
      label: "Playing Now", value: summary?.playing, tone: "playing", filter: "playing",
      detail: summary ? "Solo " + summary.solo + " · Dual " + summary.dual + " · 1v1 " + summary.one_v_one : undefined,
    },
    { label: "Hanging Out", value: summary?.hanging_out, tone: "hanging", filter: "hanging_out" },
    {
      label: "Desktop", tone: "devices",
      value: summary ? summary.desktop : undefined,
      detail: summary ? "Desktop " + summary.desktop + " · Mobile " + summary.mobile + (summary.tablet ? " · Tablet " + summary.tablet : "") : undefined,
    },
  ];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <div className="devfb devap" id="dev-active-players">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading devap-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>
                <span className="devap-live" data-live={loaded && !error} aria-hidden="true" />
                Active Players Online
              </h1>
              <span className="devfb-count" aria-live="polite">{loaded ? summary?.total_online ?? 0 : "…"}</span>
              <div className="devap-controls">
                <button
                  type="button"
                  className="devfb-btn devap-auto"
                  aria-pressed={autoRefresh}
                  onClick={() => setAutoRefresh((on) => !on)}
                  title={autoRefresh ? "Auto-refresh every 10 seconds" : "Auto-refresh is off"}
                >
                  <span className="devap-switch" aria-hidden="true" data-on={autoRefresh} />
                  <em className="devap-auto-label">Auto{autoRefresh ? " · 10s" : " off"}</em>
                </button>
                <button type="button" className="devfb-btn devfb-refresh" onClick={() => void load()} disabled={loading} aria-label="Refresh active players">
                  <span aria-hidden="true" className={loading ? "devfb-spin" : undefined}>↻</span><em>Refresh</em>
                </button>
              </div>
            </div>
          </PanelHeader>
        </header>

        <div className="devap-stats" role="group" aria-label="Online summary">
          {stats.map((stat) => {
            const content = (
              <>
                <span className="devap-stat-label">{stat.label}</span>
                <strong>{loaded ? stat.value ?? 0 : "…"}</strong>
                {stat.detail ? <small>{stat.detail}</small> : null}
              </>
            );
            return stat.filter ? (
              <button
                key={stat.label}
                type="button"
                className="devap-stat"
                data-tone={stat.tone}
                aria-pressed={filter === stat.filter}
                onClick={() => setFilter(filter === stat.filter && stat.filter !== "all" ? "all" : stat.filter!)}
              >
                {content}
              </button>
            ) : (
              <div key={stat.label} className="devap-stat" data-tone={stat.tone}>{content}</div>
            );
          })}
        </div>

        <div className="devap-filters">
          <div className="devap-pills" role="group" aria-label="Filter players">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="devap-pill"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <label className="devfb-field devap-search">
            <span className="devfb-sr">Search players</span>
            <input
              type="search"
              value={search}
              placeholder="Search name, OAuth name, email, game, device, OS or browser"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>

        {error ? (
          <div className="devfb-banner" data-tone="error" role="alert">
            <span>{error}</span>
            <button type="button" className="devfb-btn" onClick={() => void load()}>Try again</button>
          </div>
        ) : null}

        <div className="devap-list" aria-busy={loading}>
          {!loaded && !error ? (
            <div className="devap-empty" role="status"><span className="devfb-spinner" aria-hidden="true" />Loading active players…</div>
          ) : visible.length ? (
            <>
              <div className="devap-columns" aria-hidden="true">
                <span>Player</span><span>Status &amp; mode</span><span>Session</span><span>Device &amp; specs</span>
              </div>
              <ul className="devap-cards" aria-label="Active players">
                {visible.map((player) => <PlayerCard key={player.session_id} player={player} elapsed={elapsed} />)}
              </ul>
            </>
          ) : loaded ? (
            <div className="devap-empty" role="status">
              <span className="devap-empty-icon" aria-hidden="true">◎</span>
              <strong>{players.length ? "No players match this filter" : "No players online right now"}</strong>
              <span>{players.length ? "Try another filter or clear the search." : "Players appear here within a few seconds of opening Game Arena."}</span>
              {players.length ? (
                <button type="button" className="devfb-btn" onClick={() => { setFilter("all"); setSearch(""); }}>Clear filters</button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
