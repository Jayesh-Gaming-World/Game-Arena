# Game Arena story campaigns

Four original real-time 3D single-player games, each with five authored chapters and a finite ending.

| Campaign | Mechanics |
| --- | --- |
| Sunken Signal | Pilot a submarine through underwater routes, recover distress beacons, manage oxygen and hull integrity, escort a rescue capsule and extract. |
| Ember Circuit | Navigate industrial districts on foot, avoid hazards, sprint, recharge and use a repair tool to restore power stations. |
| Skybound Courier | Pilot a twin-engine aircraft through checkpoints, counter wind, manage battery and land on a runway with vital cargo. |
| Echoes of the Archive | Explore themed archive rooms, inspect physical evidence and activate the final terminal to preserve each chapter's narrative. |

Campaigns use procedural 3D scenery, chase cameras, real-time movement, keyboard controls and responsive hold controls for touch. The concept art guides the environments and colors; shipped scenery is lightweight geometry with physically based materials, not pre-rendered cinematic imagery. The web renderer respects Arena graphics quality and pauses when the session is parked or the document is hidden.

Campaigns use the shared Game Arena navigation and loading gate. Web code is loaded on demand, artwork has smaller alternatives for Medium and vector tiles for Data Saver. Chapter selection, retry and replay are supported. Completed chapters unlock the next chapter; replay does not erase progress. Checkpoints are local to this installation and keyed to the current guest or signed-in player identity, not synced to the server. An interrupted chapter restarts at its beginning after a reload; parking in the same session retains the active attempt.

Story campaigns do not submit competitive scores or award Arena Currency, and do not use multiplayer or boosts from inventory. Their catalog and availability are independent of competitive score types. New games are archived at launch according to Games Control policy; developers can verify them via direct links and activate them through Developer > Games Control when ready.

Testing: pure simulation tests verify all 20 authored chapter routes. The Story campaigns browser job checks first-chapter completion with keyboard and mobile touch, checkpoint reload, replay and responsive 3D controls. Run the standalone browser script against the exported app using the isolated browser setup in [CI](ci.md).
