# Game Arena story campaigns

Four original single-player games, each with five authored chapters and a finite ending.

| Campaign | Mechanics |
| --- | --- |
| Sunken Signal | Explore underwater routes, recover distress beacons, manage oxygen and extract. |
| Ember Circuit | Rotate conductor tiles to restore city power, within a fuse budget. |
| Skybound Courier | Pilot through altitude corridors, forecast winds and battery limits to deliver vital cargo. |
| Echoes of the Archive | Use witness clues to reconstruct evidence chronology before attempts run out. |

Campaigns use the shared Game Arena navigation and loading gate. Web code is loaded on demand, artwork has smaller alternatives for Medium and vector tiles for Data Saver. Chapter selection, retry and replay are supported. Completed chapters unlock the next chapter; replay does not erase progress. Checkpoints are local to this installation and keyed to the current guest or signed-in player identity, not synced to the server. An interrupted chapter restarts at its beginning after a reload; parking in the same session retains the active attempt.

Story campaigns do not submit competitive scores or award Arena Currency, and do not use multiplayer or boosts. Their catalog and availability are independent of competitive score types. New games are archived at launch according to Games Control policy; developers can verify them via direct links and activate them through Developer > Games Control when ready.

Testing: pure chapter rules verify all 20 authored solutions; the Story campaigns UI job exercises desktop completion and mobile play, accessibility, failure/retry and checkpoint reload. Run the standalone browser script against the exported app using the isolated browser setup in [CI](ci.md).
