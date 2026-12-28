// Feedback #141: scenic themes are presentation-only and shared online.
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TURBO_TRACK, TURBO_TRACKS, onlineTurboTrack, turboTrackById } from "../client/src/turboTracks.ts";

test("four readable scenic tracks, with a stable default and distinct identities", () => {
  assert.deepEqual(TURBO_TRACKS.map(({ id, name }) => [id, name]), [
    ["coast", "Sunset Coast"], ["alpine", "Alpine Pass"], ["desert", "Desert Canyon"], ["neon", "Neon City"],
  ]);
  assert.equal(DEFAULT_TURBO_TRACK, "coast");
  assert.equal(new Set(TURBO_TRACKS.map(track => track.color)).size, 4);
  for (const track of TURBO_TRACKS) {
    assert.deepEqual(turboTrackById(track.id), track);
    assert.ok(track.description.length > 0);
  }
});

test("an online room always resolves to the same valid track on both seats, distributing rooms across all four", () => {
  const rooms = Array.from({ length: 100 }, (_, i) => "turbo-room-" + i);
  const firstSeat = rooms.map(onlineTurboTrack);
  const secondSeat = rooms.toReversed().map(onlineTurboTrack).reverse();
  assert.deepEqual(firstSeat, secondSeat);
  assert.deepEqual(new Set(firstSeat), new Set(TURBO_TRACKS.map(track => track.id)));
});
