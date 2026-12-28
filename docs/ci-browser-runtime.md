# Pre-provisioned Playwright runtime (Feedback #256)

The synthetic Lobby matrix uses Microsoft's version-pinned
[`mcr.microsoft.com/playwright:v1.56.1-noble` image](https://playwright.dev/docs/docker),
which includes the matching browsers, Ubuntu Noble libraries and fonts. Jobs still select
Node 22, install the exact Playwright 1.56.1 JavaScript package, build the exact checked-out
revision, and run all the original browser test commands. The image's browser path is
`/ms-playwright`; use IPC host mode for Chromium as recommended by Playwright.

A fail-closed WebGL2/SwiftShader preflight launches the bundled default headless
shell before the real app suites; a missing or incompatible runtime fails the check.
No browser assertions, mandatory gates, matrix timeouts/cap or screenshot retention
are relaxed. The native startup/rollback, isolated preview and multiplayer service
jobs retain their original environments and disposable loopback database guards.

## Measure before expanding

On the first pull request run, inspect every affected Lobby check and compare
**Set up job**, **Exercise the exported app**, total job duration and queued-to-finished
workflow time against the preceding full runs, including cold image download time.
The preflight logs the actual Playwright and Chromium versions, software renderer
and elapsed milliseconds. The previous repeated browser/dependency installation
is gone, but the image pull itself may be expensive; do not count image pull time
as a speedup. If performance is not improved or the browser suites regress, revert
the synthetic Lobby runtime change rather than skipping or weakening checks.

When upgrading Playwright, update the image and package version together, update the
preflight constant and test, and rerun the complete browser matrix. Keep native
service jobs separate until a replacement can preserve their exact service topology
and disposable database isolation.
