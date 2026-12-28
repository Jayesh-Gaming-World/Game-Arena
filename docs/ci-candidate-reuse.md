# Cross-workflow candidate reuse

The Lobby security job publishes the completed clean merge-ref web build before its existing backend and Node tests. The separate Multiplayer browser job looks for the exact same candidate SHA and producer run attempt, using read-only Actions access. Discovery is bounded to 30 seconds; absent artifacts, API outages and manual runs fall back to a normal local build. Downloaded content must pass the existing checksum and clean build metadata/HTML checks before browser execution. Corrupt or mismatched artifacts fail closed. Both workflows still run all selected tests, and the isolated preview is unaffected.

This change depends on PR 281's intra-workflow build reuse: reconcile the producer to a single early upload, retaining its same artifact naming, and have the multiplayer build job use the early artifact before its existing shard fan-out. Keep the separate two-players workflow and mandatory checks. Do not merge a conflicting workflow version or run only a subset of the existing cases.

Measure total candidate build, transfer and multiplayer wall time after integration. A cache miss adds a bounded discovery delay, so this is an optimization rather than a prerequisite to correctness.
