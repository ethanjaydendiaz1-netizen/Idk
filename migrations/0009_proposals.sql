-- Milestone 12b: code proposals and the main line they ship to.
--
-- A proposal is a link to a commit in someone's fork of an engine (source only; the server never fetches or builds it). An
-- administrator reads the change, builds it, registers and approves the build like any other, and links a two-stage test that plays
-- it against the current main line. If both stages accept H1 and the main line has not moved meanwhile, the candidate becomes the
-- new main line ("shipped"). If it moved, the proposal needs rebasing onto the new main line and a new test.

CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  engine_id TEXT NOT NULL REFERENCES engines(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  description TEXT NOT NULL DEFAULT '',
  author TEXT CHECK (author IS NULL OR length(author) BETWEEN 1 AND 80),
  repo_url TEXT NOT NULL,
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40),
  base_build_id TEXT NOT NULL REFERENCES engine_builds(id),
  candidate_build_id TEXT REFERENCES engine_builds(id),
  screening_id TEXT UNIQUE REFERENCES experiments(id),
  breakthrough_id TEXT REFERENCES breakthroughs(id),
  status TEXT NOT NULL CHECK (status IN ('submitted','testing','rejected','failed','shipped','needs_rebase')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX proposals_recent ON proposals(created_at);
CREATE INDEX proposals_status ON proposals(status);

-- Append-only history; the current main line of an engine is its row with the highest seq.
CREATE TABLE mainline (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  engine_id TEXT NOT NULL REFERENCES engines(id),
  build_id TEXT NOT NULL REFERENCES engine_builds(id),
  repo_url TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  proposal_id TEXT REFERENCES proposals(id),
  breakthrough_id TEXT REFERENCES breakthroughs(id),
  shipped_at INTEGER NOT NULL);
CREATE INDEX mainline_engine ON mainline(engine_id, seq);

UPDATE schema_meta SET version = 9;
