"""Constrained Game Arena agent tools. No model-provided commands execute on the host."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import tempfile

from fastapi import HTTPException
from app.gateway_inference import ToolDefinition

REPO = "Jayesh-Gaming-World/Game-Arena"
ORIGIN = f"https://github.com/{REPO}.git"
IMAGE = "game-arena-agent:local"
PROTECTED = frozenset("""
AGENTS.md CLAUDE.md CONTRIBUTING.md CODEOWNERS docs/CODEOWNERS docs/ci.md docs/pr-lifecycle-claims.md
docs/review-knowledge.md docs/feedback-mcp.md backend/app/test_suites_catalog.json
tools/check_pr_rules.mjs tools/maintainer_approvers.mjs tools/maintainer-approvers.json
tools/review_verdict.mjs tools/app-merge-gate.mjs tools/app-review-gate.mjs tools/pr-owner-labels.mjs tools/maintainer-approval-label.mjs
backend/app/distributed_review.py backend/app/maintainer_merge.py backend/app/maintainer_ci.py
backend/app/pr_lifecycle.py backend/app/pr_workflow.py backend/app/workflow_backfill.py backend/app/workflow_evidence.py
""".lower().split())
RULES = ("AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "docs/agents", "docs/ci.md",
         "docs/pr-lifecycle-claims.md", "docs/review-knowledge.md", ".github")
SECRET = re.compile(r"(^|/)(?:\.env[^/]*|\.git|\.ssh|\.aws|\.config|\.npmrc|\.netrc|\.docker|"
                    r"\.openclaw|node_modules|\.venv|__pycache__|credentials[^/]*|id_rsa|id_ed25519|"
                    r"[^/]*\.(?:env|pem|key|keystore|p12|pfx|db|sqlite3?))(/|$)", re.I)
SHA = re.compile("[a-f0-9]{40}")
LIMIT = 20000


def require(ok, detail="Workspace action denied."):
    if not ok:
        raise HTTPException(403, detail)


def _number(value):
    require(type(value) is int and 0 < value < 2**31)
    return value


def _safe_path(name, write=False):
    require(isinstance(name, str) and 0 < len(name) < 512 and name.isascii() and name.isprintable())
    require(not name.startswith(("/", "-", ":")) and "\\" not in name)
    require(not SECRET.search(name) and all(x not in ("", ".", "..") for x in name.split("/")))
    if write:
        require(name.lower() not in PROTECTED and not name.lower().startswith((".github/", "docs/agents/")))
        require(all(not x.startswith(".") and re.fullmatch("[A-Za-z0-9_][A-Za-z0-9_.-]*", x)
                    for x in name.split("/")), "Use an ordinary relative source path.")


def _definition(group, action, name, description, **fields):
    attrs = {}
    for key, kind in fields.items():
        attrs[key] = ({"type": "array", "items": {"type": "string"}, "maxItems": 64}
                      if kind == list else {"type": "integer" if kind == int else "string"})
    spec = {"type": "object", "properties": attrs, "additionalProperties": False,
            "required": [k for k, v in fields.items() if v is not None and k != "offset"]}
    return group, action, ToolDefinition(type="function", function={
        "name": name, "description": description, "parameters": spec})


async def _run(*argv, cwd=None, timeout=35, allow_failure=False):
    # Never inherit provider keys, tokens or Git environment overrides.
    env = {"HOME": str(Path.home()), "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
           "GH_PROMPT_DISABLED": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_LITERAL_PATHSPECS": "1", "LC_ALL": "C"}
    try:
        proc = await asyncio.create_subprocess_exec(*argv, env=env, cwd=cwd, start_new_session=True,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
            if allow_failure else asyncio.subprocess.DEVNULL)
    except OSError:
        raise HTTPException(503, f"{argv[0]} is unavailable.") from None
    try:
        async with asyncio.timeout(timeout):
            output = bytearray()
            while chunk := await proc.stdout.read(65536):
                if len(output) < 1024 * 1024:
                    output.extend(chunk)
            status = await proc.wait()
    except TimeoutError:
        raise HTTPException(504, f"{argv[0]} timed out.") from None
    finally:
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.communicate()
    if status and not allow_failure:
        raise HTTPException(409, f"{argv[0]} failed. Verify access, current branch and clean working tree.")
    result = output.decode(errors="replace")
    return f"Exit {status}\n{result[-LIMIT:]}" if allow_failure else result.rstrip("\n")


class Workspace:
    def __init__(self, root: Path, actor="router"):
        self.root = Path(root).absolute()
        self.actor = actor

    @staticmethod
    def definitions():
        d = _definition
        return [
            d("files", False, "files_list", "List source paths under a relative directory.", path=None),
            d("files", False, "files_read", "Read a text file from character offset (start at 0).", path=str, offset=int),
            d("files", False, "files_search", "Find literal text across source files.", query=str),
            d("files", True, "files_write", "For edits pass old_text matching exactly once and content as replacement. Omit old_text only to create or replace a whole file.", path=str, content=str, old_text=None),
            d("github", False, "git_status", "Show the local branch and changed paths."),
            d("github", False, "git_diff", "Show local changes to tracked source."),
            d("github", False, "github_list_prs", "List open Game Arena PRs."),
            d("github", False, "github_get_pr", "Get live PR identity and head.", number=int),
            d("github", False, "github_checks", "List CI check statuses.", number=int),
            d("github", True, "git_branch", "Start a dedicated branch from fresh main.", feedback_id=int, title=str),
            d("github", True, "git_checkout_pr", "Check out your claimed fork draft.", number=int),
            d("github", True, "git_commit", "Commit explicitly listed files only.", message=str, paths=list),
            d("github", True, "git_push", "Push this branch to your fork without force."),
            d("github", True, "github_open_draft", "Open a draft PR. Provide Summary, Checklist and Verification sections.",
              title=str, body=str),
            d("terminal", True, "terminal_run", "Use pwd, ls, cat, head, wc -l or grep in the local workspace sandbox. App runs and tests use Docker. No shell chaining.", command=str),
            d("docker", True, "docker_build", "Run npm run build in an offline Docker snapshot."),
            d("docker", True, "docker_test", "Run a single tools/*.test.mjs or backend/tests/test_*.py in Docker.", path=str),
        ]

    async def _git(self, *args):
        return await _run("git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
                          "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
                          *args, cwd=self.root, timeout=120)

    async def _login(self):
        login = await _run("gh", "api", "--hostname", "github.com", "user", "--jq", ".login")
        require(re.fullmatch("[a-zA-Z0-9-]{1,39}", login), "GitHub login unavailable.")
        return login

    def _ready(self):
        return (self.root / ".git").is_dir() and not (self.root / ".git").is_symlink() and not self.root.is_symlink()

    async def setup(self):
        if not self.root.exists():
            self.root.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=self.root.parent) as tmp:
                dest = Path(tmp) / "clone"
                await _run("git", "-c", "core.hooksPath=/dev/null", "clone", "--single-branch", "--branch",
                           "main", ORIGIN, str(dest), timeout=240)
                dest.chmod(0o700)
                dest.rename(self.root)
        await self._verify()
        return await self.identity()

    async def _verify(self):
        require(self._ready(), "Set up the isolated clone first.")
        require(await self._git("remote", "get-url", "origin") == ORIGIN, "Unexpected workspace origin.")

    async def identity(self):
        result = dict(login=None, repo_access=False, docker_access=False, workspace_write=False, ready=False)
        try:
            result["login"] = await self._login()
            result["repo_access"] = (await _run("gh", "api", "--hostname", "github.com",
                                     "repos/" + REPO, "--jq", ".permissions.pull")) == "true"
        except HTTPException:
            pass
        try:
            await _run("docker", "image", "inspect", IMAGE, "--format", "{{.Id}}", timeout=8)
            result["docker_access"] = True
        except HTTPException:
            pass
        if self._ready():
            await self._verify()
            result.update(ready=True, workspace_write=os.access(self.root, os.W_OK))
        return result

    async def live_pr(self, number):
        data = json.loads(await _run("gh", "api", "--hostname", "github.com",
                                     f"repos/{REPO}/pulls/{_number(number)}"))
        head = data["head"]
        require(head.get("repo") and SHA.fullmatch(head["sha"]), "PR head no longer available.")
        return dict(number=number, head_sha=head["sha"], owner=data["user"]["login"],
                    branch=head["ref"], repository=head["repo"]["full_name"], draft=data["draft"],
                    state=data["state"], base=data["base"]["ref"], mergeable=data["mergeable"],
                    title=data["title"])

    async def head(self, number):
        return (await self.live_pr(number))["head_sha"]

    async def branch(self):
        return await self._git("branch", "--show-current")

    @property
    def _metadata(self):
        return self.root / ".git" / "arena-work.json"

    def binding(self):
        if not self._ready() or not self._metadata.exists():
            return {}
        return json.loads(self._metadata.read_text())

    def _bind(self, **fields):
        with tempfile.NamedTemporaryFile("w", dir=self._metadata.parent, delete=False) as f:
            json.dump(dict(fields, actor=self.actor), f)
        Path(f.name).replace(self._metadata)

    async def _checked_branch(self):
        work = self.binding()
        require(work and work["actor"] == self.actor and work["branch"] == await self.branch()
                and work["branch"].lower() not in ("main", "master"), "Select a dedicated agent branch first.")
        return work

    async def _draft(self, number, login):
        pr = await self.live_pr(number)
        require(pr["draft"] and pr["state"] == "open" and pr["base"] == "main" and
                pr["owner"] == login and pr["repository"] == login + "/Game-Arena" and
                pr["branch"].lower() not in ("main", "master") and
                re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9./_-]*", pr["branch"]), "An owned fork draft is required.")
        await self._git("check-ref-format", "--branch", pr["branch"])
        return pr

    async def _verify_fork(self, fork):
        access = json.loads(await _run("gh", "api", "--hostname", "github.com", "repos/" + fork))
        require(access.get("permissions", {}).get("push") is True and
                (access.get("parent") or {}).get("full_name") == REPO, "A writable Game Arena fork is required.")

    async def _git_change(self, name, args):
        login = await self._login()
        fork = login + "/Game-Arena"
        remote = f"https://github.com/{fork}.git"
        if name in ("git_branch", "git_checkout_pr"):
            require(not await self._git("status", "--porcelain"), "Commit local edits before changing branches.")
            if name == "git_branch":
                feedback = _number(args["feedback_id"])
                slug = re.sub("[^a-z0-9]+", "-", args["title"].lower()).strip("-")[:48]
                require(slug)
                branch = f"feat/{feedback}-{slug}"
                await self._git("fetch", "origin", "main")
                await self._git("switch", "--no-track", "-c", branch, "origin/main")
                self._bind(branch=branch, feedback_id=feedback, owner=login)
            else:
                pr = await self._draft(args["number"], login)
                await self._verify_fork(fork)
                branch = pr["branch"]
                await self._git("fetch", remote, "refs/heads/" + branch)
                require(await self._git("rev-parse", "FETCH_HEAD") == pr["head_sha"])
                branches = await self._git("branch", "--list", branch)
                if branches:
                    await self._git("switch", branch)
                    await self._git("merge", "--ff-only", "FETCH_HEAD")
                else:
                    await self._git("switch", "-c", branch, "FETCH_HEAD")
                require(await self._git("rev-parse", "HEAD") == pr["head_sha"])
                self._bind(branch=branch, number=pr["number"], owner=login, head_sha=pr["head_sha"])
            return branch
        work = await self._checked_branch()
        require(login == work["owner"])
        branch = work["branch"]
        if name == "git_commit":
            paths = args["paths"]
            require(paths and len(paths) <= 64 and args["message"].strip())
            for path in paths:
                self._path(path, write=True)
            await self._git("add", "--", *paths)
            return await self._git("-c", "user.name=" + login, "-c", f"user.email={login}@users.noreply.github.com",
                                   "commit", "--only", "-m", args["message"], "--", *paths)
        await self._verify_fork(fork)
        require(not await self._git("status", "--porcelain"), "Commit all changes first.")
        sha = await self._git("rev-parse", "HEAD")
        if not work.get("number") and work.get("head_sha"):
            opened = await _run("gh", "api", "--hostname", "github.com", "-X", "GET",
                                f"repos/{REPO}/pulls", "-f", f"head={login}:{branch}", "--jq", "length")
            require(opened == "0", "An open PR already uses this branch. Claim it and check it out first.")
        if name == "git_push":
            if work.get("number"):
                pr = await self._draft(work["number"], login)
                require(pr["branch"] == branch and pr["head_sha"] == work["head_sha"], "PR head changed.")
            refs = await self._git("ls-remote", remote, "refs/heads/" + branch)
            require((refs.split()[0] if refs else None) == work.get("head_sha"), "Fork branch changed.")
            await self._git("push", remote, "HEAD:refs/heads/" + branch)
            self._bind(**{k: v for k, v in work.items() if k not in ("actor", "head_sha")}, head_sha=sha)
            return sha
        require(not work.get("number") and sha == work.get("head_sha"), "Push the new branch before opening a draft.")
        require(re.fullmatch("[a-z0-9-]+", self.actor) and "\n" not in args["title"])
        await self._git("fetch", "origin", "main")
        rules = await self._git("log", "-1", "--format=%H", "origin/main", "--", *RULES)
        require(SHA.fullmatch(rules))
        title = args["title"] + f" (#{work['feedback_id']})"
        body = (f"Feedback: `#{work['feedback_id']}`\nLifecycle-Owner: {login} ({self.actor})\n"
                f"Rules: {rules}\n\n{args['body']}")
        opened = json.loads(await _run("gh", "api", "--hostname", "github.com", "-X", "POST",
                                       f"repos/{REPO}/pulls", "-f", "base=main", "-f", f"head={login}:{branch}",
                                       "-f", "title=" + title, "-f", "body=" + body, "-F", "draft=true"))
        require(opened.get("draft") is True and opened["head"]["sha"] == sha, "Check the published draft head.")
        self._bind(owner=login, branch=branch, head_sha=sha, feedback_id=work["feedback_id"], number=opened["number"])
        return opened["html_url"]

    async def rules(self):
        await self._verify()
        await self._git("fetch", "origin", "main")
        sha = await self._git("log", "-1", "--format=%H", "origin/main", "--", *RULES)
        text = await self._git("show", "origin/main:AGENTS.md")
        return f"Upstream rules revision {sha}. AGENTS.md excerpt:\n" + text[:7750]

    async def pr_action(self, number, action, head_sha):
        require(action in {"mark_ready", "convert_to_draft"})
        login = await self._login()
        pr = await self.live_pr(number)
        require(pr["owner"] == login and pr["repository"] == login + "/Game-Arena" and
                pr["base"] == "main" and pr["state"] == "open" and pr["head_sha"] == head_sha and
                pr["draft"] == (action == "mark_ready"), "Live PR no longer matches the claim.")
        args = ("--undo",) if action == "convert_to_draft" else ()
        await _run("gh", "pr", "ready", str(number), "--repo", REPO, *args)
        after = await self.live_pr(number)
        require(after["head_sha"] == head_sha and after["draft"] != pr["draft"], "Verify PR state before continuing.")
        return action

    def _path(self, name, write=False):
        _safe_path(name, write)
        path = self.root / name
        require(path.resolve().is_relative_to(self.root.resolve()))
        for part in (path, *path.parents):
            if part == self.root:
                break
            require(not part.is_symlink())
        require(not path.exists() or (path.is_file() and path.stat().st_nlink == 1))
        return path

    async def _sources(self):
        paths = await self._git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
        for name in paths.split("\0"):
            if not name:
                continue
            try:
                file = self._path(name)
            except (OSError, HTTPException, RuntimeError):
                continue
            if file.is_file():
                yield name, file

    async def _files(self, name, args):
        if name == "files_write":
            await self._checked_branch()
            file = self._path(args["path"], write=True)
            content = args["content"]
            if "old_text" in args:
                old = args["old_text"]
                require(old and file.is_file() and file.stat().st_size <= 256000,
                        "Select a nonempty source fragment in an existing file up to 256 KB.")
                visible = await self._git("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", args["path"])
                require(args["path"] in visible.split("\0"), "Source unavailable.")
                file = self._path(args["path"], write=True)
                data = file.read_bytes()
                try:
                    source = data.decode("utf-8")
                except UnicodeError:
                    raise HTTPException(422, "Select UTF-8 source.") from None
                start = source.find(old)
                if start < 0 or source.find(old, start + 1) >= 0:
                    raise HTTPException(409, "No edit made. Read the file and match exactly one fragment.")
                content = source[:start] + content + source[start+len(old):]
            require(len(content.encode()) <= 256000, "Write at most 256 KB per file.")
            file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile("w", encoding="utf8", dir=file.parent, delete=False) as f:
                f.write(content)
                if file.exists() and os.access(file, os.X_OK):
                    os.fchmod(f.fileno(), 0o700)
            Path(f.name).replace(file)
            return "Saved " + args["path"]
        if name == "files_read":
            file = self._path(args["path"])
            visible = await self._git("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", args["path"])
            require(args["path"] in visible.split("\0"))
            offset = args.get("offset", 0)
            require(file.is_file() and file.stat().st_size <= 2_000_000 and offset >= 0)
            return file.read_text(encoding="utf8", errors="replace")[offset:offset+LIMIT]
        if name == "files_list":
            prefix = args.get("path", "").rstrip("/")
            if prefix and prefix != ".":
                _safe_path(prefix)
            else:
                prefix = ""
            return "\n".join([n async for n, _ in self._sources() if not prefix or n.startswith(prefix + "/")])[:LIMIT]
        found = []
        require(0 < len(args["query"]) <= 256)
        async for path, file in self._sources():
            if file.stat().st_size > 2_000_000:
                continue
            try:
                for line_no, line in enumerate(file.read_text(encoding="utf8").splitlines(), 1):
                    if args["query"] in line:
                        found.append(f"{path}:{line_no}: {line[:240]}")
                        if len(found) >= 60:
                            return "\n".join(found)[:LIMIT]
            except UnicodeDecodeError:
                continue
        return "\n".join(found)

    async def _docker(self, name, args):
        backend = False
        if name == "terminal_run":
            require(0 < len(args["command"]) <= 8000)
            command = ["sh", "-c", args["command"]]
        elif name == "docker_build":
            command = ["npm", "run", "build"]
        else:
            target = args["path"]
            self._path(target)
            backend = bool(re.fullmatch(r"backend/tests/test_[A-Za-z0-9_]+\.py", target))
            require(backend or re.fullmatch(r"tools/[a-zA-Z0-9_.-]+\.test\.mjs", target), "Select one test file.")
            command = (["python3", "-m", "pytest", "-q", target] if backend else ["node", "--test", target])

        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "source"
            source.mkdir(mode=0o755)
            total = 0
            async for path, file in self._sources():
                total += file.stat().st_size
                require(total <= 500_000_000, "The workspace exceeds the test snapshot limit.")
                destination = source / path
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(file, destination)
                destination.chmod(0o755 if os.access(file, os.X_OK) else 0o644)

            tag = "arena-agent-" + secrets.token_hex(10)
            db = tag + "-database"
            network = "none"
            extra = []
            try:
                if backend:
                    await _run("docker", "run", "--rm", "--pull=never", "--network=none", "--name", db,
                               "--memory=512m", "--pids-limit=128", "-d", "-e", "POSTGRES_USER=arena_ci",
                               "-e", "POSTGRES_DB=arena_test", "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:16")
                    network = "container:" + db
                    extra = ["-e", "TEST_DATABASE_URL=postgres://arena_ci:test@127.0.0.1:5432/arena_test"]
                    for _ in range(30):
                        check = await _run("docker", "exec", db, "pg_isready", "-h", "127.0.0.1",
                                           "-U", "arena_ci", "-d", "arena_test", allow_failure=True)
                        if check.startswith("Exit 0\n"):
                            break
                        await asyncio.sleep(.5)
                    else:
                        raise HTTPException(503, "Disposable PostgreSQL did not start.")
                # Some offline images ship npm's npx entry point without a PATH link.
                script = ('set -e; export npm_config_offline=true EXPO_OFFLINE=1 CI=1; '
                          'if ! command -v npx >/dev/null && [ -x /usr/local/lib/node_modules/npm/bin/npx-cli.js ]; then '
                          'ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /tmp/npx; export PATH="/tmp:$PATH"; fi; '
                          'mkdir /tmp/source; cd /tmp/source; cp -R /snapshot/. .; '
                          'mkdir -p client; ln -s /app/node_modules node_modules; ln -s /app/client/node_modules client/node_modules; exec "$@"')
                return await _run("docker", "run", "--rm", "--pull=never", "--name", tag, "--network", network,
                                  "--read-only", "--user=1000:1000", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                                  "--pids-limit=256", "--memory=3g", "--cpus=2", "--tmpfs=/tmp:rw,exec,size=1500m",
                                  "--mount", f"type=bind,src={source},dst=/snapshot,readonly", "-w", "/tmp",
                                  "-e", "HOME=/tmp", "-e", "PYTHONPATH=/tmp/source/backend",
                                  *extra, "--entrypoint", "sh", IMAGE, "-c", script, "run", *command,
                                  timeout=240, allow_failure=True)
            finally:
                await _run("docker", "rm", "-f", tag, *([db] if backend else []), allow_failure=True)

    async def call(self, name, args):
        specs = {tool.function.name: tool.function.parameters for _, _, tool in self.definitions()}
        require(name in specs and isinstance(args, dict))
        props = specs[name]["properties"]
        require(set(args) <= set(props) and set(specs[name]["required"]) <= set(args))
        for k, value in args.items():
            expected = {"integer": int, "string": str, "array": list}[props[k]["type"]]
            require(type(value) is expected and (expected != str or "\0" not in value))
        if name == "github_get_pr":
            return json.dumps(await self.live_pr(args["number"]))
        if name == "github_list_prs":
            return (await _run("gh", "pr", "list", "--repo", REPO, "--limit", "100", "--json",
                               "number,title,isDraft,headRefOid,mergeable"))[:LIMIT]
        if name == "github_checks":
            head = await self.head(args["number"])
            return (await _run("gh", "api", "--hostname", "github.com", f"repos/{REPO}/commits/{head}/check-runs",
                               "--jq", ".check_runs[]|{name,status,conclusion,html_url}"))[:LIMIT]
        await self._verify()
        if name.startswith("files_"):
            return await self._files(name, args)
        if name == "git_status":
            return (await self._git("status", "--short", "--branch"))[:LIMIT]
        if name == "git_diff":
            names = [path async for path, _ in self._sources()]
            if not names:
                return ""
            return (await self._git("diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", *names))[:LIMIT]
        if name == "terminal_run":
            from app.agent_sandbox.dispatch import terminal
            return await terminal(self, args["command"])
        if name in ("docker_build", "docker_test"):
            return await self._docker(name, args)
        return await self._git_change(name, args)
