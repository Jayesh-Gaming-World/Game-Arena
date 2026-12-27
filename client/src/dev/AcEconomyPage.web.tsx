import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal } from "react-native";
import { PanelClose } from "../PanelHeader";
import { economyErrorMessage, loadEconomy } from "./acEconomyApi";
import type { AcEconomyPageProps } from "./AcEconomyPage";
import {
  areaPath, BOOST_SIGNALS, bucketNote, BUCKET_TONES, CHALLENGE_SIGNALS, changeSummary, chartGeometry, DASH, dayLabel, delta, gameName,
  HEALTHY_SINK, linePath, maybe, median, number, oneDecimal, percent, PERIODS, playTime, pointLabel, signed, sinkGauge, stackParts,
  trendInsight, TYPE_TONES, weekdayLabel, windowLabel,
  type ChallengeSupply, type EconomyReport, type Period, type Tone,
} from "./acEconomyModel";
import "./feedbacks.css";
import "./acEconomy.css";

// Coming back from the Arena Boost sliders keeps the window that was being read.
let keptPeriod: Period = "7d";
const TOP_GAMES = 5;
const TOP_CHALLENGES = 8;
const SOURCES = [
  { key: "daily_challenges", name: "Daily challenges", hint: "Steady daily faucet", tone: "mint" },
  { key: "extra_challenges", name: "Extra challenges", hint: "Three more Fast Hoops quests a day", tone: "gold" },
  { key: "badges", name: "Badges", hint: "One-time spikes", tone: "violet" },
] as const;

const Tag = ({ tone, dot, children }: { tone: Tone; dot?: boolean; children: ReactNode }) =>
  <span className={"eco-tag eco-t-" + tone + (dot ? " eco-dot" : "")}>{children}</span>;

const Section = ({ n }: { n: number }) => <span className="eco-n">{n}</span>;

export function AcEconomyPage({ apiBase, token, onBack, onClose, onEditPrices }: AcEconomyPageProps) {
  const [period, setPeriod] = useState<Period>(keptPeriod);
  const [report, setReport] = useState<EconomyReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    setError("");
    setLoading(true);
    try {
      const next = await loadEconomy(apiBase, token, period);
      if (request.current === mine) setReport(next);
    } catch (failure) {
      // Figures from another window must not sit under this one's name.
      if (request.current === mine) { setReport(null); setError(economyErrorMessage(failure)); }
    } finally {
      if (request.current === mine) setLoading(false);
    }
  }, [apiBase, token, period]);
  useEffect(() => { keptPeriod = period; void load(); }, [period, load]);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <div className="devfb devecon" id="dev-ac-economy">
        <header className="eco-bar">
          <button type="button" className="devfb-btn eco-back" onClick={onBack} aria-label="Back to Developer tools">
            <span aria-hidden="true">←</span><em>Developer</em>
          </button>
          <h1>AC Economy</h1>
          <div className="eco-controls">
            <div className="eco-seg" role="group" aria-label="Period">
              {PERIODS.map(item => (
                <button type="button" key={item.id} aria-pressed={period === item.id} onClick={() => setPeriod(item.id)}>{item.label}</button>
              ))}
            </div>
            <button type="button" className="devfb-btn devfb-primary eco-sliders" onClick={() => onEditPrices()}>Arena Boost sliders →</button>
          </div>
          <div className="eco-close"><PanelClose label="Close developer tools" onClose={onClose} /></div>
        </header>

        <main className="eco-scroll" aria-busy={loading}>
          <div className="eco-page">
            {error ? (
              <div className="devfb-banner" data-tone="error" role="alert">
                <span>{error}</span>
                <button type="button" className="devfb-btn" onClick={() => void load()}>Try again</button>
              </div>
            ) : null}
            {!report && !error ? <p role="status" className="eco-muted">Loading the AC economy…</p> : null}
            {report ? <Report key={report.period} report={report} stale={report.period !== period} onEditPrices={onEditPrices} /> : null}
          </div>
        </main>
      </div>
    </Modal>
  );
}

function Report({ report, stale, onEditPrices }: { report: EconomyReport; stale: boolean; onEditPrices: (game?: string) => void }) {
  const labels = windowLabel(report);
  return (
    <div className="eco-report" data-period={report.period} data-stale={stale}>
      <p className="eco-sub">
        <b>{labels.range}</b><span>{labels.compared}</span><span>Boosts are Solo-only</span>
      </p>
      <Health report={report} />
      <Trend report={report} />
      <Supply report={report} />
      <Demand report={report} onEditPrices={onEditPrices} />
      <p className="eco-foot">
        Days are Pacific time. Balances and prices are current. Active players played, earned, spent or tried to buy in the window.
      </p>
    </div>
  );
}

function Health({ report }: { report: EconomyReport }) {
  const { kpis, window } = report;
  const gauge = sinkGauge(kpis.sink_ratio);
  const liquidity = kpis.wallet_liquidity;
  const change = (value: number | null) => {
    const shown = delta(value);
    if (!shown) return <span className="eco-s">{report.period === "all" ? "All time" : "No prior data to compare"}</span>;
    const prior = report.period === "24h" ? "24h" : window.days + "d";
    return <span className="eco-s"><Tag tone={shown.tone}>{shown.text}</Tag> vs prior {prior}</span>;
  };
  return (
    <>
      <h2 className="eco-label"><Section n={1} />Economy health</h2>
      <section className="eco-kpis" aria-label="Economy health">
        <div className="eco-kpi eco-t-mint" data-kpi="minted">
          <span className="eco-k">AC Minted · Supply</span>
          <span className="eco-v">{number(kpis.ac_minted)}<small>AC</small></span>
          {change(kpis.minted_delta_pct)}
          <span className="eco-s2">Challenges + badges claimed</span>
        </div>
        <div className="eco-kpi eco-t-sky" data-kpi="spent">
          <span className="eco-k">AC Spent · Demand</span>
          <span className="eco-v">{number(kpis.ac_spent)}<small>AC</small></span>
          {change(kpis.spent_delta_pct)}
          <span className="eco-s2">{number(kpis.boost_purchases)} boost {kpis.boost_purchases === 1 ? "purchase" : "purchases"}</span>
        </div>
        <div className="eco-kpi eco-t-amber eco-wide" data-kpi="sink">
          <span className="eco-k">Net Flow &amp; Sink Ratio</span>
          <span className="eco-v">{signed(kpis.net_flow)}<small>AC net</small></span>
          <div className="eco-gauge" role="img" aria-label={gauge.label + ". " + gauge.verdict + ". Healthy is 60 to 85%."}>
            <i className="eco-zone" style={{ left: HEALTHY_SINK.low * 100 + "%", width: (HEALTHY_SINK.high - HEALTHY_SINK.low) * 100 + "%" }} />
            <i className="eco-fill" style={{ width: gauge.fill + "%" }} />
            {kpis.sink_ratio === null ? null : <i className="eco-mark" style={{ left: gauge.fill + "%" }} />}
          </div>
          <div className="eco-glab"><span>0%</span><span className="eco-gz">Target 60–85%</span><span>100%</span></div>
          <span className="eco-s">{gauge.label}</span>
          <span><Tag tone={gauge.tone} dot>{gauge.verdict}</Tag></span>
        </div>
        <div className="eco-kpi eco-t-gold" data-kpi="ease">
          <span className="eco-k">Earning Ease</span>
          <span className="eco-v">{maybe(kpis.earning_ease.ac_per_10m_median, oneDecimal)}<small>AC / 10 min</small></span>
          <span className="eco-s">median per player</span>
          <span className="eco-s2">{maybe(kpis.earning_ease.ac_per_active_player_day, oneDecimal)} AC / active player / day</span>
        </div>
        <div className="eco-kpi eco-t-violet" data-kpi="liquidity">
          <span className="eco-k">Wallet Liquidity</span>
          <span className="eco-v">{maybe(liquidity.median_balance)}<small>AC median</small></span>
          <span className="eco-s">{maybe(liquidity.p90_balance)} AC p90</span>
          <span className="eco-s2">
            {liquidity.pct_can_afford_boost === null ? "No active wallets yet"
              : percent(liquidity.pct_can_afford_boost) + " of " + number(liquidity.active_wallets) + " active players can afford ≥ 1 boost"}
          </span>
        </div>
      </section>
    </>
  );
}

function useWidth(): [(node: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    setWidth(node.clientWidth);
    observer.current = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.current.observe(node);
  }, []);
  return [ref, width];
}

function Trend({ report }: { report: EconomyReport }) {
  const [ref, width] = useWidth();
  const { trend, price_changes: changes, window } = report;
  const empty = !trend.some(point => point.minted || point.spent);
  const height = width < 560 ? 210 : 270;
  const chart = chartGeometry(trend, width || 320, height);
  const insight = trendInsight(trend, changes, window.bucket);
  const unit = window.bucket === "hour" ? "Hourly" : window.bucket === "week" ? "Weekly" : "Daily";
  const marks = changes.map(change => ({ change, x: chart.xs[trend.findIndex(point => point.date === change.date)] }))
    .filter((mark): mark is { change: typeof mark.change; x: number } => mark.x !== undefined);
  const newest = marks[marks.length - 1];
  const flag = newest ? "Boost prices tuned (" + dayLabel(newest.change.changed_at) + ")" : "";
  const flagWidth = flag.length * 6.4 + 18;
  return (
    <section className="eco-card" aria-labelledby="eco-trend-title">
      <div className="eco-card-h">
        <h2 id="eco-trend-title"><Section n={2} />{unit} Supply vs. Demand</h2>
        <div className="eco-legend">
          <span><i className="eco-l-mint" />AC Minted</span><span><i className="eco-l-sky" />AC Spent</span><span><i className="eco-l-mark" />Price change</span>
        </div>
      </div>
      <div className="eco-chart" ref={ref}>
        {empty ? (
          <p className="eco-empty">No AC earned or spent in this window yet.</p>
        ) : width ? (
          <svg width={width} height={height} viewBox={"0 0 " + width + " " + height} role="img"
            aria-label={unit + " AC minted and spent, " + trend.length + " points, " + changes.length + " price changes"}>
            <defs>
              <linearGradient id="eco-mint" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#6fe3a1" stopOpacity=".3" /><stop offset="1" stopColor="#6fe3a1" stopOpacity="0" /></linearGradient>
              <linearGradient id="eco-sky" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#7cc8ff" stopOpacity=".3" /><stop offset="1" stopColor="#7cc8ff" stopOpacity="0" /></linearGradient>
            </defs>
            {chart.ticks.map(tick => (
              <g key={tick.value}>
                <line className="eco-grid" x1={chart.left} x2={chart.right} y1={tick.y} y2={tick.y} />
                <text className="eco-axis" x={chart.left - 8} y={tick.y + 4} textAnchor="end">{number(tick.value)}</text>
              </g>
            ))}
            <path d={areaPath(chart.xs, chart.minted, chart.bottom)} fill="url(#eco-mint)" />
            <path d={areaPath(chart.xs, chart.spent, chart.bottom)} fill="url(#eco-sky)" />
            {marks.map((mark, index) => <line key={index} className="eco-marker" data-marker={mark.change.date} x1={mark.x} x2={mark.x} y1={chart.top - 6} y2={chart.bottom} />)}
            {(["minted", "spent"] as const).map(series => (
              <g key={series} className={"eco-series eco-" + series}>
                <path d={linePath(chart.xs, chart[series])} />
                {trend.length <= 31 ? chart.xs.map((x, index) => <circle key={index} cx={x} cy={chart[series][index]} r={3.5} />) : null}
                {chart.values ? chart.xs.map((x, index) => {
                  // The higher line writes above its point and the lower one below, so they never collide.
                  const other = series === "minted" ? "spent" : "minted";
                  const above = chart[series][index]! < chart[other][index]! || (chart[series][index] === chart[other][index] && series === "minted");
                  const y = chart[series][index]! + (above ? -9 : 17);
                  return <text key={index} x={x} y={Math.min(chart.bottom - 4, y)} textAnchor="middle">{number(trend[index]![series])}</text>;
                }) : null}
              </g>
            ))}
            {chart.labels.map(index => (
              <g key={index}>
                <text className="eco-axis eco-x" x={chart.xs[index]} y={chart.bottom + 16} textAnchor="middle">{pointLabel(trend[index]!.date, window.bucket)}</text>
                {window.bucket === "day" && trend.length <= 8 ? <text className="eco-axis" x={chart.xs[index]} y={chart.bottom + 29} textAnchor="middle">{weekdayLabel(trend[index]!.date)}</text> : null}
              </g>
            ))}
            {newest ? (
              <g className="eco-flag" transform={"translate(" + Math.max(chart.left, Math.min(chart.right - flagWidth, newest.x - flagWidth / 2)) + ",0)"}>
                <rect width={flagWidth} height={18} rx={9} />
                <text x={flagWidth / 2} y={13} textAnchor="middle">{flag}</text>
              </g>
            ) : null}
          </svg>
        ) : null}
      </div>
      {changes.length ? (
        <ul className="eco-changes" aria-label="Price changes">
          {changes.slice(-4).reverse().map(change => (
            <li key={change.changed_at}><b>{dayLabel(change.changed_at)}</b> {changeSummary(change)}</li>
          ))}
        </ul>
      ) : null}
      {insight ? <p className="eco-insight">↗ {insight}</p> : null}
    </section>
  );
}

function Supply({ report }: { report: EconomyReport }) {
  const [allGames, setAllGames] = useState(false);
  const [allRows, setAllRows] = useState(false);
  const [type, setType] = useState<"" | ChallengeSupply["type"]>("");
  const { by_source: sources, by_game: games, wallet_buckets: buckets, per_challenge: challenges } = report.supply;
  const liquidity = report.kpis.wallet_liquidity;
  const shownGames = allGames ? games : games.slice(0, TOP_GAMES);
  const hidden = games.slice(shownGames.length);
  const hiddenRate = median(hidden.flatMap(game => game.ac_per_10m === null ? [] : [game.ac_per_10m]));
  const topRate = Math.max(1, ...games.map(game => game.ac_per_10m ?? 0));
  const matching = challenges.filter(item => !type || item.type === type);
  const rows = allRows ? matching : matching.slice(0, TOP_CHALLENGES);
  const rest = matching.slice(rows.length);
  const sum = (list: ChallengeSupply[], key: "claims" | "ac_minted") => list.reduce((total, item) => total + item[key], 0);
  const cheapest = liquidity.cheapest_boost;
  const rich = buckets[buckets.length - 1]!;
  const challengeGame = (item: ChallengeSupply) =>
    item.type === "badge" ? "Badge · " + gameName(item.game) : (item.id in ARENA_IDS ? "Arena " + item.type + " · " : "") + gameName(item.game);

  return (
    <>
      <h2 className="eco-label"><Section n={3} />Supply breakdown · How easy is it to earn AC?</h2>
      <div className="eco-two">
        <section className="eco-card" aria-labelledby="eco-source-title">
          <div className="eco-card-h"><h2 id="eco-source-title">By Source</h2><span className="eco-note">{number(report.kpis.ac_minted)} AC minted</span></div>
          <div className="eco-src">
            <div className="eco-stack">
              {stackParts(SOURCES.map(source => sources[source.key].ac)).map(part => <i key={part.index} className={"eco-t-" + SOURCES[part.index]!.tone} style={{ width: part.width + "%" }} />)}
            </div>
            {SOURCES.map(source => {
              const share = sources[source.key];
              return (
                <div key={source.key} className={"eco-srcrow eco-t-" + source.tone} data-source={source.key}>
                  <span className="eco-sw" />
                  <span className="eco-nm">{source.name}</span>
                  <span className="eco-amt">{number(share.ac)} AC · {percent(share.pct)}</span>
                  <span className="eco-bar2"><i style={{ width: share.pct + "%" }} /></span>
                  <span className="eco-sub2">{source.hint} · {number(share.claims)} {source.key === "badges" ? "unlocks" : "claims"}</span>
                </div>
              );
            })}
          </div>
        </section>
        <section className="eco-card" aria-labelledby="eco-games-title">
          <div className="eco-card-h">
            <h2 id="eco-games-title">By Game · AC Farm Detector</h2>
            <span className="eco-note">{allGames ? "All " + games.length : "Top " + TOP_GAMES + " of " + games.length} games · sorted by AC / 10 min</span>
          </div>
          <table className="eco-table eco-games">
            <thead><tr><th>Game</th><th className="eco-num">AC earned</th><th className="eco-num">Play time</th><th>AC / 10 min</th><th>Flag</th></tr></thead>
            <tbody>
              {shownGames.map(game => (
                <tr key={game.game} data-game={game.game}>
                  <td className="eco-name">{gameName(game.game)}</td>
                  <td className="eco-num" data-label="AC earned">{number(game.ac_earned)}</td>
                  <td className="eco-num" data-label="Play time">{playTime(game.play_seconds)}</td>
                  <td className="eco-rate" data-label="AC / 10 min">
                    <span className="eco-mini" aria-hidden="true"><i style={{ width: (game.ac_per_10m ?? 0) * 100 / topRate + "%" }} /></span>
                    <b>{maybe(game.ac_per_10m, oneDecimal)}</b>
                  </td>
                  <td className="eco-flagcell">{game.high_faucet ? <Tag tone="amber" dot>High faucet</Tag> : <span className="eco-muted">{DASH}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hidden.length ? (
            <p className="eco-more">
              Other {hidden.length} games · {number(hidden.reduce((total, game) => total + game.ac_earned, 0))} AC
              {hiddenRate === null ? "" : " · median " + oneDecimal(hiddenRate) + " AC / 10 min"}
            </p>
          ) : null}
          <button type="button" className="devfb-btn eco-toggle" aria-expanded={allGames} onClick={() => setAllGames(!allGames)}>
            {allGames ? "Show top " + TOP_GAMES : "Show all " + games.length + " games"}
          </button>
        </section>
      </div>

      <section className="eco-card" aria-labelledby="eco-wallet-title">
        <div className="eco-card-h">
          <h2 id="eco-wallet-title">Stored Supply · Wallet Balance Buckets</h2>
          <span className="eco-note">Unspent AC across active wallets · median {maybe(liquidity.median_balance)} AC · p90 {maybe(liquidity.p90_balance)} AC</span>
        </div>
        <div className="eco-stack eco-bstack">
          {stackParts(buckets.map(bucket => bucket.players)).map(part => <i key={part.index} className={"eco-t-" + BUCKET_TONES[part.index]} style={{ width: part.width + "%" }} />)}
        </div>
        <div className="eco-bk">
          {buckets.map((bucket, index) => {
            const note = bucketNote(bucket, index, liquidity.median_balance);
            return (
              <div key={bucket.bucket} className={"eco-b eco-t-" + BUCKET_TONES[index]} data-bucket={bucket.bucket}>
                <span className="eco-bh"><span className="eco-sw" />{bucket.bucket.replace("-", "–")} AC</span>
                <span className="eco-bp">{percent(bucket.pct_players)} <small>of players</small></span>
                <span className="eco-bs">{number(bucket.players)} {bucket.players === 1 ? "player" : "players"} · {number(bucket.ac_held)} AC</span>
                <span className="eco-bs">{percent(bucket.pct_ac_held)} of all AC held</span>
                {note ? <Tag tone={note.tone} dot>{note.text}</Tag> : null}
              </div>
            );
          })}
        </div>
        <p className="eco-bnote">
          {liquidity.pct_can_afford_boost === null ? "No active wallets in this window yet." : (
            <>
              <b>{percent(liquidity.pct_can_afford_boost)}</b> of active players hold at least {cheapest.cost_ac} AC, enough for the cheapest
              boost ({cheapest.label} · {gameName(cheapest.game)}). The {percent(rich.pct_players)} holding 500+ AC have {percent(rich.pct_ac_held)} of all stored AC.
            </>
          )}
        </p>
      </section>

      <section className="eco-card" aria-labelledby="eco-challenge-title">
        <div className="eco-card-h">
          <h2 id="eco-challenge-title">Per-Challenge &amp; Badge Supply</h2>
          <span className="eco-note">Showing {rows.length} of {matching.length} · sorted by AC minted ↓</span>
        </div>
        <div className="eco-filter" role="group" aria-label="Challenge type">
          {(["", "daily", "extra", "badge"] as const).map(id => (
            <button type="button" key={id || "all"} aria-pressed={type === id} onClick={() => setType(id)}>
              {id ? TYPE_TONES[id].label : "All"}
            </button>
          ))}
        </div>
        <table className="eco-table eco-rows eco-challenges">
          <thead>
            <tr>
              <th>Challenge / Badge &amp; game</th><th>Type</th><th className="eco-num">Reward</th><th className="eco-num">Claims / AC minted</th>
              <th className="eco-num">Claim rate<small>% of active players</small></th><th className="eco-num">Avg mins to earn</th><th>Signal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(item => (
              <tr key={(item.game ?? "arena") + "/" + item.id} data-challenge={item.id}>
                <td className="eco-name"><b>{item.title}</b><small>{challengeGame(item)}</small></td>
                <td className="eco-type" data-label="Type"><Tag tone={TYPE_TONES[item.type].tone}>{TYPE_TONES[item.type].label}</Tag></td>
                <td className="eco-num eco-cost">{item.reward_ac} AC</td>
                <td className="eco-num" data-label="Claims / minted">{number(item.claims)} · {number(item.ac_minted)} AC</td>
                <td className="eco-num" data-label="Claim rate">{maybe(item.claim_rate_pct, percent)}</td>
                <td className="eco-num" data-label="Avg mins to earn">{maybe(item.avg_mins_to_earn, oneDecimal)}</td>
                <td className="eco-signal"><Tag tone={CHALLENGE_SIGNALS[item.signal].tone} dot>{CHALLENGE_SIGNALS[item.signal].label}</Tag></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="eco-more">
          {rest.length ? "Other " + rest.length + " · " + number(sum(rest, "claims")) + " claims · " + number(sum(rest, "ac_minted")) + " AC minted. " : ""}
          Total {number(sum(matching, "claims"))} claims · {number(sum(matching, "ac_minted"))} AC minted
        </p>
        {matching.length > TOP_CHALLENGES ? (
          <button type="button" className="devfb-btn eco-toggle" aria-expanded={allRows} onClick={() => setAllRows(!allRows)}>
            {allRows ? "Show top " + TOP_CHALLENGES : "Show all " + matching.length}
          </button>
        ) : null}
        <Rules rules={[CHALLENGE_SIGNALS.too_easy, CHALLENGE_SIGNALS.healthy, CHALLENGE_SIGNALS.hard, CHALLENGE_SIGNALS.low_data]} />
        <p className="eco-bnote">Daily and extra claim rates are per player per day offered. Badge rates are the share of active players who hold the badge.</p>
      </section>
    </>
  );
}

// The arena's own daily and extra quests, which are not named after a game.
const ARENA_IDS: Record<string, true> = Object.fromEntries(
  ["shoot_20", "make_10", "streak_4", "games_2", "make_15", "shoot_10", "make_5", "streak_2", "games_1", "shoot_15"].map(id => [id, true]));

const Rules = ({ rules }: { rules: { label: string; tone: Tone; rule: string }[] }) => (
  <div className="eco-rules">
    {rules.map(rule => <div key={rule.label}><Tag tone={rule.tone}>{rule.label}</Tag>{rule.rule}</div>)}
  </div>
);

function Demand({ report, onEditPrices }: { report: EconomyReport; onEditPrices: (game?: string) => void }) {
  const boosts = report.demand.per_boost;
  return (
    <section className="eco-card" aria-labelledby="eco-demand-title">
      <div className="eco-card-h">
        <h2 id="eco-demand-title"><Section n={4} />Demand Breakdown · Per-Boost Pricing</h2>
        <span className="eco-note">{boosts.length} boosts · sorted by AC burned ↓</span>
      </div>
      <table className="eco-table eco-rows eco-boosts">
        <thead>
          <tr>
            <th>Boost &amp; game</th><th className="eco-num">Cost</th><th className="eco-num">Uses / AC burned</th>
            <th className="eco-num">Adoption<small>% of runs</small></th><th className="eco-num">Mins to afford</th>
            <th className="eco-num">Low-AC taps</th><th>Signal</th><th><span className="devfb-sr">Edit price</span></th>
          </tr>
        </thead>
        <tbody>
          {boosts.map(item => (
            <tr key={item.game + "/" + item.boost} data-boost={item.game + "/" + item.boost}>
              <td className="eco-name"><b>{item.label}</b><small>{gameName(item.game)}</small></td>
              <td className="eco-num eco-cost">{item.cost_ac} AC</td>
              <td className="eco-num" data-label="Uses / burned">{number(item.uses)} · {number(item.ac_burned)} AC</td>
              <td className="eco-num" data-label="Adoption">{maybe(item.adoption_pct, percent)}</td>
              <td className="eco-num" data-label="Mins to afford">{maybe(item.mins_to_afford, oneDecimal)}</td>
              <td className="eco-num" data-label="Low-AC taps">{number(item.low_ac_taps)}</td>
              <td className="eco-signal"><Tag tone={BOOST_SIGNALS[item.signal].tone} dot>{BOOST_SIGNALS[item.signal].label}</Tag></td>
              <td className="eco-action">
                <button type="button" className="eco-edit" aria-label={"Edit " + gameName(item.game) + " " + item.label + " price"} onClick={() => onEditPrices(item.game)}>Edit →</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Rules rules={[BOOST_SIGNALS.raise_cost, BOOST_SIGNALS.healthy, BOOST_SIGNALS.lower_cost, BOOST_SIGNALS.review_value, BOOST_SIGNALS.low_data]} />
    </section>
  );
}
