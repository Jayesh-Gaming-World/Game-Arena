# Cross-workflow candidate reuse

The Lobby security job publishes the completed clean merge-ref web build before its existing backend and Node tests. The separate Multiplayer browser job looks for the exact same candidate SHA and producer run attempt, using read-only Actions access. Discovery polls every five seconds for up to 90 seconds, including API requests. This covers the observed 41-second gap between the start of multiplayer discovery and early security publication. Absent artifacts, API outages and manual runs fall back to a normal local build. Downloaded content must pass the existing checksum and clean build metadata/HTML checks before browser execution. Corrupt or mismatched artifacts fail closed. Both workflows still run all selected tests, and the isolated preview is unaffected.


Measure total candidate build, transfer and multiplayer wall time after integration. A cache miss adds a bounded discovery delay, so this is an optimization rather than a prerequisite to correctness.
