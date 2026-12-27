-- phase: expand
ALTER TABLE news_automatic_checks ADD COLUMN spent integer NOT NULL DEFAULT 0;
