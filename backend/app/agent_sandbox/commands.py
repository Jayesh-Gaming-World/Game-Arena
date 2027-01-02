"""Read-only commands over the workspace's visible source manifest."""
from contextlib import ExitStack
import os
import re
import shlex
import stat

from fastapi import HTTPException

COMMANDS = ("pwd", "ls", "cat", "head", "wc", "grep")
_MAX_BYTES = 256_000
_USAGE = "Use pwd, ls [dir], cat file, head [-n 1..100] file, wc -l file or grep [-n] literal file."


def _parse(command):
    from app.gateway_workspace import _safe_path, require

    require(isinstance(command, str) and 0 < len(command) <= 1024
            and re.fullmatch(r"""[a-zA-Z0-9_./ '"@+=,-]+""", command), _USAGE)
    try:
        words = shlex.split(command)
    except ValueError:
        raise HTTPException(403, _USAGE) from None
    require(words and words[0] in COMMANDS, _USAGE)
    op, *args = words
    if op == "pwd":
        require(not args, _USAGE)
        return op, "", []
    if op == "ls" and args in ([], ["."]):
        return op, "", []
    require(args, _USAGE)
    path = args.pop()
    if op == "ls":
        path = path.removesuffix("/")
    _safe_path(path)
    if op == "wc":
        require(args == ["-l"], _USAGE)
    elif op == "head" and args:
        require(len(args) == 2 and args[0] == "-n" and re.fullmatch(r"[1-9][0-9]?|100", args[1]), _USAGE)
    elif op == "grep":
        require(len(args) in (1, 2) and args[:-1] in ([], ["-n"])
                and 0 < len(args[-1]) <= 256 and not args[-1].startswith("-"), _USAGE)
    else:
        require(not args, _USAGE)
    return op, path, args


def _read(root, path):
    """Pin directories during open in case a source is swapped after enumeration."""
    from app.gateway_workspace import require

    require(os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW") and hasattr(os, "O_DIRECTORY"))
    flags = os.O_RDONLY | os.O_NOFOLLOW
    with ExitStack() as stack:
        *parents, name = path.split("/")
        directory = None
        for component in (root, *parents):
            directory = os.open(component, flags | os.O_DIRECTORY, dir_fd=directory)
            stack.callback(os.close, directory)
        fd = os.open(name, flags | os.O_NONBLOCK, dir_fd=directory)
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= _MAX_BYTES)
        with os.fdopen(fd, "rb", closefd=False) as stream:
            data = stream.read(_MAX_BYTES + 1)
    require(len(data) <= _MAX_BYTES)
    text = data.decode("utf-8")
    require(not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]", text))
    return text


async def inspect_workspace(workspace, command) -> str:
    from app.gateway_workspace import LIMIT, require

    op, path, args = _parse(command)
    if op == "pwd":
        return "/workspace"
    try:
        if op == "ls":
            prefix = path + "/" if path else ""
            entries = set()
            async for name, _ in workspace._sources():
                if name.startswith(prefix):
                    entry, slash, _ = name[len(prefix):].partition("/")
                    entries.add(entry + slash)
            require(entries or not path)
            return "\n".join(sorted(entries))[:LIMIT]
        async for name, _ in workspace._sources():
            if name == path:
                text = _read(workspace.root, path)
                break
        else:
            raise HTTPException(403, "Source unavailable.")
    except (OSError, UnicodeError, NotImplementedError):
        raise HTTPException(403, "Source unavailable.") from None

    if op == "wc":
        lines = text.count("\n")
        return f"{lines} {path}"
    if op == "head":
        count = int(args[1]) if args else 10
        text = "".join(text.splitlines(keepends=True)[:count])
    if op == "grep":
        text = "\n".join(f"{i}:{line}" if len(args) == 2 else line
                         for i, line in enumerate(text.splitlines(), 1) if args[-1] in line)
    return text[:LIMIT]
