-- phase: expand
-- Plan 201: what a brief was written from, exactly: "id@sources_revision" of each live report, sorted by id, joined by
-- commas (server/domain/briefs.js basisOf). A brief is current only while its cluster's live reports are these same
-- reports at these same revisions: a report withdrawn, moved, replaced (the count unchanged) or corrected under the
-- same id makes it stale, whatever the clock says. NULL on briefs written before it: those compare by their ids.
ALTER TABLE news_cluster_briefs ADD COLUMN IF NOT EXISTS source_basis text COLLATE "C";
