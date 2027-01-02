#!/usr/bin/env python3
"""Plan up to three exhaustive pytest file shards; combine their exact-run reports."""
import argparse
import json
import math
from pathlib import Path
import re
import xml.etree.ElementTree as ET

MAX_SHARDS = 3
ROOT = Path(__file__).resolve().parents[1]
TEST_PATH = re.compile(r"backend/(?:[A-Za-z0-9_-]+/)*(?:test_[A-Za-z0-9_-]+|[A-Za-z0-9_-]+_test)\.py\Z")
CACHE_TESTS = ("backend/tests/test_cache_headers.py", "backend/tests/test_static_assets.py")


def inventory(root):
    # Default pytest collection from backend/ finds test_*.py and *_test.py.
    # Invalid filenames fail closed: do not silently omit a collectible module.
    found = []
    for path in (root / "backend").rglob("*.py"):
        rel = path.relative_to(root)
        if any(part.startswith(".") or part == "__pycache__" for part in rel.parts):
            continue
        if path.name.startswith("test_") or path.name.endswith("_test.py"):
            name = rel.as_posix()
            if not TEST_PATH.fullmatch(name) or not path.is_file() or path.is_symlink():
                raise ValueError(f"Unexpected pytest test path: {name}")
            found.append(name)
    if not found:
        raise ValueError("No backend tests discovered")
    return sorted(found)


def plan(root, scope, web, weights):
    all_files = inventory(root)
    known = set(all_files)
    requested = scope.split()
    # A scoping error must widen, never narrow, the selected test set.
    selected = set(all_files) if scope == "all" or any(p not in known for p in requested) else set(requested)
    if web:
        if not set(CACHE_TESTS) <= known:
            raise ValueError("Required web-cache tests missing")
        selected.update(CACHE_TESTS)
    estimates = {}
    for path in selected:
        weight = weights.get(path)
        if not isinstance(weight, (int, float)) or not math.isfinite(weight) or weight <= 0:
            # New files get a conservative per-test estimate (at least one).
            weight = max(1, len(re.findall(r"^\s*(?:async\s+)?def\s+test_", (root / path).read_text(encoding="utf-8"), re.M)))
        estimates[path] = weight
    shards = [[] for _ in range(MAX_SHARDS)]
    totals = [0.0] * MAX_SHARDS
    for path in sorted(selected, key=lambda p: (-estimates[p], p)):
        index = min(range(MAX_SHARDS), key=lambda i: (totals[i], i))
        shards[index].append(path)
        totals[index] += estimates[path]
    result = [{"shard": i + 1, "paths": " ".join(sorted(paths))} for i, paths in enumerate(shards) if paths]
    actual = [p for item in result for p in item["paths"].split()]
    if len(actual) != len(set(actual)) or set(actual) != selected:
        raise ValueError("Shard partition is not exhaustive and disjoint")
    return {"include": result}, totals


def combine(matrix, report_dir, output, prefix=""):
    expected = matrix["include"]
    if not expected or len(expected) > MAX_SHARDS:
        raise ValueError("Invalid expected shard count")
    root = ET.Element("testsuites")
    seen = set()
    for item in expected:
        shard = item["shard"]
        if type(shard) is not int or not 1 <= shard <= len(expected) or shard in seen:
            raise ValueError("Invalid or duplicate shard")
        seen.add(shard)
        report = report_dir / f"{prefix}shard-{shard}" / "backend-results.xml"
        parsed = ET.parse(report).getroot()
        if parsed.tag == "testsuite":
            suites = [parsed]
        elif parsed.tag == "testsuites":
            suites = list(parsed)
        else:
            raise ValueError("Expected pytest JUnit XML")
        if not suites or any(s.tag != "testsuite" for s in suites) or not any(s.find("testcase") is not None for s in suites):
            raise ValueError(f"No pytest results for shard {shard}")
        root.extend(suites)
    if {p.parent.name for p in report_dir.glob("*/backend-results.xml")} != {f"{prefix}shard-{i}" for i in seen}:
        raise ValueError("Unexpected shard reports")
    ET.ElementTree(root).write(output, encoding="utf-8", xml_declaration=True)


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    p.add_argument("scope_file", type=Path)
    c = sub.add_parser("combine")
    c.add_argument("matrix")
    c.add_argument("reports", type=Path)
    c.add_argument("output", type=Path)
    c.add_argument("--prefix", default="")
    args = parser.parse_args()
    if args.command == "plan":
        outputs = dict(line.split("=", 1) for line in args.scope_file.read_text().splitlines() if "=" in line)
        scope = outputs.get("backend", "all")
        web = outputs.get("web", "true") != "false"
        weights = json.loads((ROOT / "tools/ci-security-timing-weights.json").read_text())["seconds"]
        matrix, totals = plan(ROOT, scope, web, weights)
        with args.scope_file.open("a") as f:
            f.write(f"backend_matrix={json.dumps(matrix, separators=(',', ':'))}\n")
            f.write(f"backend_required={str(bool(matrix['include'])).lower()}\n")
        print("Estimated shard testcase seconds:", ", ".join(f"{v:.1f}" for v in totals))
    else:
        combine(json.loads(args.matrix), args.reports, args.output, args.prefix)


if __name__ == "__main__":
    main()
