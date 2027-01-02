"""Private local state. Calendar periods use the machine's local clock."""
import asyncio
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import sqlite3

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, ValidationError
from typing import Literal

from app.gateway_auth import _open_private


class AgentSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actor: str = Field(pattern=r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$", max_length=32)
    permissions: dict[Literal["files", "github", "terminal", "docker", "arena"],
                      Literal["read", "ask", "auto"]] = Field(min_length=1)
    budget: StrictInt = Field(ge=1000, le=1000000)
    local_tools: list[str] | None = Field(default=None, max_length=7)


class AgentConfig(AgentSettings):
    unattended_writes: StrictBool = False


class AgentProfile(AgentSettings):
    # No model, credentials, verification result or scheduled consent.
    revision: StrictInt = Field(ge=0, le=2**53 - 1)
    local_tools: list[str] = Field(max_length=7)
    tool_ids: list[str] = Field(max_length=16)


class ProfileRun(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actor: str = Field(pattern=r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$", max_length=32)
    profile_revision: StrictInt = Field(gt=0, le=2**53 - 1)
    unattended_writes: StrictBool = False


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    prompt: str = Field(min_length=1, max_length=32000)
    model: str = Field(min_length=1, max_length=256)
    tool_ids: list[Literal["arena"]] = Field(default_factory=list, max_length=1)
    frequency: Literal["minutely", "hourly", "daily", "weekly"]
    weekday: StrictInt | None = Field(default=None, ge=0, le=6)
    at: StrictInt = Field(ge=0, le=59)
    enabled: StrictBool = True
    agent: AgentConfig | ProfileRun | None = None


def digest(key):
    return sha256(key.encode()).hexdigest()


def values(usage):
    def count(n):
        return n if type(n) is int and 0 <= n < 2**48 else 0

    details = usage.get("prompt_tokens_details")
    return dict(requests=1, input_tokens=count(usage.get("prompt_tokens")),
                output_tokens=count(usage.get("completion_tokens")),
                cached_input_tokens=count(details.get("cached_tokens") if isinstance(details, dict) else 0))


class RouterStore:
    def __init__(self, path: Path):
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.close(_open_private(path, os.O_CREAT | os.O_RDWR))
        self.path = path
        self.session = defaultdict(Counter)
        with closing(self.connect()) as db:
            db.executescript("""
              CREATE TABLE IF NOT EXISTS agent_profiles (
                revision INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT UNIQUE NOT NULL, settings TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS usage_preferences (
                id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
              CREATE TABLE IF NOT EXISTS registrations (
                actor TEXT PRIMARY KEY, model TEXT, login TEXT);
              CREATE TABLE IF NOT EXISTS activity (
                id INTEGER PRIMARY KEY, at TEXT, model TEXT, actor TEXT, tool TEXT, status TEXT, detail TEXT);
              CREATE TABLE IF NOT EXISTS retired_providers (
                provider TEXT PRIMARY KEY, name TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS totals (
                provider TEXT, day TEXT, requests INTEGER, input_tokens INTEGER,
                output_tokens INTEGER, cached_input_tokens INTEGER, PRIMARY KEY(provider,day));
              CREATE TABLE IF NOT EXISTS clients (
                id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, models TEXT, key_hash TEXT UNIQUE);
              CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY, config TEXT, slot TEXT, last_run TEXT, result TEXT, error TEXT);
            """)
            row = db.execute("SELECT enabled FROM usage_preferences WHERE id=1").fetchone()
            self.track_usage = row is None or bool(row[0])

    def set_usage_tracking(self, enabled: bool):
        with closing(self.connect()) as db:
            db.execute("INSERT OR REPLACE INTO usage_preferences VALUES(1,?)", (enabled,))
        self.track_usage = enabled

    def connect(self):
        return sqlite3.connect(self.path, isolation_level=None, timeout=2)

    def retire_provider(self, provider, name):
        with closing(self.connect()) as db:
            db.execute("INSERT OR REPLACE INTO retired_providers VALUES(?,?)", (provider, name))

    def retired_provider_names(self):
        with closing(self.connect()) as db:
            return {key: name + " (removed)" for key, name in db.execute(
                "SELECT provider,name FROM retired_providers WHERE provider IN (SELECT provider FROM totals)")}

    def record(self, provider, usage, today=None):
        if not self.track_usage:
            return False
        counters = values(usage)
        self.session[provider].update(counters)
        with closing(self.connect()) as db:
            db.execute("""INSERT INTO totals VALUES(?,?,?,?,?,?)
                ON CONFLICT(provider,day) DO UPDATE SET requests=requests+1,
                input_tokens=input_tokens+excluded.input_tokens,
                output_tokens=output_tokens+excluded.output_tokens,
                cached_input_tokens=cached_input_tokens+excluded.cached_input_tokens""",
                       (provider, (today or date.today()).isoformat(), *counters.values()))
        return True

    def usage(self, today=None):
        today = today or date.today()
        monday = (today - timedelta(days=today.weekday())).isoformat()
        result = {}
        with closing(self.connect()) as db:
            for provider, day, *counts in db.execute("SELECT * FROM totals"):
                if provider not in result:
                    result[provider] = {period: Counter(dict.fromkeys(values({}), 0))
                                        for period in ("session", "today", "week", "lifetime")}
                    result[provider]["session"].update(self.session[provider])
                for period, include in (("today", day == today.isoformat()),
                                        ("week", monday <= day <= today.isoformat()), ("lifetime", True)):
                    if include:
                        result[provider][period].update(dict(zip(values({}), counts)))
        return result

    def profiles(self):
        with closing(self.connect()) as db:
            return [dict(actor=actor, revision=rev, **json.loads(settings))
                    for actor, rev, settings in db.execute(
                        "SELECT actor,revision,settings FROM agent_profiles ORDER BY actor")]

    def profile(self, actor, revision):
        with closing(self.connect()) as db:
            row = db.execute("SELECT settings FROM agent_profiles WHERE actor=? AND revision=?",
                             (actor, revision)).fetchone()
        if not row:
            raise HTTPException(409, "Profile changed or deleted. Reload before running.")
        return AgentProfile(actor=actor, revision=revision, **json.loads(row[0]))

    def edit_profile(self, actor, revision, profile=None):
        # A new revision also prevents delete/recreate from reviving old schedules.
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if revision:
                current = db.execute("SELECT settings FROM agent_profiles WHERE actor=? AND revision=?",
                                     (actor, revision)).fetchone()
                if not current:
                    raise HTTPException(409, "Profile changed or deleted. Reload before saving.")
                if profile and json.loads(current[0]) == profile.model_dump(exclude={"actor", "revision"}):
                    return profile.model_dump()
                db.execute("DELETE FROM agent_profiles WHERE actor=?", (actor,))
            if profile is None:
                return {"ok": True}
            try:
                settings = profile.model_dump_json(exclude={"actor", "revision"})
                rev = db.execute("INSERT INTO agent_profiles(actor,settings) VALUES(?,?)",
                                 (actor, settings)).lastrowid
            except sqlite3.IntegrityError:
                raise HTTPException(409, "Profile already exists. Select it to edit.") from None
            return {**profile.model_dump(), "revision": rev}

    def registered(self, actor, model, login, *, save=False):
        with closing(self.connect()) as db:
            if not login:
                return False
            if save:
                db.execute("INSERT OR REPLACE INTO registrations VALUES(?,?,?)", (actor, model, login))
            return db.execute("SELECT 1 FROM registrations WHERE actor=? AND model=? AND login=?",
                              (actor, model, login)).fetchone() is not None

    def log(self, model, actor, tool, status, detail):
        # Persist metadata only. Never log arguments, prompts or command output.
        row = dict(at=datetime.now().astimezone().isoformat(), model=model, actor=actor,
                   tool=tool, status=status, detail=detail)
        with closing(self.connect()) as db:
            db.execute("INSERT INTO activity(at,model,actor,tool,status,detail) VALUES(?,?,?,?,?,?)",
                       tuple(row.values()))
            db.execute("DELETE FROM activity WHERE id <= (SELECT max(id)-500 FROM activity)")
        return row

    def recent(self):
        with closing(self.connect()) as db:
            db.row_factory = sqlite3.Row
            return [dict(row) for row in db.execute(
                "SELECT at,model,actor,tool,status,detail FROM activity ORDER BY id DESC LIMIT 60")]

    def apps(self):
        with closing(self.connect()) as db:
            return [dict(id=i, name=n, models=json.loads(m)) for i, n, m in
                    db.execute("SELECT id,name,models FROM clients ORDER BY name")]

    def permissions(self, authorization):
        if not authorization.isascii() or not authorization.startswith("Bearer ") or len(authorization) > 128:
            return None
        with closing(self.connect()) as db:
            row = db.execute("SELECT models FROM clients WHERE key_hash=?",
                             (digest(authorization[7:]),)).fetchone()
            return json.loads(row[0]) if row else None

    def app(self, data):
        name, models = data.get("name"), data.get("models")
        if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 64 or not isinstance(models, list)
                or not 1 <= len(models) <= 128
                or not all(isinstance(m, str) and 1 <= len(m) <= 256 for m in models)):
            raise HTTPException(422, "Choose an app name and at least one model.")
        identity = data.get("id") or secrets.token_hex(12)
        key = secrets.token_urlsafe(32) if not data.get("id") or data.get("rotate") is True else None
        fields = (name.strip(), json.dumps(sorted(set(models))), digest(key) if key else None, identity)
        try:
            with closing(self.connect()) as db:
                if not data.get("id"):
                    db.execute("INSERT INTO clients(name,models,key_hash,id) VALUES(?,?,?,?)", fields)
                elif not db.execute("UPDATE clients SET name=?,models=?,key_hash=coalesce(?,key_hash) WHERE id=?",
                                    fields).rowcount:
                    raise HTTPException(404, "Unknown app.")
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Choose a unique app name.") from None
        return {"id": identity, **({"key": key} if key else {})}

    def delete(self, kind, identity):
        query = {"apps": "DELETE FROM clients WHERE id=?", "schedules": "DELETE FROM schedules WHERE id=?"}
        with closing(self.connect()) as db:
            db.execute(query[kind], (identity,))

    def schedules(self):
        with closing(self.connect()) as db:
            return [dict(id=i, **json.loads(c), last_run=t, result=r, error=e) for i, c, t, r, e in
                    db.execute("SELECT id,config,last_run,result,error FROM schedules ORDER BY rowid DESC")]

    def schedule(self, payload):
        data = dict(payload)
        identity = data.pop("id", None)
        with closing(self.connect()) as db:
            if identity:
                row = db.execute("SELECT config FROM schedules WHERE id=?", (identity,)).fetchone()
                if not row:
                    raise HTTPException(404, "Unknown schedule.")
                data = {**json.loads(row[0]), **data}
            try:
                job = Schedule.model_validate(data)
            except ValidationError:
                raise HTTPException(422, "Check the prompt, schedule and read-only Game Arena selection.") from None
            if (not job.prompt.strip() or (job.frequency in ("daily", "weekly") and job.at > 23)
                    or (job.frequency == "minutely" and not job.at)
                    or (job.frequency == "weekly") != (job.weekday is not None)):
                raise HTTPException(422, "Choose a prompt and a valid local time.")
            identity = identity or secrets.token_hex(12)
            initial = datetime.now().strftime("%Y-%m-%dT%H:%M") if job.frequency == "minutely" else None
            db.execute("""INSERT INTO schedules(id,config,slot) VALUES(?,?,?)
                          ON CONFLICT(id) DO UPDATE SET config=excluded.config,slot=coalesce(excluded.slot,slot)""",
                       (identity, job.model_dump_json(exclude_none=True), initial))
        return {"id": identity}

    async def tick(self, now, run):
        # Claim a local wall-clock slot before dispatch. No missed-run replay or DST duplicates.
        slot = now.strftime("%Y-%m-%dT%H:%M")
        await asyncio.gather(*(self._dispatch(job, now, slot, run) for job in self.schedules()))

    async def _dispatch(self, job, now, slot, run):
        if not job["enabled"]:
            return
        if job["frequency"] == "weekly" and job["weekday"] != now.weekday():
            return
        if job["frequency"] in ("daily", "weekly"):
            if (now.hour, now.minute) != (job["at"], 0):
                return
        elif job["frequency"] == "hourly" and now.minute != job["at"]:
            return
        config = Schedule.model_validate({k: job[k] for k in Schedule.model_fields if k in job})
        threshold = slot
        if config.frequency == "minutely":
            threshold = (now - timedelta(minutes=config.at - 1)).strftime("%Y-%m-%dT%H:%M")
        with closing(self.connect()) as db:
            claimed = db.execute("""UPDATE schedules SET slot=?,last_run=?,result=NULL,error=?
                WHERE id=? AND config=? AND (slot IS NULL OR slot<?)""",
                (slot, now.isoformat(), "Running or interrupted", job["id"], config.model_dump_json(exclude_none=True), threshold)).rowcount
        if not claimed:
            return
        result = error = None
        try:
            result = (await asyncio.wait_for(run(job), timeout=1200 if job.get("agent") else 180))[:32000]
        except HTTPException as exc:
            if (job.get("agent") or {}).get("profile_revision") and exc.status_code == 409:
                error = "Profile unavailable or changed. Check the profile and recreate this schedule."
            else:
                error = "Run failed. Check model access and tool connections."
        except Exception:
            error = "Run failed. Check model access and tool connections."
        with closing(self.connect()) as db:
            db.execute("UPDATE schedules SET result=?,error=? WHERE id=? AND slot=?",
                       (result, error, job["id"], slot))


    async def serve(self, run):
        tasks = set()
        last = None

        async def attempt(now):
            nonlocal last
            try:
                await self.tick(now, run)
            except sqlite3.OperationalError:
                # Another CLI may briefly hold the private database lock.
                last = None

        try:
            while True:
                now = datetime.now().astimezone()
                stamp = now.strftime("%Y-%m-%dT%H:%M")
                if stamp != last:
                    last = stamp
                    task = asyncio.create_task(attempt(now))
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
                await asyncio.sleep(5)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
