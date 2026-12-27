import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import type { GameStatus } from "../gameAvailability";
import { formatDuration, GAME_LABELS } from "../presence/presenceModel";
import type { GameManagementPageProps } from "./GameManagementPage";
import {
  gameManagementErrorMessage, listGameStats, listGameStatuses, updateGameStatus,
  type GameStats, type GameStatsPeriod, type GameStatsResponse, type GameStatusEntry,
} from "./gameManagementApi";
import "./feedbacks.css";
import "./gameManagement.css";

const REFRESH_MS = 10_000;
const STATUS_FILTER_KEY = "arena-games-control-status-filter";
type StatusFilter = GameStatus | "all";
const statusLabels: Record<GameStatus, string> = { active: "Active", archived: "Archived", suspended: "Suspended" };
const periodLabels: Record<GameStatsPeriod, string> = {
  "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", all: "All time",
};

const count = (value: number) => value.toLocaleString();
const coins = (value: number) => `${count(value)} AC`;
const statsFields: { key: Exclude<keyof GameStats, "slug">; label: string; format: (value: number) => string }[] = [
  { key: "active_players", label: "Playing now", format: count },
  { key: "play_seconds", label: "Play time", format: formatDuration },
  { key: "unique_players", label: "Unique players", format: count },
  { key: "longest_session_seconds", label: "Longest session", format: formatDuration },
  { key: "median_session_seconds", label: "Median session", format: formatDuration },
  { key: "sessions", label: "Sessions", format: count },
  { key: "returning_players", label: "Returning players", format: count },
  { key: "ac_earned", label: "AC earned", format: coins },
  { key: "ac_spent", label: "AC spent", format: coins },
];

function gameName(slug: string) {
  return GAME_LABELS[slug.replaceAll("-", "_")] ?? slug;
}

function readStatusFilter(): StatusFilter {
  try {
    const saved = localStorage.getItem(STATUS_FILTER_KEY);
    if (saved === "active" || saved === "archived" || saved === "suspended") return saved;
  } catch {
    // Games Control still works when browser storage is unavailable.
  }
  return "all";
}

function GameRow({ game, stats, visible, onSave }: {
  game: GameStatusEntry;
  stats?: GameStats;
  visible: boolean;
  onSave: (slug: string, status: GameStatus) => Promise<void>;
}) {
  const name = gameName(game.slug);
  const [draft, setDraft] = useState<GameStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const nextStatus = draft ?? game.status;
  const changed = nextStatus !== game.status;

  async function save() {
    if (saving || !changed) return;
    setSaving(true);
    setError("");
    try {
      await onSave(game.slug, nextStatus);
      setDraft(null);
      setSaved(true);
    } catch (failure) {
      setError(gameManagementErrorMessage(failure, "save the status"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="devgc-row" data-game={game.slug} hidden={!visible}>
      <div className="devgc-game-title">
        <h2>{name}</h2>
        <span className="devfb-status" data-game-status={game.status}>{statusLabels[game.status]}</span>
      </div>
      <dl className="devgc-metrics">
        {statsFields.map(({ key, label, format }) => {
          const value = stats?.[key];
          return (
            <div key={key} data-metric={key}>
              <dt>{label}</dt>
              <dd>{value == null
                ? <><span aria-hidden="true">—</span><span className="devfb-sr">Unavailable</span></>
                : format(value)}</dd>
            </div>
          );
        })}
      </dl>
      <div className="devgc-actions">
        <label className="devfb-field">
          <span>Status</span>
          <select
            aria-label={`${name} status`}
            value={nextStatus}
            disabled={saving}
            onChange={event => {
              setDraft(event.currentTarget.value as GameStatus);
              setError("");
              setSaved(false);
            }}
          >
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="devfb-btn devfb-primary"
          disabled={saving || !changed}
          aria-label={`Save ${name} status`}
          onClick={() => void save()}
        >{saving ? "Saving…" : "Save"}</button>
        {game.status !== "suspended" ? (
          <a className="devgc-link" href={`/?game=${encodeURIComponent(game.slug)}`} target="_blank" rel="noreferrer">
            <span aria-hidden="true">↗</span> Play link<span className="devfb-sr">{` for ${name} (opens in a new tab)`}</span>
          </a>
        ) : null}
      </div>
      {error ? <p className="devgc-row-error" role="alert">{error}</p>
        : saved ? <p className="devgc-saved" role="status">Status saved.</p> : null}
    </li>
  );
}

export function GameManagementPage({ apiBase, token, onBack, onClose, onGameStatusChange }: GameManagementPageProps) {
  const [games, setGames] = useState<GameStatusEntry[] | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(readStatusFilter);
  const [period, setPeriod] = useState<GameStatsPeriod>("24h");
  const [report, setReport] = useState<GameStatsResponse | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [statsError, setStatsError] = useState("");
  const [statsLoading, setStatsLoading] = useState(false);
  const [updated, setUpdated] = useState<Date | null>(null);
  const catalogRequest = useRef(0);
  const statsRequest = useRef(0);

  const refreshCatalog = useCallback(async () => {
    const id = ++catalogRequest.current;
    try {
      const data = await listGameStatuses(apiBase);
      if (id !== catalogRequest.current) return;
      setGames(data.games);
      setCatalogError("");
    } catch (failure) {
      if (id !== catalogRequest.current) return;
      setCatalogError(gameManagementErrorMessage(failure, "load statuses"));
    }
  }, [apiBase]);

  const refreshStats = useCallback(async () => {
    const id = ++statsRequest.current;
    setStatsLoading(true);
    try {
      const data = await listGameStats(apiBase, token, period);
      if (id !== statsRequest.current) return;
      setReport(data);
      setStatsError("");
      setUpdated(new Date());
    } catch (failure) {
      if (id !== statsRequest.current) return;
      setStatsError(gameManagementErrorMessage(failure, "load statistics"));
    } finally {
      if (id === statsRequest.current) setStatsLoading(false);
    }
  }, [apiBase, token, period]);

  useEffect(() => {
    void refreshCatalog();
    return () => { catalogRequest.current++; };
  }, [refreshCatalog]);

  useEffect(() => {
    void refreshStats();
    return () => { statsRequest.current++; };
  }, [refreshStats]);

  function changeStatusFilter(value: StatusFilter) {
    setStatusFilter(value);
    try {
      localStorage.setItem(STATUS_FILTER_KEY, value);
    } catch {
      // Filtering remains available for the current page.
    }
  }

  function refresh() {
    void refreshCatalog();
    void refreshStats();
  }

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") {
        void refreshCatalog();
        void refreshStats();
      }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshCatalog, refreshStats]);

  async function save(slug: string, status: GameStatus) {
    const saved = await updateGameStatus(apiBase, token, slug, status);
    catalogRequest.current++;
    setGames(previous => previous?.map(game => game.slug === saved.slug ? saved : game) ?? [saved]);
    onGameStatusChange?.(saved.slug, saved.status);
    void refreshCatalog();
  }

  const query = search.trim().toLocaleLowerCase();
  const matchingSlugs = new Set(games?.filter(game =>
    (statusFilter === "all" || game.status === statusFilter)
      && gameName(game.slug).toLocaleLowerCase().includes(query),
  ).map(game => game.slug));
  const currentReport = report?.period === period ? report : null;
  const byGame = new Map(currentReport?.games.map(stats => [stats.slug, stats]));
  const trackedSince = currentReport?.tracked_since ? new Date(currentReport.tracked_since) : null;
  const trackedDate = trackedSince && Number.isFinite(trackedSince.getTime()) ? trackedSince.toLocaleDateString() : null;
  const statusText = updated && currentReport ? updated.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <main className="devfb devgc" id="dev-games-control" aria-label="Games Control">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>Games Control</h1>
            </div>
          </PanelHeader>
        </header>
        <div className="devgc-toolbar">
          <label className="devfb-field devgc-search">
            <span>Search games</span>
            <input type="search" value={search} onChange={event => setSearch(event.currentTarget.value)} />
          </label>
          <label className="devfb-field">
            <span>Filter by status</span>
            <select value={statusFilter} data-active={statusFilter !== "all"} onChange={event => changeStatusFilter(event.currentTarget.value as StatusFilter)}>
              <option value="all">All statuses</option>
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="devfb-field">
            <span>Stats period</span>
            <select value={period} onChange={event => setPeriod(event.currentTarget.value as GameStatsPeriod)}>
              {Object.entries(periodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="devfb-btn" disabled={statsLoading} onClick={refresh} aria-label="Refresh game statistics">
            <span aria-hidden="true">↻</span> Refresh
          </button>
          {statusText ? <span className="devgc-updated">Updated {statusText}</span> : null}
        </div>
        <div className="devgc-content">
          <p className="devgc-note">
            <strong>Active</strong> appears in the Arena. <strong>Archived</strong> is playable by link only. <strong>Suspended</strong> disables play.
          </p>
          <p className="devgc-note">
            Play time and sessions use browser activity{trackedDate ? ` tracked since ${trackedDate}` : ""}. AC earned uses game-linked awards. A dash means the metric is unavailable.
          </p>
          {catalogError ? <p className="devfb-banner" data-tone="error" role="alert">{catalogError}</p> : null}
          {statsError ? <p className="devfb-banner" data-tone="error" role="alert">{statsError}</p> : null}
          {games?.length ? (
            <>
              <ul className="devgc-list" aria-label="Games" hidden={matchingSlugs.size === 0}>
                {games.map(game => (
                  <GameRow key={game.slug} game={game} stats={byGame.get(game.slug)} visible={matchingSlugs.has(game.slug)} onSave={save} />
                ))}
              </ul>
              {matchingSlugs.size === 0 ? (
                <div className="devgc-empty">
                  <p role="status">No games match these filters.</p>
                  <button type="button" className="devfb-btn" onClick={() => { setSearch(""); changeStatusFilter("all"); }}>
                    Clear filters
                  </button>
                </div>
              ) : null}
            </>
          ) : games ? <p>No games available.</p>
            : !catalogError ? <p role="status">Loading games…</p> : null}
        </div>
      </main>
    </Modal>
  );
}
