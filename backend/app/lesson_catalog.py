"""Read-only, cached retrieval of reusable lessons for the Feedback MCP."""
from collections import Counter, OrderedDict
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
from threading import Lock, RLock
from time import monotonic

import httpx

from app import db, lesson_failure_log
from app.pr_lifecycle import REPOSITORY
from app.runtime_config import getenv

MAP_PATH = Path(__file__).resolve().parents[2] / "docs" / "review-knowledge-areas.json"
SCOPES = ("all_games", "multiplayer", "arena_shell", "single_game")
AREAS = ("lobby", "multiplayer", "hud", "controls", "auth", "presence", "shop",
         "ci-queue", "lifecycle", "docs")
QUALITY = ("perf-load", "perf-runtime", "input-latency", "responsive-layout", "visual-polish",
           "accessibility", "game-feel", "engagement", "netcode", "reliability",
           "security-privacy", "delivery", "maintainability")
PRESETS = ("new_game", "ui_change", "multiplayer", "ci_change", "perf")
FILTERS = ("pr_number", "paths", "feedback_id", "failure_log", "preset", "tags", "scope", "game", "q")
DEFAULT_LIMIT = 15
MAX_LIMIT = 25
CACHE_TTL = 60.0
CACHE_MAX = 128
GITHUB_PAGES = 30
GITHUB_PAGE_SIZE = 100
GITHUB_MAX_BYTES = 8 * 1024 * 1024
GITHUB_DEADLINE = 15.0

_map_lock = RLock()
_cache_lock = Lock()
_map = None
_map_stamp = None
_generation = 0
_cache = OrderedDict()


class LessonError(Exception):
    pass


def _tag(value):
    return re.sub(r"[\s_]+", "-", value.strip().lower())


def _game(value, config=None):
    slug = re.sub(r"[\s-]+", "_", value.strip().lower())
    if config:
        for canonical, aliases in config.get("game_aliases", {}).items():
            if slug == canonical or slug in aliases:
                return canonical
    return slug


def compile_glob(pattern):
    """Compile a case-insensitive repository glob. * and ? stay within one segment."""
    if (not isinstance(pattern, str) or not pattern or len(pattern) > 240
            or not re.fullmatch(r"[A-Za-z0-9_./*?-]+", pattern)
            or any(part in ("", ".", "..") for part in pattern.split("/"))):
        raise ValueError("Invalid lesson mapping glob.")
    parts = pattern.split("/")
    out = []
    for index, part in enumerate(parts):
        last = index == len(parts) - 1
        if part == "**":
            out.append(".*" if last else "(?:[^/]+/)*")
            continue
        if "**" in part:
            raise ValueError("Invalid lesson mapping glob.")
        for char in part:
            out.append("[^/]*" if char == "*" else "[^/]" if char == "?" else re.escape(char))
        if not last:
            out.append("/")
    return re.compile("".join(out), re.IGNORECASE)


def validate_map(data, known_games=None):
    if not isinstance(data, dict) or data.get("version") != 1:
        raise ValueError("Invalid lesson mapping.")
    required = {"version", "paths", "game_aliases", "tag_aliases", "presets"}
    if set(data) != required or any(not isinstance(data[k], dict) for k in required - {"version"}):
        raise ValueError("Invalid lesson mapping.")
    if known_games is None:
        from app.game_control import GAME_SLUGS
        known_games = set(GAME_SLUGS) | {"fast_hoops"}
    games = {_game(g) for g in known_games} | {"fast_hoops"}
    known_tags = set(AREAS) | set(QUALITY) | set(SCOPES) | {_tag(g) for g in games}

    def check(values, allowed):
        if not isinstance(values, list) or not all(isinstance(v, str) and v in allowed for v in values):
            raise ValueError("Unknown or invalid tag in lesson mapping.")

    for pattern, entry in data["paths"].items():
        compile_glob(pattern)
        if not isinstance(entry, dict) or set(entry) != {"area", "game", "scope"}:
            raise ValueError("Invalid lesson mapping entry.")
        check(entry["area"], set(AREAS) | set(QUALITY))
        check(entry["game"], games)
        check(entry["scope"], set(SCOPES))
        if not any(entry.values()):
            raise ValueError("Empty lesson mapping entry.")
    for name, aliases in data["game_aliases"].items():
        if name not in games or not isinstance(aliases, list) or not all(
                isinstance(a, str) and re.fullmatch(r"[a-z0-9_]+", a) for a in aliases):
            raise ValueError("Invalid game alias in lesson mapping.")
    for name, aliases in data["tag_aliases"].items():
        if name not in known_tags or not isinstance(aliases, list) or not all(
                isinstance(a, str) and len(a) <= 32 and re.fullmatch(r"[a-z0-9]+(?:[-_][a-z0-9]+)*", a)
                for a in aliases):
            raise ValueError("Invalid tag alias in lesson mapping.")
    if set(data["presets"]) != set(PRESETS):
        raise ValueError("Invalid lesson presets.")
    for entry in data["presets"].values():
        if not isinstance(entry, dict) or not set(entry) <= {"quality", "area", "scope"}:
            raise ValueError("Invalid lesson preset.")
        check(entry.get("quality", []), set(QUALITY))
        check(entry.get("area", []), set(AREAS))
        check(entry.get("scope", []), set(SCOPES))
        if not any(entry.values()):
            raise ValueError("Empty lesson preset.")
    return data


def load_map():
    """Return the parsed map, reloading only when the file changes."""
    global _map, _map_stamp, _generation
    with _map_lock:
        try:
            stat = MAP_PATH.stat()
            stamp = (str(MAP_PATH), stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size, stat.st_ino)
            if _map is None or stamp != _map_stamp:
                data = validate_map(json.loads(MAP_PATH.read_text(encoding="utf-8")))
                compiled = [(pattern, compile_glob(pattern), entry) for pattern, entry in data["paths"].items()]
                _map = {"data": data, "paths": compiled}
                _map_stamp = stamp
                _generation += 1
                clear_cache()
            return _map, _generation
        except (OSError, ValueError, TypeError) as error:
            raise LessonError("Lesson path mapping is unavailable.") from error


def clear_cache():
    with _cache_lock:
        _cache.clear()
        _open_pr_cache.clear()
        global _cache_epoch
        _cache_epoch += 1


_cache_epoch = 0
_open_pr_cache = {}


def invalidate_cache():
    """Best-effort invalidation after a local feedback write; other workers expire by TTL."""
    clear_cache()


def _text(args, key, maximum):
    value = args[key]
    if not isinstance(value, str) or len(value) > maximum:
        raise LessonError(f"{key} must be a string of at most {maximum} characters.")
    if any(ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF or ord(c) == 127 for c in value):
        raise LessonError(f"{key} contains unsupported characters.")
    return value.strip()


def _path(value):
    if not isinstance(value, str) or not value or len(value) > 500:
        raise LessonError("paths must contain repository-relative file paths of at most 500 characters.")
    if any(ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF or ord(c) == 127 for c in value):
        raise LessonError("paths contains unsupported characters.")
    value = value.strip()
    while value.startswith("./"):
        value = value[2:]
    if value.endswith("/"):
        value = value[:-1]
    if (not value or value.startswith("/") or "\\" in value
            or any(part in ("", ".", "..") for part in value.split("/"))):
        raise LessonError("paths must contain repository-relative file or directory paths.")
    return value


def _normalize(args):
    if not isinstance(args, dict):
        raise LessonError("arguments must be an object.")
    allowed = set(FILTERS) | {"tags_mode", "limit", "cursor", "offset"}
    if set(args) - allowed:
        raise LessonError("Unknown list_lessons argument.")
    limit = args.get("limit", DEFAULT_LIMIT)
    if type(limit) is not int or not 1 <= limit <= MAX_LIMIT:
        raise LessonError(f"limit must be an integer from 1 to {MAX_LIMIT}.")
    mode = args.get("tags_mode", "any")
    if mode not in ("any", "all") or not isinstance(mode, str):
        raise LessonError("tags_mode must be any or all.")
    query = {}

    if "pr_number" in args:
        pr = args["pr_number"]
        if type(pr) is not int or not 1 <= pr <= 2_147_483_647:
            raise LessonError("pr_number must be a positive integer.")
        query["pr_number"] = pr
    if "feedback_id" in args:
        feedback_id = args["feedback_id"]
        if type(feedback_id) is not int or not 1 <= feedback_id <= 2_147_483_647:
            raise LessonError("feedback_id must be a positive integer.")
        query["feedback_id"] = feedback_id
    if "failure_log" in args:
        failure_log = args["failure_log"]
        if not isinstance(failure_log, str):
            raise LessonError("failure_log must be a string.")
        failure_log = lesson_failure_log.truncate(failure_log)
        if failure_log.strip():
            query["failure_log"] = lesson_failure_log.parse(failure_log)
    for key, maximum in (("paths", 200), ("tags", 12)):
        if key in args:
            values = args[key]
            if not isinstance(values, list) or len(values) > maximum:
                raise LessonError(f"{key} must be a list of at most {maximum} strings.")
            cleaned = []
            for value in values:
                if key == "paths":
                    cleaned.append(_path(value))
                else:
                    if not isinstance(value, str) or len(value) > 32:
                        raise LessonError("tags must contain strings of at most 32 characters.")
                    tag = _tag(value)
                    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", tag) or len(tag) > 32:
                        raise LessonError("Each tag must use lowercase letters, numbers, - or _.")
                    cleaned.append(tag)
            if cleaned:
                query[key] = sorted(set(cleaned))
    if "preset" in args:
        if args["preset"] not in PRESETS:
            raise LessonError("preset must be one of: " + ", ".join(PRESETS) + ".")
        query["preset"] = args["preset"]
    if "scope" in args:
        if args["scope"] not in SCOPES:
            raise LessonError("scope must be one of: " + ", ".join(SCOPES) + ".")
        query["scope"] = args["scope"]
    for key, maximum in (("game", 80), ("q", 200)):
        if key in args:
            value = _text(args, key, maximum)
            if value:
                query[key] = _game(value) if key == "game" else " ".join(value.casefold().split())
    if not query:
        raise LessonError(
            "list_lessons needs at least one filter: pr_number, paths, feedback_id, failure_log, preset "
            "(new_game, ui_change, multiplayer, ci_change, perf), tags, scope, game or q."
        )
    if "tags" in query:
        query["tags_mode"] = mode

    if "cursor" in args and "offset" in args:
        raise LessonError("Pass either cursor or offset, not both.")
    fingerprint = sha256(json.dumps(query, sort_keys=True).encode()).hexdigest()[:12]
    offset = 0
    if "cursor" in args:
        cursor = args["cursor"]
        match = re.fullmatch(r"([0-9]{1,7})\.([0-9a-f]{12})", cursor) if isinstance(cursor, str) else None
        if not match or match.group(2) != fingerprint:
            raise LessonError("cursor is invalid for this query.")
        offset = int(match.group(1))
    elif "offset" in args:
        offset = args["offset"]
        if type(offset) is not int or not 0 <= offset <= 1_000_000:
            raise LessonError("offset must be an integer from 0 to 1000000.")

    return query, limit, offset, fingerprint


def _github_files(pr_number):
    """Read changed file names from the fixed upstream repository."""
    failure = "Pass paths with the changed files instead."
    token = getenv("GITHUB_TOKEN", "").strip()
    # The existing backend reads this fixed public repository without credentials.
    # Use GITHUB_TOKEN when configured, as the test-suite monitor does.
    if not REPOSITORY:
        raise LessonError("GitHub access is not configured. " + failure)
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "Game-Arena-lessons",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    url = f"https://api.github.com/repos/{REPOSITORY}/pulls/{pr_number}/files"
    files = []
    started = monotonic()
    try:
        with httpx.Client(timeout=httpx.Timeout(5.0, connect=2.0), follow_redirects=False,
                          headers=headers) as client:
            for page in range(1, GITHUB_PAGES + 1):
                if monotonic() - started > GITHUB_DEADLINE:
                    raise LessonError("Reading the pull request files timed out. " + failure)
                with client.stream("GET", url, params={"per_page": GITHUB_PAGE_SIZE, "page": page}) as response:
                    response.raise_for_status()
                    chunks = bytearray()
                    for chunk in response.iter_bytes():
                        chunks.extend(chunk)
                        if len(chunks) > GITHUB_MAX_BYTES:
                            raise ValueError("Oversize GitHub response")
                        if monotonic() - started > GITHUB_DEADLINE:
                            raise LessonError("Reading the pull request files timed out. " + failure)
                    data = json.loads(chunks)
                if not isinstance(data, list) or len(data) > GITHUB_PAGE_SIZE:
                    raise ValueError("Invalid GitHub response")
                for item in data:
                    if not isinstance(item, dict) or not isinstance(item.get("filename"), str):
                        raise ValueError("Invalid GitHub file")
                    for key in ("filename", "previous_filename"):
                        name = item.get(key)
                        if isinstance(name, str) and name:
                            files.append(name)
                if len(data) < GITHUB_PAGE_SIZE:
                    return list(dict.fromkeys(files))
        # GitHub itself returns at most 3000 files; never silently return a partial mapping.
        raise LessonError("The pull request has too many changed files. " + failure)
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError) as error:
        raise LessonError("Could not read the pull request files from GitHub. " + failure) from error


def map_paths(paths, mapping=None):
    mapping = mapping or load_map()[0]
    matched = []
    for pattern, regex, entry in mapping["paths"]:
        for path in paths:
            if regex.fullmatch(path):
                matched.append((pattern, entry))
                break
    return matched


def _specific_order(mappings):
    """Prefer specific mappings so a match reason names the most useful area."""
    def specificity(item):
        pattern, entry = item
        literal = sum(c not in "*?/" for c in pattern)
        return (0 if entry["area"] else 1, -literal, pattern)
    return sorted(mappings, key=specificity)


_PR_URL = re.compile(
    rf"https://github\.com/{re.escape(REPOSITORY or 'Jayesh-Gaming-World/Game-Arena')}/pull/([1-9][0-9]{{0,9}})(?![0-9a-zA-Z])",
    re.IGNORECASE,
)


def linked_pr(details):
    if not isinstance(details, str) or not details.strip():
        return None
    match = _PR_URL.search(details)
    number = match.group(1) if match else None
    if number is None:
        # Avoid treating a URL to another site or repository as a stored PR link.
        without_urls = re.sub(r"https?://\S+", " ", details)
        text = re.search(r"(?:\b(?:pr|pull[ -]request)\s*#?\s*|#)([1-9][0-9]{0,9})(?![0-9a-zA-Z])",
                         without_urls, re.IGNORECASE)
        if text:
            number = text.group(1)
        elif re.fullmatch(r"\s*[1-9][0-9]{0,9}\s*", without_urls):
            number = without_urls.strip()
    if number is None:
        return None
    n = int(number)
    return {"number": n, "url": f"https://github.com/{REPOSITORY}/pull/{n}"}


def _load_rows():
    """Read both tables used by list_feedback, on one connection, without writing."""
    with db.get_connection() as connection:
        meta = connection.execute("""
            SELECT
              EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
                     AND table_name='feedback' AND column_name='updated_at') AS feedback_updated,
              EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
                     AND table_name='private_feedback' AND column_name='updated_at') AS private_updated,
              (to_regclass('review_knowledge_rules') IS NOT NULL
               AND to_regclass('review_knowledge_round_hits') IS NOT NULL) AS reviews
        """).fetchone()

        def select(table, updated):
            stamp = "COALESCE(updated_at, created_at)" if updated else "created_at"
            return (f"SELECT id, message, pr_details, scope, game, reported_game, "
                    f"COALESCE(tags, '{{}}') AS tags, learning, {stamp} AS updated_at "
                    f"FROM {table} WHERE learning IS NOT NULL AND learning ~ '[^[:space:]]'")

        sql = select("private_feedback", meta["private_updated"]) + " UNION ALL " + select(
            "feedback", meta["feedback_updated"])
        rows = [dict(row) for row in connection.execute(sql).fetchall()]
        hits = {}
        if meta["reviews"]:
            hits = {
                row["fingerprint"]: row["hits"]
                for row in connection.execute("""
                    SELECT k.fingerprint, count(*) AS hits
                    FROM review_knowledge_round_hits h
                    JOIN review_knowledge_rules k ON k.id=h.rule_id
                    GROUP BY k.fingerprint
                """).fetchall()
            }
    return [row for row in rows if isinstance(row.get("learning"), str) and row["learning"].strip()], hits


def _normalized_learning(value):
    return " ".join(value.split()).casefold()


def _timestamp(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value is None:
        return datetime(1970, 1, 1, tzinfo=timezone.utc)
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _row_game(row, config):
    value = row.get("game")
    return _game(value, config) if value else None


def _scope_matches(row, scope, tags):
    if row.get("scope") == scope:
        return True
    return _tag(scope) in tags


def _derive(query, mapping):
    config = mapping["data"]
    paths = list(query.get("paths", []))
    if "pr_number" in query:
        paths.extend(_github_files(query["pr_number"]))
    derived = _specific_order(map_paths(paths, mapping))

    aliases = config["tag_aliases"]

    def variants(tag):
        return {_tag(tag), *(_tag(a) for a in aliases.get(tag, []))}

    path_rules = []
    for pattern, entry in derived:
        for area in entry["area"]:
            path_rules.append(("tag", variants(area), f"area:{area} via {pattern}" if area in AREAS
                               else f"tag:{area} via {pattern}", entry["game"]))
        for game in entry["game"]:
            path_rules.append(("game", _game(game, config), f"game:{game} via {pattern}", entry["game"]))
        for scope in entry["scope"]:
            # Broad shared scopes are inferred only for multiplayer. Single-game paths
            # match their game, and arena-shell paths match their specific area.
            if scope == "multiplayer":
                path_rules.append(("scope", scope, f"scope:{scope} via {pattern}", entry["game"]))
            elif scope in ("arena_shell",):
                path_rules.append(("tag", {scope}, f"scope:{scope} via {pattern}", entry["game"]))

    preset_rules = []
    if "preset" in query:
        name = query["preset"]
        preset = config["presets"][name]
        for tag in [*preset.get("quality", []), *preset.get("area", [])]:
            preset_rules.append(("tag", variants(tag), f"preset:{name}", []))
        for scope in preset.get("scope", []):
            preset_rules.append(("scope", scope, f"preset:{name}", []))
    return path_rules, preset_rules


def _valid_pr(number):
    return type(number) is int and 1 <= number <= 2_147_483_647


def _github_feedback_prs(report):
    """Find open pull requests not yet recorded on the feedback item."""
    if not REPOSITORY:
        return []
    token = getenv("GITHUB_TOKEN", "").strip()
    key = (REPOSITORY, bool(token))
    now = monotonic()
    with _cache_lock:
        cached = _open_pr_cache.get(key)
    if cached and cached[0] > now:
        pulls = cached[1]
    else:
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "Game-Arena-lessons",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        from app.dev_git_workflow import _parse_pull

        started = monotonic()
        pulls = []
        try:
            with httpx.Client(timeout=httpx.Timeout(3.0, connect=2.0), follow_redirects=False,
                              headers=headers) as client:
                for page in range(1, 4):
                    if monotonic() - started > GITHUB_DEADLINE:
                        break
                    url = f"https://api.github.com/repos/{REPOSITORY}/pulls"
                    with client.stream("GET", url, params={"state": "open", "per_page": 100, "page": page}) as response:
                        response.raise_for_status()
                        chunks = bytearray()
                        for chunk in response.iter_bytes():
                            chunks.extend(chunk)
                            if len(chunks) > GITHUB_MAX_BYTES or monotonic() - started > GITHUB_DEADLINE:
                                raise ValueError("GitHub response limit exceeded")
                        data = json.loads(chunks)
                    if not isinstance(data, list):
                        raise ValueError("Invalid GitHub response")
                    for raw in data:
                        pull = _parse_pull(raw)
                        if pull and pull.feedback_id:
                            pulls.append({"number": pull.number, "login": pull.login,
                                          "actor": pull.actor, "feedback_id": pull.feedback_id})
                    if len(data) < 100:
                        break
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError):
            # Lesson lookup is advisory: use the feedback metadata if GitHub is unavailable.
            pass
        with _cache_lock:
            _open_pr_cache.clear()
            _open_pr_cache[key] = (monotonic() + CACHE_TTL, pulls)
    found = [
        pull["number"] for pull in pulls
        if pull["feedback_id"] == report["id"] and _feedback_pr_owner_matches(report, pull)
    ]
    return list(dict.fromkeys(found))[:3]


def _feedback_pr_owner_matches(report, pull):
    fixer = report.get("fixer") or ""
    match = re.fullmatch(r"([a-z0-9][a-z0-9-]{0,38})\s+\(GitHub\)", fixer, re.I)
    login = pull.get("login")
    if match and (not isinstance(login, str) or login.casefold() != match.group(1).casefold()):
        return False
    actor = report.get("fixer_actor")
    if actor and pull.get("actor") and str(actor).casefold() != str(pull["actor"]).casefold():
        return False
    return True


def _load_feedback_source(feedback_id):
    """Read one feedback item, including items that do not yet have a learning."""
    with db.get_connection() as connection:
        row = connection.execute("""
            SELECT id, pr_details, scope, game, reported_game, COALESCE(tags, '{}') AS tags,
                   fixer, fixer_actor, 0 AS source_order
            FROM private_feedback WHERE id = %s
            UNION ALL
            SELECT id, pr_details, scope, game, reported_game, COALESCE(tags, '{}') AS tags,
                   fixer, fixer_actor, 1 AS source_order
            FROM feedback WHERE id = %s
            ORDER BY source_order LIMIT 1
        """, (feedback_id, feedback_id)).fetchone()
        if row is None:
            raise LessonError("Feedback item not found.")
        report = dict(row)
        prs = []
        linked = linked_pr(report.get("pr_details"))
        if linked and _valid_pr(linked["number"]):
            prs.append(linked["number"])
        tables = connection.execute("""
            SELECT to_regclass('workflow_github_cache') IS NOT NULL AS pulls,
                   to_regclass('pr_lifecycle_jobs') IS NOT NULL AS jobs
        """).fetchone()
        if not prs and tables["pulls"]:
            cached = connection.execute("SELECT pulls FROM workflow_github_cache WHERE singleton").fetchone()
            pulls = cached["pulls"] if cached else []
            if isinstance(pulls, str):
                pulls = json.loads(pulls)
            for pull in pulls or []:
                if (isinstance(pull, dict) and pull.get("feedback_id") == feedback_id
                        and pull.get("state") in ("draft", "ready") and _valid_pr(pull.get("number"))
                        and _feedback_pr_owner_matches(report, pull)):
                    prs.append(pull["number"])
        if not prs and tables["jobs"]:
            jobs = connection.execute("""
                SELECT pr_number FROM pr_lifecycle_jobs WHERE feedback_id = %s
                ORDER BY updated_at DESC, pr_number DESC LIMIT 1
            """, (feedback_id,)).fetchall()
            prs.extend(job["pr_number"] for job in jobs if _valid_pr(job["pr_number"]))
    if not prs:
        prs = _github_feedback_prs(report)
    report["prs"] = list(dict.fromkeys(prs))[:3]
    return report


_CI_SIGNALS = {
    "enforce-rules": ("lifecycle", "delivery"),
    "security": ("security-privacy",),
    "game-performance": ("perf-load", "perf-runtime"),
    "multiplayer browser": ("multiplayer", "netcode"),
    "multiplayer": ("multiplayer", "netcode"),
    "multiplayer-suites": ("multiplayer", "netcode"),
    "two-players": ("multiplayer", "netcode"),
    "multiplayer-browser.yml": ("multiplayer", "netcode"),
    "ci-admission": ("ci-queue",),
    "isolated game arena preview": ("delivery",),
    "isolated-preview.yml": ("delivery",),
}


def _tag_group(tag, config):
    tag = _tag(tag)
    result = {tag}
    for canonical, aliases in config["tag_aliases"].items():
        group = {_tag(canonical), *(_tag(a) for a in aliases)}
        if tag in group:
            result.update(group)
    return result


def _source_path_rules(paths, mapping, reason):
    rules = []
    paths = list(dict.fromkeys(paths))
    config = mapping["data"]
    first = {}
    for pattern, regex, entry in mapping["paths"]:
        for path in paths:
            if regex.fullmatch(path):
                first[pattern] = path
                break
    derived = [(pattern, entry) for pattern, _, entry in mapping["paths"] if pattern in first]
    for pattern, entry in _specific_order(derived):
        text = reason(first[pattern])
        for area in entry["area"]:
            rules.append(("tag", _tag_group(area, config), text, entry["game"]))
        for game in entry["game"]:
            rules.append(("game", _game(game, config), text, entry["game"]))
        for scope in entry["scope"]:
            if scope == "multiplayer":
                rules.append(("scope", scope, text, entry["game"]))
            elif scope == "arena_shell":
                rules.append(("tag", {scope}, text, entry["game"]))
    return rules


def _feedback_rules(report, mapping, files):
    config = mapping["data"]
    source = f"feedback_id: {report['id']}"
    if report["prs"]:
        rules = []
        for number in report["prs"]:
            rules.extend(_source_path_rules(
                files[number], mapping, lambda path, number=number: f"{source} (PR #{number}: {path})"
            ))
        return rules
    rules = []
    game = report.get("game") or report.get("reported_game")
    games = [_game(game, config)] if game else []
    for tag in report.get("tags") or []:
        if isinstance(tag, str) and tag.strip():
            normalized = _tag(tag)
            # Severity and provenance apply across unrelated areas.
            if normalized in ("blocker", "nit", "from-review"):
                continue
            rules.append(("tag", _tag_group(normalized, config), f"{source} (tag:{normalized})", games))
    if games:
        rules.append(("game", games[0], f"{source} (game:{games[0]})", []))
    scope = report.get("scope")
    if scope in SCOPES:
        rules.append(("feedback_scope", scope, f"{source} (scope:{scope})", games))
    return rules


def _failure_matcher(parsed, mapping):
    config = mapping["data"]
    path_rules = _source_path_rules(parsed["paths"], mapping, lambda path: f"failure_log: {path}")
    games = sorted({
        _game(game, config)
        for _, entry in map_paths(parsed["paths"], mapping)
        for game in entry["game"]
    })

    def compatible(row, game):
        return not (games and game and game not in games and row.get("scope") != "all_games")

    def match(row, tags, game):
        learning = row["learning"]
        folded = learning.casefold()
        learning_words = {lesson_failure_log.word_key(w) for w in lesson_failure_log.words(learning)}

        if compatible(row, game):
            for path in parsed["paths"]:
                if path.casefold() in folded:
                    return f"failure_log: {path}"
        for rule in path_rules:
            if _matches(rule, row, tags, game, config):
                return rule[2]
        if not compatible(row, game):
            return None

        keyword_hits = [
            keyword for keyword in parsed["keywords"]
            if lesson_failure_log.keyword_matches(keyword, learning_words, folded)
        ]
        if keyword_hits:
            return "failure_log: error keyword " + ", ".join(keyword_hits[:3])

        for kind, label in (("jobs", "job"), ("workflows", "workflow")):
            for name in parsed[kind]:
                normalized = name.casefold()
                reason = f"failure_log: {label} {name}"
                signals = _CI_SIGNALS.get(normalized, ())
                if any(tags & _tag_group(signal, config) for signal in signals):
                    return reason
                if normalized in folded:
                    return reason
                # Lobby startup is the umbrella workflow for nearly every CI run.
                if normalized in ("lobby startup", "lobby-smoke.yml"):
                    continue
                generic = {"game", "arena", "start", "startup", "run", "job", "jobs", "check",
                           "checks", "test", "tests", "workflow", "workflows", "yml", "yaml",
                           "suite", "suites", "build", "failed", "failure"}
                for word in lesson_failure_log.words(name):
                    if word not in generic and lesson_failure_log.keyword_matches(
                            word, learning_words, folded):
                        return reason

        for keyword in parsed["file_keywords"]:
            if lesson_failure_log.keyword_matches(keyword, learning_words, folded):
                return f"failure_log: error keyword {keyword}"
        return None

    return match


def _matches(rule, row, tags, game, config):
    kind, value, _, mapped_games = rule
    # A lesson dedicated to another game does not apply to this game's files.
    if mapped_games and game and game not in {_game(g, config) for g in mapped_games}:
        if row.get("scope") != "all_games":
            return False
    if kind == "tag":
        return bool(tags & value)
    if kind == "scope":
        return _scope_matches(row, value, tags)
    if kind == "feedback_scope":
        return row.get("scope") == value
    if kind == "game":
        raw = {value, *config["game_aliases"].get(value, [])}
        if game == value:
            return True
        return bool(tags & {_tag(v) for v in raw})
    return False


def _rank(query, mapping):
    config = mapping["data"]
    path_mode = "paths" in query or "pr_number" in query
    existing_automatic = path_mode or "preset" in query
    automatic = existing_automatic or "feedback_id" in query or "failure_log" in query
    path_rules, preset_rules = _derive(query, mapping) if existing_automatic else ([], [])
    rows, hits = _load_rows()

    segments = []
    counts = Counter()
    for row in rows:
        parts = list(dict.fromkeys(
            _normalized_learning(part) for part in row["learning"].split(" | ") if part.strip()
        ))
        segments.append(parts)
        counts.update(parts)

    feedback = None
    feedback_rules = []
    if "feedback_id" in query:
        report = _load_feedback_source(query["feedback_id"])
        feedback = report
        files = {}
        for number in report["prs"]:
            files[number] = _github_files(number)
        feedback_rules = _feedback_rules(report, mapping, files)
    failure_match = _failure_matcher(query["failure_log"], mapping) if "failure_log" in query else None

    wanted_tags = query.get("tags", [])
    wanted_game = _game(query["game"], config) if "game" in query else None
    ranked = []
    for row, parts in zip(rows, segments):
        tags = {_tag(t) for t in (row.get("tags") or []) if isinstance(t, str)}
        game = _row_game(row, config)
        reasons = []

        tag_hits = []
        for t in wanted_tags:
            group = _tag_group(t, config)
            if tags & group or any(_tag(stored) in group for stored in (row.get("tags") or []) if isinstance(stored, str)):
                tag_hits.append(t)
        # Manual tag filters include legacy aliases, e.g. performance for perf-runtime.
        if wanted_tags:
            if query["tags_mode"] == "all":
                if len(tag_hits) != len(wanted_tags):
                    continue
            elif not tag_hits:
                continue
        if "scope" in query:
            if row.get("scope") != query["scope"]:
                continue
        if wanted_game:
            reported = _game(row["reported_game"], config) if row.get("reported_game") else None
            effective = game or reported
            aliases = {wanted_game, *config["game_aliases"].get(wanted_game, [])}
            if (effective != wanted_game and row.get("scope") != "all_games"
                    and not (tags & {_tag(a) for a in aliases} and not effective)):
                # Tags identifying a game also count when the lesson has no structured game.
                # Shared all_games lessons stay included when a game filter is set.
                continue
        if "q" in query:
            needle = query["q"]
            # Feedback has no separate title; its message is the report text.
            learning = " ".join(row["learning"].casefold().split())
            message = " ".join((row.get("message") or "").casefold().split())
            if needle not in learning and needle not in message:
                continue

        if automatic:
            if failure_match:
                reason = failure_match(row, tags, game)
                if reason:
                    reasons.append(reason)
            if not reasons and feedback:
                for rule in feedback_rules:
                    if _matches(rule, row, tags, game, config):
                        reasons.append(rule[2])
                        break
                if not reasons and feedback["prs"] and row.get("scope") == "all_games":
                    reasons.append(f"feedback_id: {feedback['id']} (PR #{feedback['prs'][0]}, all_games)")
            if not reasons:
                for rule in path_rules:
                    if _matches(rule, row, tags, game, config):
                        reasons.append(rule[2])
                        break
            if not reasons:
                for rule in preset_rules:
                    if _matches(rule, row, tags, game, config):
                        reasons.append(rule[2])
                        break
            if not reasons and path_mode and row.get("scope") == "all_games":
                reasons.append("all_games")
            if not reasons:
                continue
        else:
            if tag_hits:
                reasons.append(f"tag:{tag_hits[0]}")
            elif "scope" in query:
                reasons.append("all_games" if query["scope"] == "all_games" else f"scope:{query['scope']}")
            elif wanted_game:
                reasons.append(f"game:{wanted_game}")
            elif "q" in query:
                reasons.append("q")

        repeats = 0
        for part in parts:
            fingerprint = sha256(part.encode()).hexdigest()
            repeats += int(hits.get(fingerprint, 0)) + max(0, counts[part] - 1)
        updated = _timestamp(row.get("updated_at"))
        lesson = {
            "feedback_id": row["id"],
            "learning": row["learning"],
            "tags": list(row.get("tags") or []),
            "scope": row.get("scope"),
            "game": row.get("game"),
            "pr": linked_pr(row.get("pr_details")),
            "updated_at": updated.strftime("%Y-%m-%d %H:%M:%S"),
            "matched": reasons[0][:180],
        }
        blocker = "blocker" in tags
        reason = reasons[0] if reasons else ""
        if reason == "all_games" or reason.endswith(", all_games") or reason.endswith(" all_games"):
            relevance = 0
        elif " via " in reason:
            relevance = 2
        else:
            relevance = 1
        ranked.append(((relevance, blocker, repeats, updated, row["id"]), lesson))
    ranked.sort(key=lambda item: item[0], reverse=True)
    return [lesson for _, lesson in ranked]


def list_lessons(args, identity=None):
    query, limit, offset, fingerprint = _normalize(args)
    mapping, generation = load_map()
    config = mapping["data"]
    if "game" in query:
        query = {**query, "game": _game(query["game"], config)}

    # All approved Feedback MCP readers share list_feedback's visibility. Partition by
    # caller as well so cached private lessons are never shared between accounts.
    caller = None if identity is None else [str(identity.login).lower(), str(identity.user_id)]
    token_present = bool(getenv("GITHUB_TOKEN", "").strip())
    key = json.dumps({
        "query": query,
        "caller": caller,
        "map": generation,
        "database": sha256(db.database_url().encode()).hexdigest(),
        "github_token": token_present if ("pr_number" in query or "feedback_id" in query) else None,
    }, sort_keys=True)

    now = monotonic()
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None and cached[0] > now:
            _cache.move_to_end(key)
            lessons = cached[1]
            hit = True
        else:
            if cached is not None:
                del _cache[key]
            hit = False
        epoch = _cache_epoch
    if not hit:
        lessons = _rank(query, mapping)
        with _cache_lock:
            if epoch == _cache_epoch:
                for old_key in [k for k, (expires, _) in _cache.items() if expires <= monotonic()]:
                    del _cache[old_key]
                _cache[key] = (monotonic() + CACHE_TTL, lessons)
                _cache.move_to_end(key)
                while len(_cache) > CACHE_MAX:
                    _cache.popitem(last=False)

    page = deepcopy(lessons[offset:offset + limit])
    following = offset + len(page)
    return {
        "lessons": page,
        "total": len(lessons),
        "next_cursor": f"{following}.{fingerprint}" if following < len(lessons) else None,
    }


INPUT_PROPERTIES = {
    "pr_number": {"type": "integer", "minimum": 1, "maximum": 2_147_483_647,
                  "description": "Pull request whose changed files determine the lessons."},
    "paths": {"type": "array", "maxItems": 200, "items": {"type": "string", "maxLength": 500},
              "description": "Repository-relative changed file paths."},
    "feedback_id": {"type": "integer", "minimum": 1, "maximum": 2_147_483_647,
                    "description": "Feedback item. Uses its linked pull request's changed files, "
                                   "or its scope, game and tags when it has no pull request."},
    "failure_log": {"type": "string",
                    "description": "Pasted CI failure log. Only the first 20 KiB (UTF-8) are used. "
                                   "Matches failing files, workflows, jobs and error keywords."},
    "preset": {"type": "string", "enum": list(PRESETS)},
    "tags": {"type": "array", "maxItems": 12, "items": {"type": "string", "maxLength": 32}},
    "tags_mode": {"type": "string", "enum": ["any", "all"], "default": "any",
                  "description": "Match any requested tag or all requested tags."},
    "scope": {"type": "string", "enum": list(SCOPES)},
    "game": {"type": "string", "maxLength": 80, "description": "Game slug, e.g. fast_hoops."},
    "q": {"type": "string", "maxLength": 200,
          "description": "Case-insensitive text in the lesson or the original report message."},
    "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": DEFAULT_LIMIT},
    "cursor": {"type": "string", "maxLength": 32, "description": "next_cursor from the previous page."},
    "offset": {"type": "integer", "minimum": 0, "maximum": 1000000},
}
