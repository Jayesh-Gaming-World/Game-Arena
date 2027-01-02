"""Deterministic matching for Feedback MCP."""
import re
import unicodedata

from app.db import get_connection
from app.feedback_claim_summary import active_claims
from tools.feedback import insert_report

_STOP = frozenset("a an and can for from in into of on please the to we with".split())


def _features(message):
    text = unicodedata.normalize("NFKC", message).casefold()
    words = re.findall(r"[^\W_]+", text)
    return (" ".join(words) or text, set(words) - _STOP)


def rank(message, rows):
    """Rank exact and high-overlap matches, preserving distinct numeric targets."""
    text, terms = _features(message)
    numbers = {w for w in terms if w.isdecimal()}
    matches = []
    for row in rows:
        other, tokens = _features(row["message"])
        common = len(terms & tokens)
        if text == other:
            score = 1.0
        elif common >= 3 and numbers == {w for w in tokens if w.isdecimal()}:
            score = 2 * common / (len(terms) + len(tokens))
            if score < 0.8:
                continue
        else:
            continue
        matches.append((score, row))
    return [row for _, row in sorted(matches, key=lambda m: (m[0], m[1]["id"]), reverse=True)]


def summaries(conn, rows, *, show_claims):
    claims = active_claims(conn, [row["id"] for row in rows]) if show_claims else {}
    return [{**{key: row[key] for key in ("id", "status", "fixer", "fixer_actor")},
             "message": row["message"][:200],
             **({"active_claim": claims.get(row["id"])} if show_claims else {})}
            for row in rows]


def create_or_match(payload, author, *, can_read):
    with get_connection() as conn:
        # A per-message lock would miss concurrent paraphrases. Take the
        # transaction lock before the SELECT so it sees the preceding commit.
        conn.execute("SELECT pg_advisory_xact_lock(500, 1)")
        rows = conn.execute("""
            SELECT id, status, message, fixer, fixer_actor FROM private_feedback
            WHERE status IN ('open','in_progress','fixed')
            UNION ALL
            SELECT id, status, message, fixer, fixer_actor FROM feedback
            WHERE status IN ('open','in_progress','fixed')
        """).fetchall()
        matches = rank(payload.message, rows)
        if matches:
            return {"created": False, "reason": "possible_duplicate",
                    "matches": summaries(conn, matches[:5], show_claims=True) if can_read else [],
                    "next_action": "Stop. Check existing feedback with read access before starting work. "
                                   "Reuse matching work and respect its owner. Clarify distinct requests."}
        return insert_report(conn, payload, author).model_dump()
