-- Milestone 12: two-stage tests (screening, then an automatic confirmation at a larger budget) and credit for what they find.
-- A breakthrough is written only by the server, when the confirmation match's sequential test accepts H1. Nothing here is
-- editable through the API; a wrong row would have to be withdrawn by an administrator, not changed.

-- An optional, public, unverified name a contributor types when starting. NULL means anonymous.
ALTER TABLE workers ADD COLUMN credit_name TEXT CHECK (credit_name IS NULL OR length(credit_name) BETWEEN 2 AND 32);

CREATE TABLE breakthroughs (
  id TEXT PRIMARY KEY,
  screening_id TEXT NOT NULL REFERENCES experiments(id),
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES experiments(id),
  candidate_build_id TEXT NOT NULL REFERENCES engine_builds(id),
  base_build_id TEXT NOT NULL REFERENCES engine_builds(id),
  author TEXT,
  -- From the confirmation match only (its games are independent of the screening that selected the candidate).
  -- NULL when too few distinct pairs for an estimate.
  elo REAL, elo_low REAL, elo_high REAL,
  pairs INTEGER NOT NULL CHECK (pairs > 0), games INTEGER NOT NULL CHECK (games > 0),
  created_at INTEGER NOT NULL);
CREATE INDEX breakthroughs_recent ON breakthroughs(created_at);

-- Accepted games each worker played in either stage of a breakthrough.
CREATE TABLE breakthrough_credits (
  breakthrough_id TEXT NOT NULL REFERENCES breakthroughs(id),
  worker_id TEXT NOT NULL REFERENCES workers(id),
  games INTEGER NOT NULL CHECK (games > 0),
  PRIMARY KEY (breakthrough_id, worker_id));
CREATE INDEX breakthrough_credits_worker ON breakthrough_credits(worker_id);

UPDATE schema_meta SET version = 8;
