import { useCallback, useEffect, useState } from "react";
import { Modal } from "react-native";
import { GAME_BOOSTS, type BoostGame, type BoostId } from "../boosts/catalog";
import { PanelHeader } from "../PanelHeader";
import { boostPriceErrorMessage, listBoostPrices, saveBoostPrices } from "./arenaBoostApi";
import type { ArenaBoostPageProps } from "./ArenaBoostPage";
import {
  draftCost, gameTitle, groupByGame, pendingChanges, priceKey, resetAll, setDraft,
  type BoostPriceList, type Drafts,
} from "./arenaBoostModel";
import "./feedbacks.css";
import "./arenaBoost.css";

// Unsaved sliders survive closing and reopening the page.
let keptDrafts: Drafts = {};

export function ArenaBoostPage({ apiBase, token, onBack, onClose, initialGame = "" }: ArenaBoostPageProps) {
  const [list, setList] = useState<BoostPriceList | null>(null);
  const [drafts, setDrafts] = useState<Drafts>(keptDrafts);
  const [game, setGame] = useState(initialGame);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { keptDrafts = drafts; }, [drafts]);

  const load = useCallback(async () => {
    setError("");
    try {
      setList(await listBoostPrices(apiBase, token));
    } catch (failure) {
      setError(boostPriceErrorMessage(failure, "load"));
    }
  }, [apiBase, token]);
  useEffect(() => { void load(); }, [load]);

  const items = list?.boosts ?? [];
  const changes = pendingChanges(items, drafts);
  const atDefaults = items.every(item => draftCost(item, drafts) === item.default_cost);
  const edit = (next: Drafts) => { setDrafts(next); setNotice(""); };

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      setList(await saveBoostPrices(apiBase, token, changes));
      setDrafts({});
      setNotice(changes.length === 1 ? "Saved 1 price. It is live now." : "Saved " + changes.length + " prices. They are live now.");
    } catch (failure) {
      setError(boostPriceErrorMessage(failure, "save"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <div className="devfb devboost" id="dev-arena-boost">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>Arena Boost</h1>
              <span className="devfb-count">{list ? items.length : "…"}</span>
            </div>
          </PanelHeader>
        </header>

        <label className="devboost-filter">
          <span>Game</span>
          <select value={game} onChange={event => setGame(event.target.value)}>
            <option value="">All games</option>
            {[...new Set(items.map(item => item.game))].map(id => <option key={id} value={id}>{gameTitle(id)}</option>)}
          </select>
        </label>

        {error ? (
          <div className="devfb-banner" data-tone="error" role="alert">
            <span>{error}</span>
            {!list ? <button type="button" className="devfb-btn" onClick={() => void load()}>Try again</button> : null}
          </div>
        ) : null}

        <main className="devboost-scroll">
          {!list && !error ? <p role="status">Loading boost prices…</p> : null}
          {list ? groupByGame(items, game).map(group => (
            <section key={group.game} aria-labelledby={"devboost-" + group.game}>
              <h2 id={"devboost-" + group.game}>{group.title}</h2>
              <ul>
                {group.boosts.map(item => {
                  const cost = draftCost(item, drafts);
                  const known = GAME_BOOSTS[item.game as BoostGame]?.[item.boost as BoostId];
                  const name = known?.name ?? item.boost;
                  const label = group.title + " " + name;
                  return (
                    <li key={priceKey(item)} data-boost={priceKey(item)} data-changed={cost !== item.cost}>
                      <div className="devboost-name">
                        <strong>{name}</strong>
                        <small>{known?.hint}</small>
                        <small className="devboost-prices">Default {item.default_cost} AC · Live {item.cost} AC</small>
                      </div>
                      <output className="devboost-cost">{cost} AC</output>
                      <input
                        type="range" min={list.min} max={list.max} step={list.step} value={cost} disabled={saving}
                        aria-label={label + " AC cost"} aria-valuetext={cost + " AC"}
                        onChange={event => edit(setDraft(drafts, item, Number(event.target.value)))}
                      />
                      <button
                        type="button" className="devfb-btn devboost-reset" disabled={saving || cost === item.default_cost}
                        aria-label={"Reset " + label + " to default"}
                        onClick={() => edit(setDraft(drafts, item, item.default_cost))}
                      >
                        Reset
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )) : null}
        </main>

        <footer className="devboost-foot">
          <span role="status" aria-live="polite">
            {notice || (changes.length ? changes.length + " unsaved " + (changes.length === 1 ? "change" : "changes") : "No unsaved changes")}
          </span>
          <button type="button" className="devfb-btn" disabled={saving || atDefaults} onClick={() => edit(resetAll(drafts, items))}>
            Reset all
          </button>
          <button type="button" className="devfb-btn" disabled={saving || !changes.length} onClick={() => edit({})}>
            Discard
          </button>
          <button type="button" className="devfb-btn devfb-primary" disabled={saving || !changes.length} onClick={() => void save()}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
