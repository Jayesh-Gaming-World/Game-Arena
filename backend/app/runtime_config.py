"""Server application settings. Never publish a process-environment dump."""
import os
import re


# Explicit application allowlist. Never import arbitrary process or hosting credentials.
DYNAMIC = frozenset({
    "GITHUB_TOKEN", "CODE_REVIEW_GITHUB_TOKEN", "GIT_WORKFLOW_WEBHOOK_SECRET",
    "CI_TEST_METRICS_SECRET", "GOOGLE_CLIENT_ID", "FACEBOOK_APP_ID", "APPLE_CLIENT_ID",
    "GITHUB_MCP_CLIENT_ID", "RETENTION_CLOSED_REPORT_DAYS", "DEV_AC_RELOAD_EMAILS",
    "CI_QUEUE_TEAM_LOGINS", "DEV_MODE_EMAILS",
    "FEEDBACK_MCP_READERS", "FEEDBACK_MCP_WRITERS", "FEEDBACK_MCP_PUBLIC_ORIGIN",
    "FACEBOOK_APP_SECRET", "FEEDBACK_MCP_TOKEN_SECRET", "GITHUB_MCP_CLIENT_SECRET",
    "FEEDBACK_READ_TOKEN", "FEEDBACK_REVIEW_TOKEN", "MAINTAINER_APPS_CI_TOKEN", "CRON_SECRET",
})

# This is also the complete allowlist of names whose contents may reach the UI.
_PUBLIC = frozenset({
    "GOOGLE_CLIENT_ID", "FACEBOOK_APP_ID", "APPLE_CLIENT_ID", "GITHUB_MCP_CLIENT_ID",
    "RETENTION_CLOSED_REPORT_DAYS", "PORT", "VERCEL_ENV", "VERCEL_GIT_COMMIT_SHA",
})

# Bootstrap and platform metadata remain external.
NAMES = DYNAMIC | _PUBLIC | frozenset({
    "DEV_SECRETS_MASTER_KEY", "DEV_SECRETS_NEXT_KEY", "DEV_SECRETS_ENV",
    "DEV_MASTER_EMAILS", "ARENA_LOCAL_DEV",
    "BOT_COLLAB_MAINTAINER_GITHUB_ID", "HOST", "VERCEL", "VERCEL_DEPLOYMENT_ID", "DATABASE_URL", "DATABASE_URL_UNPOOLED",
    "TEST_DATABASE_URL", "PGHOST", "PGHOST_UNPOOLED", "PGDATABASE", "PGUSER", "PGPASSWORD",
    "PGPORT", "PGHOSTADDR", "PGOPTIONS", "PGSERVICE", "POSTGRES_URL", "POSTGRES_HOST",
    "POSTGRES_DATABASE", "POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB",
    "POSTGRES_URL_NON_POOLING", "POSTGRES_PRISMA_URL", "POSTGRES_URL_NO_SSL",
})

_NAME = re.compile(r"[A-Z][A-Z0-9_]{0,95}")
_RESERVED_PREFIXES = (
    "ARENA_", "AWS_", "AZURE_", "CI_", "COMPOSE_", "DATABASE_", "DEV_", "DOCKER_",
    "DYLD_", "EXPO_", "FEEDBACK_", "GITHUB_", "GIT_", "GOOGLE_", "LD_", "NEON_",
    "NEXT_PUBLIC_", "NODE_", "PG", "POSTGRES_", "PYTHON", "TEST_", "VERCEL_", "VITE_",
)
_PROCESS = frozenset({
    "PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG", "TZ", "HTTP_PROXY", "HTTPS_PROXY",
    "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "BASH_ENV", "ENV",
})


def is_sensitive(name: str) -> bool:
    return name not in _PUBLIC


def is_editable(name: str) -> bool:
    """New names stay in the application store, never in subprocess environments."""
    if name == "CRON_SECRET" and (os.getenv("VERCEL") or os.getenv("VERCEL_ENV")):
        return False  # Vercel uses its own value to sign scheduled requests.
    return name in DYNAMIC or bool(
        _NAME.fullmatch(name) and name not in NAMES and name not in _PROCESS
        and not name.startswith(_RESERVED_PREFIXES)
    )


def getenv(name: str, default: str | None = None) -> str | None:
    """Read on demand. Only absence, not decryption failure, permits fallback."""
    if is_editable(name):
        from app.dev_secrets import read_override

        value = read_override(name)
        if value is not None:
            return value
    return os.getenv(name, default)
