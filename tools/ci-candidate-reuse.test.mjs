import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findCandidate, pollCandidate } from './ci-find-candidate.mjs';
const candidate='a'.repeat(40), head='b'.repeat(40), wrong='c'.repeat(40);
const run={id: 42, run_attempt: 2, event:'pull_request', head_sha:head, status:'in_progress'};
const artifact={id: 3, expired:false, name:'arena-web-'+candidate+'-2', workflow_run:{id:42,head_sha:head}};
const options=(runs,artifacts)=>({candidate,head,event:'pull_request',request:async path=>path.includes('/workflows/')?{workflow_runs:runs}:{artifacts}});
test('allows published exact candidate in running producer',async()=>{
  assert.deepEqual(await findCandidate(options([run],[artifact])),{run_id:42,name:artifact.name});
});
test('rejects wrong revision, stale attempts, expired artifacts and different workflow runs',async()=>{
  for(const a of [{...artifact,name:'arena-web-'+wrong+'-2'},{...artifact,name:'arena-web-'+candidate+'-1'},{...artifact,expired:true},{...artifact,workflow_run:{id:43,head_sha:head}}]){
    assert.equal(await findCandidate(options([run],[a])),null);
  }
  for(const r of [{...run,head_sha:wrong},{...run,event:'push'},{...run,status:'completed',conclusion:'failure'}]){
    assert.equal(await findCandidate(options([r],[artifact])),null);
  }
});
test('finds the exact candidate when security publishes after the original polling window', async () => {
  let elapsed = 0;
  const lookup = options([run], []);
  const request = async path => path.includes('/workflows/')
    ? {workflow_runs: [run]}
    : {artifacts: elapsed >= 41_000 ? [artifact] : []};
  const result = await pollCandidate({...lookup, request}, {
    now: () => elapsed,
    pause: async ms => { elapsed += ms; },
  });
  assert.deepEqual(result, {run_id: 42, name: artifact.name});
  assert.equal(elapsed, 45_000);
});
test('missing discovery falls back at the time limit; failed and manual discovery fall back immediately', async () => {
  let elapsed = 0;
  const clock = {
    now: () => elapsed,
    pause: async ms => { elapsed += ms; },
  };
  assert.equal(await pollCandidate(options([], []), clock), null);
  assert.equal(elapsed, 90_000);
  assert.equal(await pollCandidate({...options([], []), request: async () => { throw Error('API unavailable'); }}, clock), null);
  const manual = {...options([run], [artifact]), event: 'workflow_dispatch'};
  assert.equal(await findCandidate(manual), null);
  assert.equal(await pollCandidate(manual, clock), null);
  assert.equal(elapsed, 90_000);
});
test('security build publication comes before backend test; multiplayer still runs all four scripts',()=>{
  const lobby=readFileSync(new URL('../.github/workflows/lobby-smoke.yml',import.meta.url),'utf8');
  const multi=readFileSync(new URL('../.github/workflows/multiplayer-browser.yml',import.meta.url),'utf8');
  const security = lobby.slice(lobby.indexOf('  security-prepare:'), lobby.indexOf('  security-backend:'));
  assert.match(security, /Publish exact candidate web build early\n +if: steps\.scope\.outputs\.web == 'true'/);
  assert.equal(security.split('actions/upload-artifact@v4').length - 1, 1);
  assert.ok(lobby.indexOf('Publish exact candidate web build early') < lobby.indexOf('Run backend tests against disposable Postgres'));
  for (const name of ['multiplayer','club-join-notice','club-duel-final','turbo-live']) assert.match(multi,new RegExp('node tools/'+name+'\\.browser\\.mjs'));
  assert.match(multi,/bash tools\/ci-web-artifact\.sh unpack/);
  assert.match(multi,/candidate\.outputs\.found != 'true'/);
  assert.match(multi,/actions: read/);
});
