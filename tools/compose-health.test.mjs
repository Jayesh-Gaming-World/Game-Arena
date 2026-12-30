import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const yaml = createRequire(new URL("../client/package.json", import.meta.url))("js-yaml");
const { app, db } = yaml.load(readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8")).services;

test("new and existing databases use one name for initialization, readiness and app connections", () => {
  const database = "${ARENA_POSTGRES_DB:-Game-Arena}";
  assert.equal(db.environment.POSTGRES_DB, database);
  const probe = db.healthcheck.test;
  assert.equal(probe[probe.indexOf("-d") + 1], database);
  assert.equal(app.environment.DATABASE_URL, `postgres://mini:mini@db:5432/${database}`);
});

test("Compose waits for Postgres to accept TCP connections before starting the app", () => {
  assert.equal(app.depends_on.db.condition, "service_healthy");
  assert.match(db.healthcheck.test.join(" "), /\bpg_isready\b.*-h 127\.0\.0\.1\b/);
});

test("the app health check succeeds on readiness and fails on a database outage", async (t) => {
  assert.ok(app.healthcheck, "app needs a health check");
  const command = app.healthcheck.test;
  assert.deepEqual(command.slice(0, 3), ["CMD", "python", "-c"]);
  assert.match(command[3], /http:\/\/127\.0\.0\.1:8000\/api\/ready/);

  // Exercise the actual probe on a free port, without starting the stack.
  let status = 200;
  const server = createServer((req, res) => res.writeHead(req.url === "/api/ready" ? status : 404).end());
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const script = command[3].replace(":8000/", `:${server.address().port}/`);
  const probe = () => promisify(execFile)("python3", ["-c", script], { timeout: 5000 });
  await probe();
  status = 503;
  await assert.rejects(probe(), { code: 1 });
});
