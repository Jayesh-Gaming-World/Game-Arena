import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const DISCOVERY_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 5_000;

const shaPattern = /^[a-f0-9]{40}$/;
const validId = value => Number.isSafeInteger(value) && value > 0;

export async function findCandidate({ request, candidate, head, event }) {
  if (!shaPattern.test(candidate) || !['push', 'pull_request'].includes(event)) return null;
  const revisions = [...new Set([candidate, head].filter(s => shaPattern.test(s || '')))];
  const runs = new Map();
  for (const sha of revisions) {
    const result = await request('/actions/workflows/lobby-smoke.yml/runs?' +
      new URLSearchParams({ event, head_sha: sha, per_page: '20' }));
    for (const run of result.workflow_runs || []) {
      if (run.event !== event || !revisions.includes(run.head_sha) ||
          !validId(run.id) || !validId(run.run_attempt) ||
          (run.status === 'completed' && run.conclusion !== 'success')) continue;
      runs.set(run.id, run);
    }
  }
  for (const run of [...runs.values()].sort((a,b) => b.id - a.id)) {
    const name = 'arena-web-' + candidate + '-' + run.run_attempt;
    const response = await request('/actions/runs/' + run.id + '/artifacts?' +
      new URLSearchParams({ name, per_page: '100' }));
    const artifact = (response.artifacts || []).find(a => a.name === name &&
      a.expired === false && validId(a.id) &&
      (!a.workflow_run || (a.workflow_run.id === run.id && a.workflow_run.head_sha === run.head_sha)));
    if (artifact) return { run_id: run.id, name };
  }
  return null;
}

export async function pollCandidate(options, { pause = delay, now = () => performance.now() } = {}) {
  if (!shaPattern.test(options.candidate) || !['push', 'pull_request'].includes(options.event)) return null;
  const deadline = now() + DISCOVERY_TIMEOUT_MS;
  while (now() < deadline) {
    try {
      const result = await findCandidate(options);
      if (result) return result;
    } catch {
      // API unavailability is a cache miss. Never print request headers.
      return null;
    }
    const remaining = deadline - now();
    if (remaining > 0) await pause(Math.min(POLL_INTERVAL_MS, remaining));
  }
  return null;
}

async function main() {
  const env = process.env;
  // Limit the entire discovery phase, including API requests.
  const signal = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  const request = async path => {
    const response = await fetch(env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY + path, {
      signal, headers: { Authorization: 'Bearer ' + env.GH_TOKEN,
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    });
    if (!response.ok) throw new Error('Artifact discovery unavailable');
    return response.json();
  };
  const result = env.GH_TOKEN && env.GITHUB_API_URL && env.GITHUB_REPOSITORY
    ? await pollCandidate({ request, candidate: env.GITHUB_SHA, head: env.HEAD_SHA,
        event: env.GITHUB_EVENT_NAME }) : null;
  appendFileSync(env.GITHUB_OUTPUT, result
    ? 'found=true\nrun_id=' + result.run_id + '\nname=' + result.name + '\n'
    : 'found=false\n');
  console.log(result ? 'Exact candidate artifact found.' : 'No exact candidate artifact; building locally.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
