import test from "node:test";
import assert from "node:assert/strict";
import { initialProgress, finishChapter, parseProgress, progressKey } from "../client/src/story/campaignProgress.ts";
test("each chapter unlocks only the adjacent chapter and finishing final chapter ends story", () => {
  let p = initialProgress;
  assert.equal(finishChapter(p, 2, 5), p);
  for (let i = 0; i < 5; i++) {
    p = finishChapter(p, i, 5);
    assert.equal(p.unlocked, Math.min(i + 1, 4));
    assert.equal(p.completed, i === 4);
    assert.deepEqual(parseProgress(JSON.stringify(p), 5), p);
  }
  assert.deepEqual(finishChapter(p, 0, 5), p);
});
test("bad saves and separate players cannot unlock or share progress", () => {
  for (const raw of [null, "{", '{"version":2,"unlocked":4,"completed":true}', '{"version":1,"unlocked":8,"completed":false}', '{"version":1,"unlocked":1,"completed":true}'])
    assert.deepEqual(parseProgress(raw, 5), initialProgress);
  assert.notEqual(progressKey("story-a", "user:a"), progressKey("story-a", "user:b"));
  assert.notEqual(progressKey("story-a", "user:a"), progressKey("story-b", "user:a"));
});
