"""Text that Postgres can store and secrets that can always be compared."""
import re
import secrets

# Postgres text has no NUL, and an unpaired surrogate has no UTF-8 form.
_UNSTORABLE = re.compile(r"[\x00\ud800-\udfff]")


def storable(value: str) -> str:
    """Replace characters Postgres cannot store with spaces. All other text is unchanged."""
    return _UNSTORABLE.sub(" ", value)


def same_secret(expected: str, given: str) -> bool:
    """Constant-time comparison. compare_digest raises on non-ASCII str, so compare bytes."""
    return secrets.compare_digest(expected.encode("utf-8", "surrogatepass"), given.encode("utf-8", "surrogatepass"))
