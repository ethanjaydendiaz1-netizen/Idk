-- Milestone 12b: engine patches from forks, tested automatically, handed to the engine's own project, and rewarded.
--
-- A proposal is a commit in someone's fork (only its address, commit id and declared bench are stored). Opted-in desktop workers
-- fetch the source, check that it changes only C++ files under src/ relative to the main line, build it inside a sandbox, check the
-- bench and play it against the main line in a strict two-stage test. A change that passes goes back to its author to submit
-- upstream; if the engine's project merges it, the author is rewarded. Reviewers approve each new fork owner once.
-- (This file replaced an earlier 0009 that existed only on the development branch and was never deployed.)

CREATE TABLE reviewers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked_at INTEGER);

-- Fork owners whose commits are tested without review. Only the owner can push to a repository, so approving the owner approves
-- what they push, not what someone else claims about them.
CREATE TABLE trusted_owners (
  host TEXT NOT NULL, owner TEXT NOT NULL CHECK (owner = lower(owner)),
  approved_by TEXT NOT NULL, approved_at INTEGER NOT NULL, revoked_at INTEGER,
  PRIMARY KEY (host, owner));

-- Builds that workers make from source. The engine_builds row carries status and capabilities like any build; no files.
CREATE TABLE source_builds (
  build_id TEXT PRIMARY KEY REFERENCES engine_builds(id),
  repo_url TEXT NOT NULL, commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40),
  bench INTEGER NOT NULL CHECK (bench > 0),
  -- The main line build it may differ from, only in C++ files under src/. Null for a main line build itself.
  base_build_id TEXT REFERENCES engine_builds(id));

-- A worker that could not fetch, check or build a source build says so once.
CREATE TABLE patch_reports (
  build_id TEXT NOT NULL REFERENCES engine_builds(id), worker_id TEXT NOT NULL REFERENCES workers(id),
  detail TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (build_id, worker_id));

-- Append-only; an engine's current main line is its row with the highest seq.
CREATE TABLE mainline (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  engine_id TEXT NOT NULL REFERENCES engines(id),
  build_id TEXT NOT NULL REFERENCES engine_builds(id),
  repo_url TEXT NOT NULL, commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40), bench INTEGER NOT NULL CHECK (bench > 0),
  -- The engine's own project, where passing changes go; pull requests are checked against it.
  upstream_url TEXT NOT NULL,
  proposal_id TEXT, note TEXT NOT NULL DEFAULT '', set_at INTEGER NOT NULL);
CREATE INDEX mainline_engine ON mainline(engine_id, seq);

-- Reward accounts are anonymous: the browser keeps a random key and the server stores only its hash.
CREATE TABLE reward_accounts (
  id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, equipped TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);

CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  engine_id TEXT NOT NULL REFERENCES engines(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  description TEXT NOT NULL DEFAULT '',
  author TEXT CHECK (author IS NULL OR length(author) BETWEEN 1 AND 80),
  repo_url TEXT NOT NULL, repo_host TEXT NOT NULL, repo_owner TEXT NOT NULL,
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40),
  bench INTEGER NOT NULL CHECK (bench > 0),
  account_id TEXT REFERENCES reward_accounts(id),
  base_build_id TEXT REFERENCES engine_builds(id),
  candidate_build_id TEXT REFERENCES engine_builds(id),
  screening_id TEXT UNIQUE REFERENCES experiments(id),
  breakthrough_id TEXT REFERENCES breakthroughs(id),
  status TEXT NOT NULL CHECK (status IN ('submitted','testing','rejected','failed','passed','upstream','accepted','declined')),
  note TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT,
  upstream_pr INTEGER, upstream_checked_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX proposals_recent ON proposals(created_at);
CREATE INDEX proposals_status ON proposals(status, upstream_checked_at);
CREATE INDEX proposals_account ON proposals(account_id);

-- Points other than those for games (which are counted from accepted results when asked). A purchase is a negative entry.
-- One entry per account, kind and reference, so nothing is awarded or bought twice.
CREATE TABLE reward_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('patch_passed','upstream_accepted','purchase')),
  points INTEGER NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL,
  UNIQUE (account_id, kind, ref));

CREATE TABLE reward_items (
  account_id TEXT NOT NULL REFERENCES reward_accounts(id), item_id TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (account_id, item_id));

ALTER TABLE workers ADD COLUMN reward_account_id TEXT REFERENCES reward_accounts(id);
CREATE INDEX workers_reward_account ON workers(reward_account_id);

UPDATE schema_meta SET version = 9;
