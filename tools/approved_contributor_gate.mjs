// Approved contributor pull request gate and actor:* label sync.
//
// The live gate (unapproved/revoked pull request auto-close and actor:<slug>
// label syncing from the Lifecycle-Owner line) runs in the maintainer's GitHub
// webhook review/gate routine, not in a GitHub Actions workflow. The former
// pull_request_target workflow was removed because GitHub blocks that trigger
// on public repositories by default.
//
// tools/check_pr_rules.mjs (the enforce-rules check) imports the
// Lifecycle-Owner parsing helpers below, and the decision helpers document
// the gate behavior the webhook routine applies.
//
// The single source of truth for approved contributors is the Neon-backed
// endpoint GET https://game-arena-live.vercel.app/api/contributors/approved.

export const APPROVED_CONTRIBUTORS_URL = "https://game-arena-live.vercel.app/api/contributors/approved";
export const FETCH_ATTEMPTS = 3;
export const RETRY_DELAYS_MS = [3000, 6000];
export const ACTOR_LABEL_PREFIX = "actor:";
export const GATE_COMMENT_MARKER = "<!-- approved-contributor-gate -->";

export const LIFECYCLE_OWNER_FORMAT = "Lifecycle-Owner: <github_login> (<actor>)";

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
// Header: "Lifecycle-Owner:" or "Lifecycle owner:", case-insensitive, with
// optional list markers, block quotes and markdown emphasis.
const LIFECYCLE_HEADER = /^[\s>*_`-]*lifecycle(?:-|\s+)owner[*_`]*\s*:[*_`]*\s*(.*)$/i;

/** Normalize an actor name to a kebab-case slug, e.g. "Grok Bot" -> "grok-bot". */
export function normalizeActorSlug(actor) {
  const raw = String(actor ?? "").trim().toLowerCase();
  if (!raw || /[<>]/.test(raw)) return "";
  const slug = raw
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  if (!slug || slug.length > 40) return "";
  return slug;
}

/**
 * Parse the Lifecycle-Owner line(s) from a PR body.
 * Returns { present, valid, login, actor, raw } where actor is the normalized slug.
 */
export function parseLifecycleOwner(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const entries = [];
  for (const line of lines) {
    const m = LIFECYCLE_HEADER.exec(line);
    if (!m) continue;
    const value = m[1].replace(/[*_`\s]+$/g, "").trim();
    const vm = /^@?([^\s()]+)\s*\(\s*([^()]+?)\s*\)\s*$/.exec(value);
    if (!vm) {
      entries.push({ raw: value, valid: false, login: "", actor: "" });
      continue;
    }
    const login = vm[1];
    const actor = normalizeActorSlug(vm[2]);
    const valid = GITHUB_LOGIN.test(login) && Boolean(actor);
    entries.push({ raw: value, valid, login: valid ? login : "", actor: valid ? actor : "" });
  }
  const good = entries.find((e) => e.valid);
  if (good) return { present: true, valid: true, login: good.login, actor: good.actor, raw: good.raw, entries };
  return { present: entries.length > 0, valid: false, login: "", actor: "", raw: entries[0]?.raw ?? "", entries };
}

/** Active approved logins (lowercased) from the API payload, or null if the shape is unexpected. */
export function approvedLoginsFromPayload(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.contributors)) return null;
  const out = new Set();
  for (const c of payload.contributors) {
    const login = typeof c === "string" ? c : c && typeof c === "object" ? c.github_login : "";
    if (typeof login !== "string" || !login.trim()) return null;
    if (c && typeof c === "object" && c.status && String(c.status).toLowerCase() !== "active") continue;
    out.add(login.trim().toLowerCase());
  }
  return out;
}

/** Active maintainers (role === "owner") keyed by lowercased login -> { login, actor }. */
export function maintainersFromPayload(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.contributors)) return null;
  const out = new Map();
  for (const c of payload.contributors) {
    if (!c || typeof c !== "object") continue;
    const login = typeof c.github_login === "string" ? c.github_login.trim() : "";
    if (!login) return null;
    if (c.status && String(c.status).toLowerCase() !== "active") continue;
    if (String(c.role ?? "").toLowerCase() !== "owner") continue;
    const rawActor = typeof c.maintainer_actor === "string" ? c.maintainer_actor.trim().toLowerCase() : "";
    out.set(login.toLowerCase(), { login, actor: rawActor || null });
  }
  return out;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch the approved contributor list with retries.
 * Returns { reachable: true, logins: Set<string>, attempts } or
 * { reachable: false, error, attempts }.
 */
export async function fetchApprovedContributors({
  fetchImpl = globalThis.fetch,
  url = APPROVED_CONTRIBUTORS_URL,
  attempts = FETCH_ATTEMPTS,
  delaysMs = RETRY_DELAYS_MS,
  sleep = defaultSleep,
  timeoutMs = 10000,
  log = () => {},
} = {}) {
  let lastError = "";
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, {
        headers: { accept: "application/json", "cache-control": "no-cache" },
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (!res || !res.ok) {
        lastError = `HTTP ${res ? res.status : "no response"}`;
      } else {
        const payload = await res.json();
        const logins = approvedLoginsFromPayload(payload);
        const maintainers = maintainersFromPayload(payload);
        if (logins && maintainers) return { reachable: true, logins, maintainers, attempts: i + 1 };
        lastError = "unexpected response shape";
      }
    } catch (err) {
      lastError = err && err.message ? String(err.message) : String(err);
    }
    log(`Attempt ${i + 1}/${attempts} to read the approved contributor list failed: ${lastError}`);
    if (i < attempts - 1) await sleep(delaysMs[Math.min(i, delaysMs.length - 1)] ?? 0);
  }
  return { reachable: false, error: lastError, attempts };
}

export function isApprovedLogin(login, logins) {
  const who = String(login ?? "").trim().toLowerCase();
  return Boolean(who) && logins instanceof Set && logins.has(who);
}

/**
 * Pure decision for the gate.
 * pr: { action, state, author, body, labels: string[] }
 * lookup: result of fetchApprovedContributors
 */
export function decideGate({ pr = {}, lookup = {} } = {}) {
  const action = String(pr.action ?? "");
  const state = String(pr.state ?? "open");
  const author = String(pr.author ?? "");
  const labels = (Array.isArray(pr.labels) ? pr.labels : []).map((l) => (typeof l === "string" ? l : l?.name ?? "")).filter(Boolean);

  if (!lookup.reachable) {
    return {
      outcome: "unreachable",
      pass: false,
      close: false,
      comment: false,
      addLabels: [],
      removeLabels: [],
      message:
        `Could not read the approved Private Contributors list at ${APPROVED_CONTRIBUTORS_URL} after ${lookup.attempts ?? FETCH_ATTEMPTS} attempts` +
        `${lookup.error ? ` (${lookup.error})` : ""}. The pull request is left open; auto-merge blocked until re-run. ` +
        "Re-run this check (or push a commit) once the list is reachable again.",
    };
  }

  if (!isApprovedLogin(author, lookup.logins)) {
    const close = (action === "opened" || action === "reopened") && state === "open";
    return {
      outcome: "unapproved",
      pass: false,
      close,
      comment: close,
      addLabels: [],
      removeLabels: [],
      message:
        `@${author || "unknown"} is not an active approved Private Contributor, so this pull request cannot be merged` +
        (close ? " and has been closed." : "."),
    };
  }

  const owner = parseLifecycleOwner(pr.body);
  const addLabels = [];
  const removeLabels = [];
  if (owner.valid) {
    const desired = ACTOR_LABEL_PREFIX + owner.actor;
    if (!labels.includes(desired)) addLabels.push(desired);
    for (const l of labels) {
      if (l.toLowerCase().startsWith(ACTOR_LABEL_PREFIX) && l !== desired) removeLabels.push(l);
    }
  }
  return {
    outcome: "approved",
    pass: true,
    close: false,
    comment: false,
    addLabels,
    removeLabels,
    actor: owner.valid ? owner.actor : "",
    message: owner.valid
      ? `@${author} is an approved Private Contributor. Lifecycle actor: ${owner.actor}.`
      : `@${author} is an approved Private Contributor. No valid "${LIFECYCLE_OWNER_FORMAT}" line found, so no actor:* label was applied (enforce-rules checks this line).`,
  };
}

export function unapprovedComment(author) {
  return [
    GATE_COMMENT_MARKER,
    `Thanks for your interest in Game Arena, @${author || "contributor"}.`,
    "",
    "Only approved Private Contributors can submit pull requests to this repository, so this pull request has been closed automatically.",
    "If you believe this is a mistake, please contact a repository maintainer.",
  ].join("\n");
}

async function ensureLabel(github, owner, repo, name) {
  try {
    await github.rest.issues.getLabel({ owner, repo, name });
  } catch (err) {
    if (err && err.status !== 404) throw err;
    try {
      await github.rest.issues.createLabel({
        owner,
        repo,
        name,
        color: "5319e7",
        description: "Lifecycle actor that owns this pull request",
      });
    } catch (createErr) {
      // 422: created concurrently by another run.
      if (!createErr || createErr.status !== 422) throw createErr;
    }
  }
}

/**
 * Reference gate implementation for one pull request event, originally run
 * by the removed pull_request_target workflow. `github`, `context` and
 * `core` are the actions/github-script globals. The live gate now runs in
 * the maintainer's GitHub webhook review/gate routine.
 */
export async function runGate({ github, context, core, fetchImpl = globalThis.fetch, sleep } = {}) {
  const pr = context.payload.pull_request;
  const owner = context.repo.owner;
  const repo = context.repo.repo;
  const pull_number = pr.number;

  // Re-read the PR so edited bodies and current labels/state are used.
  let current = pr;
  try {
    const fresh = await github.rest.pulls.get({ owner, repo, pull_number });
    current = fresh.data;
  } catch (err) {
    core.warning(`Could not refresh PR #${pull_number}: ${err.message}`);
  }

  const lookup = await fetchApprovedContributors({ fetchImpl, sleep, log: (m) => core.warning(m) });
  const decision = decideGate({
    pr: {
      action: context.payload.action,
      state: current.state,
      author: current.user?.login ?? pr.user?.login ?? "",
      body: current.body ?? "",
      labels: current.labels ?? [],
    },
    lookup,
  });
  const author = current.user?.login ?? "";
  core.info(decision.message);

  if (decision.outcome === "unapproved" && decision.close) {
    try {
      const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: pull_number, per_page: 100 });
      const already = comments.some((c) => String(c.body ?? "").includes(GATE_COMMENT_MARKER));
      if (!already) {
        await github.rest.issues.createComment({ owner, repo, issue_number: pull_number, body: unapprovedComment(author) });
      }
    } catch (err) {
      core.warning(`Could not post the closing notice: ${err.message}`);
    }
    await github.rest.pulls.update({ owner, repo, pull_number, state: "closed" });
    core.info(`Closed PR #${pull_number} from unapproved author @${author}.`);
  }

  if (decision.outcome === "approved") {
    for (const name of decision.addLabels) {
      await ensureLabel(github, owner, repo, name);
      await github.rest.issues.addLabels({ owner, repo, issue_number: pull_number, labels: [name] });
    }
    for (const name of decision.removeLabels) {
      try {
        await github.rest.issues.removeLabel({ owner, repo, issue_number: pull_number, name });
      } catch (err) {
        if (!err || err.status !== 404) throw err;
      }
    }
  }

  if (core.summary) {
    await core.summary
      .addHeading(decision.pass ? "Approved contributor gate: passed" : "Approved contributor gate: failed")
      .addRaw(decision.message)
      .write();
  }
  if (!decision.pass) core.setFailed(decision.message);
  return decision;
}
