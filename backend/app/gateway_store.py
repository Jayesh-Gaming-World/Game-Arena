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


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    prompt: str = Field(min_length=1, max_length=32000)
    model: str = Field(min_length=1, max_length=256)
    tool_ids: list[Literal["arena"]] = Field(default_factory=list, max_length=1)
    frequency: Literal["hourly", "daily"]
    at: StrictInt = Field(ge=0, le=59)
    enabled: StrictBool = True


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
              CREATE TABLE IF NOT EXISTS totals (
                provider TEXT, day TEXT, requests INTEGER, input_tokens INTEGER,
                output_tokens INTEGER, cached_input_tokens INTEGER, PRIMARY KEY(provider,day));
              CREATE TABLE IF NOT EXISTS clients (
                id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, models TEXT, key_hash TEXT UNIQUE);
              CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY, config TEXT, slot TEXT, last_run TEXT, result TEXT, error TEXT);
            """)

    def connect(self):
        return sqlite3.connect(self.path, isolation_level=None, timeout=2)

    def record(self, provider, usage, today=None):
        counters = values(usage)
        self.session[provider].update(counters)
        with closing(self.connect()) as db:
            db.execute("""INSERT INTO totals VALUES(?,?,?,?,?,?)
                ON CONFLICT(provider,day) DO UPDATE SET requests=requests+1,
                input_tokens=input_tokens+excluded.input_tokens,
                output_tokens=output_tokens+excluded.output_tokens,
                cached_input_tokens=cached_input_tokens+excluded.cached_input_tokens""",
                       (provider, (today or date.today()).isoformat(), *counters.values()))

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
            if not job.prompt.strip() or (job.frequency == "daily" and job.at > 23):
                raise HTTPException(422, "Choose a prompt and a valid local time.")
            identity = identity or secrets.token_hex(12)
            db.execute("""INSERT INTO schedules(id,config) VALUES(?,?)
                          ON CONFLICT(id) DO UPDATE SET config=excluded.config""", (identity, job.model_dump_json()))
        return {"id": identity}

    async def tick(self, now, run):
        # Claim a local wall-clock slot before dispatch. No missed-run replay or DST duplicates.
        slot = now.strftime("%Y-%m-%dT%H:%M")
        await asyncio.gather(*(self._dispatch(job, now, slot, run) for job in self.schedules()))

    async def _dispatch(self, job, now, slot, run):
        if not job["enabled"]:
            return
        if job["frequency"] == "daily":
            if (now.hour, now.minute) != (job["at"], 0):
                return
        elif now.minute != job["at"]:
            return
        config = Schedule.model_validate({k: job[k] for k in Schedule.model_fields}).model_dump_json()
        with closing(self.connect()) as db:
            claimed = db.execute("""UPDATE schedules SET slot=?,last_run=?,result=NULL,error=?
                WHERE id=? AND config=? AND (slot IS NULL OR slot<?)""",
                (slot, now.isoformat(), "Running or interrupted", job["id"], config, slot)).rowcount
        if not claimed:
            return
        result = error = None
        try:
            result = (await asyncio.wait_for(run(job), timeout=180))[:32000]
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
