import { readFileSync } from "node:fs";

export function installStartup(html) {
  const scripts = [...html.matchAll(/<script src="\/_expo\/static\/js\/web\/[^"]+\.js" defer><\/script>/g)];
  if (!scripts.length || scripts.length !== (html.match(/<script\b[^>]*\bsrc=/g) ?? []).length ||
      !html.includes('<div id="root"></div>') || !html.includes("</body>")) {
    throw new Error("Unexpected Expo entry HTML. Check script ordering before publishing.");
  }
  const startup = readFileSync(new URL("./startup.html", import.meta.url), "utf8");
  for (const [tag] of scripts) html = html.replace(tag, "");
  const entries = scripts.map(([tag]) => tag).join("");
  return html.replace("</body>", () => '<template id="arena-entry">' + entries + "</template>\n" + startup + "</body>");
}
