import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const root = new URL('../', import.meta.url);
const yaml = createRequire(new URL('../client/package.json', import.meta.url))('js-yaml');
const jobs = yaml.load(readFileSync(new URL('.github/workflows/lobby-smoke.yml', root), 'utf8')).jobs;
function python(args) {
  return spawnSync('python3', args, { cwd: root, encoding: 'utf8' });
}
function plan(scope, web = false) {
  const dir = mkdtempSync(join(tmpdir(), 'security-plan-'));
  try {
    const out = join(dir, 'scope');
    writeFileSync(out, `backend=${scope}\nweb=${web}\n`);
    const ret = python(['tools/ci-security-shards.py', 'plan', out]);
    assert.equal(ret.status, 0, ret.stderr);
    const outputs = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
    return { matrix: JSON.parse(outputs.backend_matrix), required: outputs.backend_required };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const fileList = matrix => matrix.include.flatMap(shard => shard.paths.split(' '));
test('full pytest plan includes every default backend test file exactly once and is deterministic', () => {
  const a = plan('all');
  assert.equal(a.required, 'true');
  assert.deepEqual(a.matrix.include.map(job => job.shard), [1, 2, 3]);
  for (const job of a.matrix.include) assert.ok(job.paths.trim());
  const files = fileList(a.matrix);
  assert.equal(new Set(files).size, files.length);
  const find = python(['-c', 'from pathlib import Path; print("\\n".join(sorted(p.as_posix() for p in Path("backend").rglob("*.py") if p.name.startswith("test_") or p.name.endswith("_test.py"))))']);
  assert.equal(find.status, 0, find.stderr);
  assert.deepEqual(files.slice().sort(), find.stdout.trim().split('\n'));
  assert.deepEqual(a, plan('all'));
  assert.deepEqual(a, plan('backend/tests/no_such_test.py'));
});
test('scoped, empty, and web-required plans preserve selection and cache tests', () => {
  const one = 'backend/tests/test_cache_headers.py';
  const two = 'backend/tests/test_static_assets.py';
  const scoped = plan(`${one} ${two} ${one}`).matrix;
  assert.deepEqual(scoped.include.map(job => job.shard), [1, 2]);
  assert.deepEqual(fileList(scoped).sort(), [one, two].sort());
  assert.deepEqual(plan('').matrix.include, []);
  assert.equal(plan('').required, 'false');
  assert.deepEqual(fileList(plan('', true).matrix).sort(), [one, two].sort());
  assert.deepEqual(plan(one).matrix.include, [{ shard: 1, paths: one }]);
});
test('combination requires every expected exact-run report and preserves all test results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'security-results-'));
  try {
    const output = join(dir, 'merged.xml');
    const run = (...ids) => {
      const matrix = JSON.stringify({ include: ids.map(shard => ({ shard, paths: `test_${shard}.py` })) });
      return python(['tools/ci-security-shards.py', 'combine', matrix, dir, output, '--prefix', 'candidate-']);
    };
    const emit = (id, body) => {
      mkdirSync(join(dir, `candidate-shard-${id}`));
      writeFileSync(join(dir, `candidate-shard-${id}`, 'backend-results.xml'), body);
    };
    emit(1, '<testsuites><testsuite><testcase name="one" time="2"/></testsuite></testsuites>');
    assert.equal(run(1).status, 0);
    assert.notEqual(run().status, 0, 'empty matrix must fail');
    assert.notEqual(run(1, 1).status, 0, 'duplicate shard must fail');
    assert.notEqual(run(1, 2).status, 0, 'missing second shard must fail');
    emit(2, '<testsuites><testsuite><testcase name="two"><failure message="bad">bad</failure></testcase></testsuite></testsuites>');
    assert.equal(run(1, 2).status, 0);
    assert.notEqual(run(1, 2, 3).status, 0, 'missing third shard must fail');
    emit(3, '<testsuite><testcase name="three"/></testsuite>');
    assert.notEqual(run(1, 2).status, 0, 'unexpected report must fail');
    rmSync(join(dir, 'candidate-shard-2'), { recursive: true });
    assert.notEqual(run(1, 3).status, 0, 'a gap must fail even with matching reports');
    emit(2, '<testsuite><testcase name="two"><failure message="bad">bad</failure></testcase></testsuite>');
    assert.equal(run(1, 2, 3).status, 0);
    const merged = readFileSync(output, 'utf8');
    assert.deepEqual([...merged.matchAll(/<testcase name="([^"]+)"/g)].map(m => m[1]), ['one', 'two', 'three']);
    assert.match(merged, /<failure/);
    emit(4, '<testsuite><testcase name="unexpected"/></testsuite>');
    assert.notEqual(run(1, 2, 3).status, 0, 'unexpected fourth report must fail');
    assert.notEqual(run(1, 2, 3, 4).status, 0, 'more than three shards must fail');
    rmSync(join(dir, 'candidate-shard-3'), { recursive: true });
    assert.notEqual(run(1, 2, 4).status, 0, 'invalid shard identifier must fail even with matching reports');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('security aggregate is fail closed and parallel stage allows three backend jobs', () => {
  assert.deepEqual(jobs.security.needs, ['security-prepare','security-backend','security-node']);
  const gate = jobs.security.steps.find(s => s.name === 'Require all selected security jobs');
  const expression = gate.if.replace(/needs\.([\w-]+)/g, (_, n) => `needs[${JSON.stringify(n)}]`);
  const mustFail = (prep, backend, node, required) => new Function('needs', `return (${expression})`)({
    'security-prepare': {result:prep, outputs:{backend_required:required}}, 'security-backend':{result:backend}, 'security-node':{result:node},
  });
  assert.equal(mustFail('success','success','success','true'), false);
  assert.equal(mustFail('success','skipped','success','false'), false);
  for (const failed of ['failure','cancelled','skipped','']) {
    assert.equal(mustFail(failed,'success','success','true'), true);
    assert.equal(mustFail('success',failed,'success','true'), true);
    assert.equal(mustFail('success','success',failed,'true'), true);
  }
  assert.equal(mustFail('success','success','success','false'), true);
  assert.equal(mustFail('success','skipped','success',''), true);
  assert.equal(jobs['security-backend'].strategy['max-parallel'], 3);
  assert.equal(jobs['security-backend'].strategy['fail-fast'], false);
  assert.ok(jobs['security-backend'].services.postgres);
  for (const name of ['security-node','security-backend']) {
    assert.deepEqual(jobs[name].needs,['security-prepare','ci-admission','game-performance','watchdog']);
    assert.ok(jobs[name].steps.some(s => s.uses === 'actions/download-artifact@v4' && s.with.name === 'arena-web-${{ github.sha }}-${{ github.run_attempt }}'));
  }
  assert.equal(jobs['gate-fail-fast-security'], undefined);
});
