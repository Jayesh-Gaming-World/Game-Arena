import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import { grantAc, isReloadRefused, listReloads, reloadErrorMessage, searchReloadUsers } from "./reloadAcApi";
import type { ReloadAcPageProps } from "./ReloadAcPage";
import {
  applyReload, formatAc, MAX_NOTE_LENGTH, MAX_RELOAD_AC, parseAmount, PRESET_AC, prependReload, providerNames,
  type ReloadEntry, type ReloadUser,
} from "./reloadAcModel";
import "./feedbacks.css";
import "./reloadAc.css";

const stamp = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function ReloadAcPage({ apiBase, token, canReload, onBack, onClose, onOwnBalanceChange }: ReloadAcPageProps) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<ReloadUser[] | null>(null);
  const [entries, setEntries] = useState<ReloadEntry[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [amountText, setAmountText] = useState("");
  const [note, setNote] = useState("");
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const granting = useRef(false);
  const allowed = canReload && !refused;
  const amount = parseAmount(amountText);

  const failed = useCallback((error: unknown) => {
    if (isReloadRefused(error)) setRefused(true);
    setLoadError(reloadErrorMessage(error, "load"));
  }, []);

  useEffect(() => {
    if (!canReload) return;
    let current = true;
    const timer = setTimeout(() => {
      searchReloadUsers(apiBase, token, query.trim())
        .then(result => { if (current) { setUsers(result.users); setLoadError(""); } })
        .catch(error => { if (current) { setUsers(null); failed(error); } });
    }, query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [apiBase, token, query, canReload, attempt, failed]);

  const loadHistory = useCallback(() => {
    if (!canReload) return;
    listReloads(apiBase, token).then(result => setEntries(result.reloads)).catch(failed);
  }, [apiBase, token, canReload, failed]);
  useEffect(() => { loadHistory(); }, [loadHistory, attempt]);

  const open = (userId: number | null) => {
    setOpenId(userId);
    setAmountText("");
    setNote("");
    setStatus(null);
  };

  async function grant(event: FormEvent, user: ReloadUser) {
    event.preventDefault();
    if (!allowed || amount === null || granting.current) return;
    granting.current = true;
    setBusy(true);
    setStatus(null);
    try {
      const result = await grantAc(apiBase, token, {
        target_user_id: user.user_id, amount_ac: amount, note: note.trim() || undefined,
      });
      setUsers(current => current && applyReload(current, result));
      setEntries(current => current && prependReload(current, result.reload));
      setAmountText("");
      setNote("");
      setStatus({
        tone: "ok",
        text: "Added +" + formatAc(result.amount_ac) + " AC to " + user.display_name + ". New balance " + formatAc(result.balance) + " AC.",
      });
      if (result.is_self) onOwnBalanceChange?.();
    } catch (error) {
      if (isReloadRefused(error)) setRefused(true);
      setStatus({ tone: "error", text: reloadErrorMessage(error, "grant") });
      loadHistory();
    } finally {
      granting.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <div className="devfb devac" id="dev-reload-ac">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Developer</em>
              </button>
              <h1>Reload AC</h1>
            </div>
          </PanelHeader>
        </header>

        <p className="devac-caption">Production testing: adds real AC to live accounts. Whitelisted emails only, and every grant is logged.</p>

        <div className="devac-search" role="search">
          <input
            type="search" value={query} maxLength={120} disabled={!allowed} autoComplete="off"
            placeholder="Search name, email or user ID" aria-label="Search players by name, email or user ID"
            onChange={event => setQuery(event.target.value)}
          />
          <button type="button" className="devfb-btn" disabled={!query} onClick={() => setQuery("")}>Clear</button>
        </div>

        {!allowed ? (
          <div className="devfb-banner" data-tone="error" role="alert">
            <span>Only a whitelisted developer email can reload AC.</span>
          </div>
        ) : loadError ? (
          <div className="devfb-banner" data-tone="error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="devfb-btn" onClick={() => setAttempt(value => value + 1)}>Try again</button>
          </div>
        ) : null}
        {status ? (
          <div className="devfb-banner devac-status" data-tone={status.tone} role={status.tone === "error" ? "alert" : "status"}>
            <span>{status.text}</span>
          </div>
        ) : null}

        <main className="devac-columns">
          <section className="devac-panel" aria-labelledby="devac-players">
            <h2 id="devac-players">{query.trim() ? "Matching players" : "Recently active players"}</h2>
            {allowed && !users && !loadError ? <p role="status">Loading players…</p> : null}
            {users && !users.length ? <p role="status">No signed-in player matches that search.</p> : null}
            <ul>
              {users?.map(user => {
                const expanded = openId === user.user_id;
                return (
                  <li key={user.user_id} className="devac-user" data-user={user.user_id} data-open={expanded}>
                    <div className="devac-row">
                      <div className="devac-name">
                        <strong>{user.display_name}{user.is_self ? <span className="devac-you">You</span> : null}</strong>
                        <small>{user.email ?? "No email on file"}</small>
                        <small>{providerNames(user.providers)} · ID {user.user_id}</small>
                      </div>
                      <output className="devac-balance" aria-label={"Balance of " + user.display_name}>{formatAc(user.balance)} AC</output>
                      <button
                        type="button" className="devfb-btn devac-add" aria-expanded={expanded} disabled={!allowed || busy}
                        aria-label={(expanded ? "Cancel adding AC to " : "Add AC to ") + user.display_name}
                        onClick={() => open(expanded ? null : user.user_id)}
                      >
                        {expanded ? "Cancel" : "Add AC"}
                      </button>
                    </div>
                    {expanded ? (
                      <form className="devac-grant" noValidate onSubmit={event => void grant(event, user)}>
                        <div className="devac-presets" role="group" aria-label="Quick amounts">
                          {PRESET_AC.map(preset => (
                            <button
                              key={preset} type="button" className="devfb-btn" aria-pressed={amount === preset}
                              disabled={!allowed || busy} onClick={() => setAmountText(String(preset))}
                            >
                              +{formatAc(preset)} AC
                            </button>
                          ))}
                        </div>
                        <label className="devfb-field">
                          <span>Amount (1–{formatAc(MAX_RELOAD_AC)})</span>
                          <input
                            inputMode="numeric" value={amountText} maxLength={5} autoComplete="off" disabled={!allowed || busy}
                            placeholder="Custom amount" aria-invalid={amountText !== "" && amount === null}
                            onChange={event => setAmountText(event.target.value)}
                          />
                        </label>
                        <label className="devfb-field devac-note">
                          <span>Note (optional)</span>
                          <input
                            value={note} maxLength={MAX_NOTE_LENGTH} autoComplete="off" disabled={!allowed || busy}
                            placeholder="Why, e.g. boost testing" onChange={event => setNote(event.target.value)}
                          />
                        </label>
                        <button type="submit" className="devfb-btn devfb-primary" disabled={!allowed || busy || amount === null}>
                          {busy ? "Granting…" : amount === null ? "Grant AC" : "Grant +" + formatAc(amount) + " AC"}
                        </button>
                      </form>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="devac-panel devac-history" aria-labelledby="devac-recent">
            <h2 id="devac-recent">Recent reloads</h2>
            {entries && !entries.length ? <p>No AC has been reloaded yet.</p> : null}
            <ul>
              {entries?.map(entry => (
                <li key={entry.id} data-reload={entry.id}>
                  <div className="devac-entry-top">
                    <strong>{entry.target_name ?? "Deleted account"}</strong>
                    <b>+{formatAc(entry.amount_ac)} AC</b>
                  </div>
                  {entry.target_email ? <small>{entry.target_email}</small> : null}
                  <small>New balance {formatAc(entry.balance_after)} AC · <time dateTime={entry.created_at}>{stamp.format(new Date(entry.created_at))}</time></small>
                  <small>By {entry.admin_email || "a deleted developer"}</small>
                  {entry.note ? <p>{entry.note}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        </main>
      </div>
    </Modal>
  );
}
