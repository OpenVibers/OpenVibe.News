-- phase: expand
ALTER TABLE news_story_reviews ADD COLUMN automatic_check jsonb;
CREATE TABLE news_automatic_checks (
    entity_id text NOT NULL, revision integer NOT NULL, repairs integer NOT NULL DEFAULT 0,
    lease_until bigint NOT NULL DEFAULT 0, expires_at bigint, reason text,
    dropped boolean NOT NULL DEFAULT false, PRIMARY KEY (entity_id, revision)
);
