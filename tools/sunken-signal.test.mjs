import assert from 'node:assert/strict';
import test from 'node:test';
import { beginDive, beaconCount, canEnter, directions, diveMove, dives, tileAt } from '../client/src/story/sunkenSignal.ts';

const moves = Object.keys(directions);
function solve(dive) {
  const queue = [[beginDive(dive), []]];
  const visited = new Set();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const [state, path] = queue[cursor];
    if (state.outcome === 'won') return path;
    if (state.outcome === 'lost') continue;
    const hash = JSON.stringify([state.position, state.oxygen, state.beacons, state.airUsed]);
    if (visited.has(hash)) continue;
    visited.add(hash);
    for (const direction of moves) {
      const next = diveMove(dive, state, direction);
      if (next !== state) queue.push([next, [...path, direction]]);
    }
  }
  return null;
}

test('five authored chapters have valid, progressively challenging maps and solvable objectives', () => {
  assert.equal(dives.length, 5);
  for (const dive of dives) {
    assert.equal(dive.rows.length, 6);
    assert.ok(dive.rows.every(row => row.length === 6 && /^[SEB.O#^v<>]+$/.test(row)));
    const tiles = dive.rows.join('');
    assert.equal([...tiles].filter(tile => tile === 'S').length, 1);
    assert.equal([...tiles].filter(tile => tile === 'E').length, 1);
    assert.ok(beaconCount(dive) > 0);
    const path = solve(dive);
    assert.ok(path, `${dive.title}: no route to extraction`);
    const final = path.reduce((state, direction) => diveMove(dive, state, direction), beginDive(dive));
    assert.equal(final.outcome, 'won');
    assert.equal(final.beacons.length, beaconCount(dive));
    assert.equal(tileAt(dive, final.position), 'E');
    assert.ok(final.oxygen >= 0);
    console.log(`${dive.title}: ${path.join(' ')} (${path.length} moves, ${final.oxygen} oxygen left)`);
  }
  assert.ok(beaconCount(dives[4]) > beaconCount(dives[0]));
  assert.ok(dives[2].rows.some(row => row.includes('>')));
  assert.ok(dives[4].rows.some(row => row.includes('O')));
  for (const dive of dives.slice(3)) {
    assert.equal(solve({...dive, rows:dive.rows.map(row=>row.replace('O','.'))}), null, `${dive.title}: oxygen management is required`);
  }
});

test('invalid movement neither changes position nor consumes oxygen; oxygen burns only on valid moves', () => {
  const dive = dives[0], initial = beginDive(dive);
  assert.equal(canEnter(dive, initial.position, 'up'), false);
  assert.strictEqual(diveMove(dive, initial, 'left'), initial);
  const right = diveMove(dive, initial, 'right');
  assert.equal(right.oxygen, initial.oxygen - 1);
  assert.strictEqual(diveMove(dive, right, 'down'), right); // reef
  assert.deepEqual(initial.position, { x: 0, y: 0 });
  assert.deepEqual(right.position, { x: 1, y: 0 });
});

test('current moves one extra tile for free and recovers a beacon on arrival', () => {
  const dive = dives[4];
  const received = diveMove(dive, beginDive(dive), 'right');
  assert.deepEqual(received.position, {x:2, y:0});
  assert.equal(received.oxygen, dive.oxygen - 1);
  assert.deepEqual(received.beacons, ['2,0']);
  assert.match(received.message, /current/i);
  const back = diveMove(dive, received, 'left');
  assert.deepEqual(back.beacons, ['2,0']);
});

test('extraction is locked until all beacons collected', () => {
  const dive = dives[0];
  const initial = beginDive(dive);
  const state = diveMove(dive, { ...initial, position: {x:5,y:4} }, 'down');
  assert.equal(state.outcome, 'playing');
  assert.match(state.message, /locked/i);
});

test('one-use oxygen refill restores air only the first time, and cannot exceed max', () => {
  const dive = dives[4], base = { ...beginDive(dive), position: { x:2, y:4 }, oxygen:1 };
  const refilled = diveMove(dive, base, 'right');
  assert.equal(refilled.oxygen, dive.oxygen);
  assert.equal(refilled.airUsed, true);
  const once = diveMove(dive, diveMove(dive, refilled, 'left'), 'right');
  assert.equal(once.oxygen, dive.oxygen - 2);
  assert.equal(once.airUsed, true);
});

test('last oxygen move can succeed; running out elsewhere fails and terminal states ignore input', () => {
  const dive = dives[0], initial = beginDive(dive);
  const exhausted = diveMove(dive, { ...initial, oxygen: 1 }, 'right');
  assert.equal(exhausted.outcome, 'lost');
  assert.equal(exhausted.oxygen, 0);
  assert.strictEqual(diveMove(dive, exhausted, 'left'), exhausted);
  const won = diveMove(dive, { ...initial, oxygen: 1, beacons: ['3,0'], position: { x:5,y:4 } }, 'down');
  assert.equal(won.outcome, 'won');
  assert.equal(won.oxygen, 0);
  assert.strictEqual(diveMove(dive, won, 'up'), won);
  assert.equal(beginDive(dive).oxygen, dive.oxygen);
  assert.equal(beginDive(dive).beacons.length, 0);
});
