"""Extract bounded, non-stored signals from a pasted CI failure log."""
from collections import Counter
import re

MAX_BYTES = 20 * 1024

_ANSI = re.compile(r"(?:\x1b|\^\[)\[[0-?]*[ -/]*[@-~]")
_TIME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s*")
_FILE = re.compile(
    r"(?<![A-Za-z0-9_./@-])"
    r"((?:/|\./)?[A-Za-z0-9_.@-]+(?:/[A-Za-z0-9_.@-]+)*"
    r"\.(?:py|mjs|cjs|js|jsx|ts|tsx|json|ya?ml|md|sh|css|html))"
    r"(?![A-Za-z0-9_-])"
)
_FAILURE = re.compile(
    r"\b(?:fail(?:ed|s|ure|ures|ing)?|errors?|exceptions?|\w*(?:Error|Exception)|"
    r"assert(?:ion)?|traceback|timed?\s*out|timeout|mismatch|unexpected|expected|"
    r"actual|missing|stale|overflow|cannot|unable|fatal|critical|panic|not ok|"
    r"exceeded|denied|refused|invalid|E\s{2,})\b|[✖✘✗❌×]",
    re.IGNORECASE,
)
_PASS = re.compile(r"^\s*(?:✔|✓|√|ok\s+\d+\b|#\s*Subtest:|PASSED\b)|\bPASSED\b")
_ROOTS = ("backend", "tools", "client", "docs", ".github")
_LABEL = re.compile(
    r"^\s*(?:[-*]\s*)?(?:failed\s+|failing\s+)?"
    r"(workflow(?:[_ ]name)?|job(?:[_ ]name)?|check(?:[_ ]name)?|GITHUB_WORKFLOW|GITHUB_JOB)"
    r"\s*[:=]\s*[\"']?(.+?)[\"']?\s*$",
    re.IGNORECASE,
)
_JSON_LABEL = re.compile(
    r"[\"](workflow|workflowName|workflow_name|job|jobName|job_name|check)[\"]\s*:\s*[\"]([^\"]{1,100})[\"]",
    re.IGNORECASE,
)
_WORKFLOWS = ("Lobby startup", "Multiplayer browser", "Isolated Game Arena preview")
_JOBS = (
    "enforce-rules", "security", "game-performance", "watchdog", "ci-admission",
    "lobby", "multiplayer", "two-players", "multiplayer-suites", "multiplayer-build",
)
_STOP = set("""
a about above after again all also am an and any are as at be because been before being below
between both but by can could did do does doing down during each else end etc every few for from
had has have having he her here hers him his how i if in into is it its itself just let like may
me might more most my no nor not now of off on once only or other our out over own per same she
should so some such than that the their them then there these they this those through to too
under until up us very was we were what when where wherewhich which while who why will with
would you your yours
fail fails failed failure failures failing error errors exception exceptions traceback assert
assertion assertions asserttrue assertequal test tests testing tested pytest node pass passed
passing ok true false none null undefined result results run running ran step steps line lines
file files code exit exited return returned process command completed complete job jobs workflow
workflows check checks ci github action actions com www http https org
actual expected unexpectedly unexpected received difference diff details detail message messages
info warning location duration type codefailure start started startedat ended
most recent call last self class def import exports export async await function const let var
main mm ms sec secs second seconds timestamp utc z
one two three first second new old use used using get set show see
backend client tools src app mjs cjs js jsx ts tsx py json yml yaml md
home runner work workspace repo repository site packages usr local lib python python3
summary item items value values data key keys index
rule why always never must need needs ensure keep make
lobby_startup
""".split())

# Synonyms connect common CI wording with the wording used in lessons.
_SYNONYMS = {
    "timeout": {"timeout", "timed"},
    "timed": {"timeout", "timed"},
    "overflow": {"overflow", "clipping", "clipped"},
    "regenerate": {"regenerate", "regenerated", "regeneration"},
    "regenerated": {"regenerate", "regenerated"},
    "stale": {"stale", "outdated"},
    "outdated": {"stale", "outdated"},
    "disconnect": {"disconnect", "reconnect"},
    "reconnect": {"reconnect", "disconnect"},
}


def truncate(value):
    """Return at most MAX_BYTES of UTF-8 text without splitting a character."""
    prefix = value[:MAX_BYTES + 1]
    encoded = prefix.encode("utf-8", errors="replace")
    if len(encoded) > MAX_BYTES:
        return encoded[:MAX_BYTES].decode("utf-8", errors="ignore")
    return encoded.decode("utf-8")


def word_key(word):
    word = word.casefold()
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return word


def words(text):
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    return [w.casefold() for w in re.findall(r"[A-Za-z][A-Za-z0-9]*", text) if len(w) >= 3]


def keyword_matches(keyword, learning_words, learning_text):
    candidates = {keyword, *_SYNONYMS.get(keyword, ())}
    return any(word_key(candidate) in learning_words for candidate in candidates)


def _repo_path(raw):
    path = raw
    while path.startswith("./"):
        path = path[2:]
    parts = path.split("/")
    lowered = [p.lower() for p in parts]
    if any(p in ("node_modules", "site-packages", "dist-packages", ".venv") for p in lowered):
        return None
    if "game-arena" in lowered:
        # GitHub runner paths repeat the repository name: /home/runner/work/Game-Arena/Game-Arena/...
        index = max(i for i, p in enumerate(lowered[:-1]) if p == "game-arena") if len(parts) > 1 else -1
        if index >= 0:
            rest = parts[index + 1:]
            if rest and rest[0].lower() == "blob" and len(rest) > 2:
                rest = rest[2:]
            if rest:
                parts = rest
            path = "/".join(parts)
    if path.startswith("/"):
        for i, part in enumerate(parts):
            if part in _ROOTS:
                parts = parts[i:]
                path = "/".join(parts)
                break
        else:
            if path.startswith(("/usr/", "/lib/", "/opt/", "/tmp/")):
                return None
            path = parts[-1]
    if path.startswith("tests/"):
        path = "backend/" + path
    elif path.startswith("app/") and path.endswith(".py"):
        path = "backend/" + path
    if (not path or len(path) > 300
            or any(p in ("", ".", "..") for p in path.split("/"))):
        return None
    return path


def _clean_name(value):
    value = " ".join(value.strip().strip("\"'`,;").split())
    if not value or len(value) > 100:
        value = value[:100]
    return "".join(c for c in value if ord(c) >= 32 and ord(c) != 127)


def parse(value):
    text = truncate(value)
    text = _ANSI.sub("", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(c if c in "\n\t" or (ord(c) >= 32 and ord(c) != 127) else " " for c in text)

    workflows, jobs = [], []
    paths, strong_paths = [], []
    lines = []

    def add(target, item):
        if item and item not in target:
            target.append(item)

    def label(kind, name):
        name = _clean_name(name)
        if not name:
            return
        if kind.lower().endswith("workflow") or "workflow" in kind.lower():
            add(workflows, name)
        else:
            add(jobs, name)

    for raw in text.split("\n"):
        line = raw
        # gh run view --log / --log-failed: <job> TAB <step> TAB <timestamp> TAB? <message>
        columns = line.split("\t", 2)
        if len(columns) == 3 and _TIME.match(columns[2]):
            label("job", columns[0])
            line = columns[2]
        line = _TIME.sub("", line).strip()
        if not line:
            continue
        match = _LABEL.match(line)
        if match:
            label(match.group(1), match.group(2))
        for match in _JSON_LABEL.finditer(line):
            label(match.group(1), match.group(2))

        passed = bool(_PASS.search(line))
        if passed or "DeprecationWarning:" in line:
            continue
        failed = bool(_FAILURE.search(line))
        if line.startswith("E ") or line.startswith(">"):
            failed = True

        if failed:
            for name in _WORKFLOWS:
                if re.search(r"(?<![\w-])" + re.escape(name) + r"(?![\w-])", line, re.I):
                    add(workflows, name)
            for name in _JOBS:
                if re.search(r"(?<![\w./-])" + re.escape(name) + r"(?![\w./-])", line, re.I):
                    # Single common words need an explicit log context.
                    if "-" not in name and not re.search(
                            rf"(?:\b{name}\b\s*(?:\([^)]*\))?\s+(?:failed|failure)|"
                            rf"(?:failed|failure|job|check)\s*[:/ -]*\s*\b{name}\b)", line, re.I):
                        continue
                    add(jobs, name)

        found = []
        for match in _FILE.finditer(line):
            before = line[max(0, match.start() - 200):match.start()]
            # Ignore files on unrelated external URLs.
            url = re.search(r"https?://\S*$", before)
            if url:
                full = url.group(0) + match.group(1)
                if "github.com/jayesh-gaming-world/game-arena/" not in full.lower():
                    continue
            path = _repo_path(match.group(1))
            if not path:
                continue
            if path.startswith(".github/workflows/"):
                add(workflows, path.rsplit("/", 1)[-1])
            found.append(path)
            add(paths, path)
        if failed or line.startswith(("test at", "location:", "File ", ">")):
            for path in found:
                add(strong_paths, path)
        lines.append((line, failed))

    # pytest groups failures under a section header; traceback lines carry the source paths.
    selected = strong_paths if strong_paths else paths
    # Include traceback locations even if the traceback itself has no explicit failure word.
    if strong_paths:
        for line, _ in lines:
            if re.search(r"(?:\.py:\d+|\.mjs:\d+)", line):
                for match in _FILE.finditer(line):
                    path = _repo_path(match.group(1))
                    if path and path in paths:
                        selected = list(selected)
                        add(selected, path)
        selected = list(dict.fromkeys(selected))

    weights = Counter()
    order = {}

    def count(content, weight):
        cleaned = _FILE.sub(" ", content)
        cleaned = re.sub(r"\b[0-9a-f]{12,}\b", " ", cleaned, flags=re.I)
        for word in words(cleaned):
            if word in _STOP or any(c.isdigit() for c in word):
                continue
            key = word_key(word)
            weights[key] += weight
            order.setdefault(key, (len(order), word))

    relevant = False
    context = 0
    for line, failed in lines:
        if failed:
            relevant = True
            context = 3
            count(line, 2)
        elif context:
            context -= 1
            # Node and TAP failures put diagnostic fields after the failed test.
            if not re.match(r"(?:duration_ms|stack|type|code|operator|failureType)\s*:", line):
                count(line, 1)
    if not relevant:
        for line, _ in lines:
            if not _LABEL.match(line):
                count(line, 1)

    ranked = sorted(weights, key=lambda k: (-weights[k], order[k][0]))
    keywords = [order[k][1] for k in ranked[:24]]
    # File-name terms connect a failing test to lessons even when the error is only an assertion.
    file_words = []
    for path in selected[:30]:
        for word in words(path.rsplit("/", 1)[-1].rsplit(".", 1)[0]):
            if word not in _STOP and not any(c.isdigit() for c in word):
                if word_key(word) not in {word_key(k) for k in [*keywords, *file_words]}:
                    file_words.append(word)

    return {
        "paths": list(selected[:30]),
        "workflows": workflows[:8],
        "jobs": jobs[:12],
        "keywords": keywords,
        "file_keywords": file_words[:12],
    }
