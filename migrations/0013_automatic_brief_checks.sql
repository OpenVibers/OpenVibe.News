-- phase: expand
ALTER TABLE news_brief_reviews ADD COLUMN IF NOT EXISTS automatic_check jsonb;
ALTER TABLE news_cluster_briefs ADD COLUMN IF NOT EXISTS check_repairs integer NOT NULL DEFAULT 0;
ALTER TABLE news_cluster_briefs ADD COLUMN IF NOT EXISTS check_expires_at bigint;
ALTER TABLE news_cluster_briefs ADD COLUMN IF NOT EXISTS check_lease_until bigint NOT NULL DEFAULT 0;
ALTER TABLE news_cluster_briefs ADD COLUMN IF NOT EXISTS check_dropped boolean NOT NULL DEFAULT false;
