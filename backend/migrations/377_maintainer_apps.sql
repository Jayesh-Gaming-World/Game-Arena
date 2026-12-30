-- Feedback #377: registered maintainer agent GitHub Apps.
--
-- NOT APPLIED. This migration is not run by the application and has not been
-- run against the production database. A maintainer applies it deliberately.
--
-- Trust in a maintainer's agent App comes only from its numeric App ID or bot
-- user ID registered here to a maintainer (an active approved_contributors row
-- with role 'owner'). The slug and name are display only.

CREATE TABLE IF NOT EXISTS maintainer_apps (
    id SERIAL PRIMARY KEY,
    app_id BIGINT NOT NULL UNIQUE,
    bot_user_id BIGINT NOT NULL UNIQUE,
    slug TEXT NOT NULL,
    maintainer_login_lower TEXT NOT NULL REFERENCES approved_contributors (github_login_lower),
    tool TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    added_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The current App (display slug game-arena-grok-bot, being renamed to
-- jayeshvenkat-grok). Its IDs stay the same after the rename.
INSERT INTO maintainer_apps (app_id, bot_user_id, slug, maintainer_login_lower, tool, added_by)
VALUES (6441075, 374928987, 'game-arena-grok-bot', 'jayeshvenkat', 'grok', 'system')
ON CONFLICT (app_id) DO NOTHING;
