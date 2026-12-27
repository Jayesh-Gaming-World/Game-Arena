import assert from "node:assert/strict";
import test from "node:test";
import { gameCatalog } from "./game-catalog-fixture.mjs";
import { gameSlugs, readLobbyCatalog } from "./lobby-catalog.mjs";

test("uses only active games from a complete catalog, including when none are active", async () => {
  const hidden = { basketball: "archived", "strike-zone": "suspended" };
  const mixed = await readLobbyCatalog(Response.json(gameCatalog(hidden)));
  assert.equal(mixed.source, "catalog API");
  assert.deepEqual(mixed.activeSlugs, gameSlugs.filter(slug => !hidden[slug]));
  const empty = gameCatalog(Object.fromEntries(gameSlugs.map(slug => [slug, "suspended"])));
  assert.deepEqual((await readLobbyCatalog(Response.json(empty))).activeSlugs, []);
});

test("rejects incomplete, unknown, duplicate, or malformed catalog entries", async () => {
  const { games } = gameCatalog();
  await assert.rejects(readLobbyCatalog(Response.json({ games: games.slice(1) })), /complete/);
  await assert.rejects(readLobbyCatalog(Response.json({ games: [...games.slice(1), null] })), /Unexpected game/);
  await assert.rejects(readLobbyCatalog(Response.json({ games: [...games.slice(1), { slug: "unknown", status: "active" }] })), /Unexpected game/);
  await assert.rejects(readLobbyCatalog(Response.json({ games: [...games.slice(1), games[1]] })), /Duplicate game/);
  await assert.rejects(readLobbyCatalog(Response.json(gameCatalog({ basketball: "disabled" }))), /Invalid status/);
});

test("only a catalog 404 uses the all-active legacy fallback", async () => {
  assert.deepEqual(await readLobbyCatalog(new Response(null, { status: 404 })),
    { source: "legacy HTTP 404", activeSlugs: gameSlugs });
  await assert.rejects(readLobbyCatalog(new Response(null, { status: 503 })), /HTTP 503/);
  await assert.rejects(readLobbyCatalog(new Response("<!doctype html>")), SyntaxError);
});
