-- Feedback #377: registered maintainer agent GitHub Apps.
--
-- Applied manually by a maintainer. The application never creates this table.
-- The table holds non-secret identifiers only. A review or pull request author
-- is trusted as a maintainer's agent App only when user.type is Bot and
-- user.id is a registered Bot-type user id (bot_user_id).

BEGIN;

CREATE TABLE IF NOT EXISTS maintainer_apps (
    app_id BIGINT PRIMARY KEY CHECK (app_id > 0),
    bot_user_id BIGINT NOT NULL UNIQUE CHECK (bot_user_id > 0),
    slug TEXT NOT NULL,
    maintainer_login TEXT NOT NULL,
    ai_tool TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE
);

COMMIT;
