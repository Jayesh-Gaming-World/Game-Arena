# Pre-provisioned Playwright runtime (Feedback #256)

The proposed runtime for the synthetic matrix in `browser-tests.yml` uses Microsoft's version-pinned
[`mcr.microsoft.com/playwright:v1.56.1-noble` image](https://playwright.dev/docs/docker),
which includes the matching browsers, Ubuntu Noble libraries and fonts. The current workflow
still installs the browser and system dependencies on the runner. When the CI Agent ports
the runtime, keep Node 22, install the exact Playwright 1.56.1 JavaScript package, and run the
existing browser commands against the exact checked-out revision. The image's browser path is
`/ms-playwright`; use IPC host mode for Chromium as recommended by Playwright.

Run the WebGL2/SwiftShader preflight before the app suites so a missing or incompatible
headless runtime fails the check. Preserve browser assertions, mandatory gates, matrix
timeouts, concurrency limits and screenshot retention. Keep startup and rollback,
isolated preview, and multiplayer service jobs on their native runners.

## Measure before expanding

On the first on-demand browser run after the port, inspect every affected check and compare
**Set up job**, **Exercise the exported app**, total job duration and queued-to-finished
workflow time against the preceding full runs, including cold image download time.
The preflight logs the actual Playwright and Chromium versions, software renderer
and elapsed milliseconds. Include the image pull when measuring whether eliminating
browser and dependency installation saves time. If performance does not improve or
the browser suites regress, restore the previous runner setup with all checks intact.

When upgrading Playwright, update the image and package version together, update the
preflight constant and test, and rerun the complete browser matrix. Keep native
service jobs separate until a replacement can preserve their exact service topology
and disposable database isolation.
