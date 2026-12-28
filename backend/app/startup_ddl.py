"""Startup DDL that takes no table locks once the schema is up to date (feedback #238).

``ALTER TABLE ... ADD COLUMN IF NOT EXISTS`` and ``CREATE INDEX IF NOT EXISTS`` lock the
table before Postgres looks whether there is anything to do. When a long reader such as
pg_dump holds the table, that request waits and every later query queues behind it.

``run_ddl`` asks the catalog first and skips a statement only when Postgres itself would
skip all of it. There is no version number to bump and nothing is stored. Init functions
open ``get_schema_connection()`` and keep writing plain ``IF NOT EXISTS`` statements. Any
statement this module does not fully recognize runs on every start, so if it locks a table
it must check the catalog itself; test_cold_start.py fails when one does not.
"""
import re
from typing import Any

import psycopg

# How long traffic may queue behind a migration waiting for its table. init_db retries.
LOCK_TIMEOUT_MS = 500
MIGRATION_LOCK_KEY = 0x4152_4444_4C  # "ARDDL"

_NOT_DDL = re.compile(r"\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\b", re.I)
_NAME = r"([a-z_][a-z0-9_]*)"
_CREATE_TABLE = re.compile(rf"CREATE TABLE IF NOT EXISTS {_NAME} ?\(.*\)", re.I)
_CREATE_INDEX = re.compile(rf"CREATE (?:UNIQUE )?INDEX IF NOT EXISTS {_NAME} ON {_NAME}\b.*", re.I)
_ALTER_TABLE = re.compile(rf"ALTER TABLE {_NAME} (.*)", re.I)
_ADD_COLUMN = re.compile(rf"ADD COLUMN IF NOT EXISTS {_NAME} .*", re.I)
# Quoting, comments and several statements in one string are not parsed, so they always run.
_UNPARSED = re.compile(r"""[;"\\$]|--|/\*""")


def _split_actions(text: str) -> list[str] | None:
    """Split ALTER TABLE actions at top-level commas. None when the text is unbalanced."""
    parts, depth, quoted = [""], 0, False
    for char in text:
        if char == "'":
            quoted = not quoted
        elif not quoted:
            depth += (char == "(") - (char == ")")
            if char == "," and depth == 0:
                parts.append("")
                continue
        parts[-1] += char
    return None if quoted or depth else [part.strip() for part in parts]


def already_applied(connection: psycopg.Connection, statement: str) -> bool:
    """True only when every part of the statement is IF NOT EXISTS and already exists."""
    if _UNPARSED.search(statement):
        return False
    text = " ".join(statement.split())
    if match := _CREATE_TABLE.fullmatch(text):
        query = "SELECT 1 FROM pg_class WHERE relname = %s AND relnamespace = current_schema()::regnamespace"
        params: tuple[Any, ...] = (match[1].lower(),)
        expected = 1
    elif match := _CREATE_INDEX.fullmatch(text):
        # An index always lives in the schema of its table.
        query = ("SELECT 1 FROM pg_class WHERE relname = %s AND relnamespace = "
                 "(SELECT relnamespace FROM pg_class WHERE oid = to_regclass(%s))")
        params = (match[1].lower(), match[2].lower())
        expected = 1
    elif match := _ALTER_TABLE.fullmatch(text):
        actions = [_ADD_COLUMN.fullmatch(action) for action in _split_actions(match[2]) or [""]]
        if not all(actions):
            return False
        columns = {action[1].lower() for action in actions}
        query = ("SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass(%s) "
                 "AND attname = ANY(%s) AND NOT attisdropped")
        params = (match[1].lower(), list(columns))
        expected = len(columns)
    else:
        return False
    # Never prepared: a pooled server session could already hold the same statement name.
    return len(connection.execute(query, params, prepare=False).fetchall()) == expected


def run_ddl(connection: psycopg.Connection, statement: str) -> None:
    """Run one schema statement inside the caller's transaction, unless it is already applied."""
    if already_applied(connection, statement):
        return
    # Both last until the transaction ends. Servers starting together migrate in turn, and
    # one that cannot get a lock soon fails here and lets queued queries through.
    psycopg.Connection.execute(connection, f"SET LOCAL lock_timeout = {LOCK_TIMEOUT_MS}", prepare=False)
    psycopg.Connection.execute(
        connection, "SELECT pg_advisory_xact_lock(%s)", (MIGRATION_LOCK_KEY,), prepare=False
    )
    psycopg.Connection.execute(connection, statement, prepare=False)


class SchemaConnection(psycopg.Connection):
    """Connection for init functions: ``execute`` sends schema statements through run_ddl."""

    def execute(self, query: Any, params: Any = None, **kwargs: Any) -> psycopg.Cursor:
        if params is None and isinstance(query, str) and not _NOT_DDL.match(query):
            run_ddl(self, query)
            return self.cursor()
        return super().execute(query, params, **kwargs)
