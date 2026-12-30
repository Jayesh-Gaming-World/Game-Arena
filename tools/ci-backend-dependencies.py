"""Static, recursive backend import and HTTP route index for the CI selector.

No app modules are imported or executed. Any parse error fails closed to full CI
in the caller. Explicit registration boundaries main.py and db.py are handled
by the JS planner, not by hiding imports here.
"""
from __future__ import annotations

import ast
import io
import json
import tokenize
from pathlib import Path
import sys


def module_name(path: Path, root: Path) -> str:
    parts = list(path.relative_to(root).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def conftest_code(source: str, tree: ast.Module) -> str:
    """Return shared fixture code without comments or docstrings.

    Prose in a global fixture file must not make every backend test depend on
    an unrelated module. Actual imports and executable text remain indexed.
    """
    doc_lines: set[int] = set()
    lines = source.splitlines(keepends=True)
    owners = (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
    for node in ast.walk(tree):
        if isinstance(node, owners) and node.body:
            first = node.body[0]
            if (
                isinstance(first, ast.Expr)
                and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)
            ):
                # Only remove docstrings occupying their own complete lines.
                start, end = first.lineno - 1, (first.end_lineno or first.lineno) - 1
                before = lines[start].encode("utf-8")[: first.col_offset].decode("utf-8")
                after = lines[end].encode("utf-8")[first.end_col_offset or 0 :].decode("utf-8")
                if not before.strip() and not after.strip():
                    doc_lines.update(range(start + 1, end + 2))

    result = []
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type == tokenize.COMMENT:
            continue
        if token.start[0] in doc_lines:
            continue
        result.append(token.string)
        if token.type in (tokenize.STRING, tokenize.NAME, tokenize.NUMBER):
            result.append(" ")
    return "".join(result)


def build_index(root: Path) -> dict:
    app_root = root / "backend"
    paths = sorted((app_root / "app").rglob("*.py"))
    test_paths = sorted((app_root / "tests").rglob("*.py"))
    if not paths or not test_paths:
        raise ValueError("missing app or test source inventory")
    modules: dict[str, Path] = {module_name(path, app_root): path for path in paths}
    if len(modules) != len(paths):
        raise ValueError("ambiguous Python module inventory")
    all_modules = {**modules, **{module_name(path, app_root): path for path in test_paths}}
    if len(all_modules) != len(paths) + len(test_paths):
        raise ValueError("ambiguous Python test module inventory")
    prefixes = {".".join(name.split(".")[:i]) for name in all_modules for i in range(1, len(name.split(".")))}

    def describe(path: Path, name: str) -> dict:
        rel = path.relative_to(root).as_posix()
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=rel)
        imports: set[str] = set()
        unresolved = False
        routes: set[str] = set()
        router_prefixes: dict[str, str | None] = {}
        constants = {
            node.targets[0].id: node.value.value
            for node in tree.body
            if isinstance(node, ast.Assign) and len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        }

        def string(node: ast.AST | None) -> str | None:
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                return node.value
            if isinstance(node, ast.Name):
                return constants.get(node.id)
            return None

        def add_import(name: str) -> None:
            nonlocal unresolved
            if name in all_modules:
                imports.add(name)
            elif name.startswith(("app.", "tests.")) and name not in prefixes:
                unresolved = True
            parts = name.split(".")
            for i in range(1, len(parts)):
                parent = ".".join(parts[:i])
                if parent in all_modules:
                    imports.add(parent)

        # Resolve relative imports using the real package, not only the leaf name.
        package = name if path.name == "__init__.py" else name.rpartition(".")[0]
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    add_import(alias.name)
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level:
                    parts = package.split(".") if package else []
                    if node.level > len(parts):
                        unresolved = True
                        continue
                    base = ".".join(parts[:len(parts) - node.level + 1] + ([base] if base else []))
                if base:
                    add_import(base)
                if base in all_modules or base in prefixes:
                    for alias in node.names:
                        candidate = base + "." + alias.name
                        if candidate in all_modules:
                            add_import(candidate)
                        elif alias.name == "*" and base.startswith(("app", "tests")):
                            unresolved = True
            # Unresolved dynamic imports and dynamically composed routes must not
            # produce an incomplete pick. Mark the owner, not unrelated modules.
            if isinstance(node, ast.Call):
                fn = node.func
                if isinstance(fn, ast.Attribute) and fn.attr == "include_router":
                    prefix = next((kw.value for kw in node.keywords if kw.arg == "prefix"), None)
                    if prefix is not None and string(prefix) != "":
                        unresolved = True
                if isinstance(fn, ast.Attribute) and fn.attr in {"add_api_route", "add_route", "add_api_websocket_route"}:
                    # Programmatic route registration is not represented by
                    # decorators below. Until indexed, run the full gate.
                    unresolved = True
                if (isinstance(fn, ast.Name) and fn.id in {"__import__", "import_module"}) or (
                    isinstance(fn, ast.Attribute) and fn.attr in {"import_module", "__import__"}
                ):
                    imported = string(node.args[0]) if node.args else None
                    if imported is None or imported.startswith("."):
                        unresolved = True
                    else:
                        add_import(imported)
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                fn = node.value.func
                if (isinstance(fn, ast.Name) and fn.id == "APIRouter") or (
                    isinstance(fn, ast.Attribute) and fn.attr == "APIRouter"
                ):
                    prefix = next((kw.value for kw in node.value.keywords if kw.arg == "prefix"), None)
                    for target in node.targets:
                        if isinstance(target, ast.Name):
                            router_prefixes[target.id] = string(prefix) if prefix else ""

        verbs = {"get", "post", "put", "delete", "patch", "head", "options", "websocket", "api_route"}
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for decorator in node.decorator_list:
                if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
                    continue
                attr = decorator.func
                if attr.attr not in verbs or not isinstance(attr.value, ast.Name):
                    continue
                router = attr.value.id
                if router not in router_prefixes and router != "app":
                    continue
                route = string(decorator.args[0]) if decorator.args else None
                prefix = router_prefixes.get(router, "")
                if route is None or prefix is None:
                    unresolved = True
                    continue
                # Parameterized routes retain their literal prefix; tests may
                # use f-strings/format() with any parameter value.
                actual = (prefix + route).split("{", 1)[0].rstrip("/")
                if actual:
                    routes.add(actual)
                else:
                    unresolved = True
        imports.discard(name)
        result = {"path": rel, "imports": sorted(imports), "routes": sorted(routes), "unresolved": unresolved}
        if path.name == "conftest.py" and rel.startswith("backend/tests/"):
            result["fixture_code"] = conftest_code(source, tree)
        return result

    return {name: describe(path, name) for name, path in sorted(all_modules.items())}


if __name__ == "__main__":
    print(json.dumps(build_index(Path(sys.argv[1]).resolve()), sort_keys=True))
