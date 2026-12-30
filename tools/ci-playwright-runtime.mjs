// Feedback #256: fail closed if the pre-provisioned OS/browser runtime is
// incomplete. The real app tests still run after this check, unchanged.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
export const PLAYWRIGHT_VERSION = "1.56.1";

export async function verifyRuntime({ version, chromium, browserPath }) {
  if (version !== PLAYWRIGHT_VERSION || browserPath !== "/ms-playwright") {
    throw new Error("Expected Playwright " + PLAYWRIGHT_VERSION + " with the pre-provisioned /ms-playwright runtime");
  }
  // Use the same default headless shell and software rendering flags as
  // the in-game browser suites. Launch failures are fatal, never skips.
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
  });
  try {
    const page = await browser.newPage();
    const webgl = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return null;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    if (!webgl || !/swiftshader/i.test(webgl)) {
      throw new Error("Expected functional SwiftShader WebGL2; renderer: " + webgl);
    }
    return { playwright: version, chromium: browser.version(), renderer: webgl };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const started = performance.now();
  const result = await verifyRuntime({
    version: require("playwright/package.json").version,
    chromium: require("playwright").chromium,
    browserPath: process.env.PLAYWRIGHT_BROWSERS_PATH,
  });
  console.log("Pre-provisioned Playwright runtime verified", JSON.stringify({
    ...result, preflightMs: Math.round(performance.now() - started),
  }));
}
