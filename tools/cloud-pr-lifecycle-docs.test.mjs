import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ci = readFileSync(new URL('../docs/ci.md', import.meta.url), 'utf8');

test('cloud PR lifecycle guidance documents independent recovery', () => {
  const start = ci.indexOf('## Unattended cloud PR lifecycle');
  assert.ok(start >= 0, 'docs/ci.md needs an Unattended cloud PR lifecycle section');
  const section = ci.slice(start).split(/\n## /)[0];
  for (const term of ['capability check', 'checkpoint', 'retry', 'Mac']) {
    assert.ok(section.toLowerCase().includes(term.toLowerCase()), 'Missing cloud lifecycle guidance: ' + term);
  }
});
