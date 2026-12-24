# UCRN Database Schema (D1 / SQLite)

Conventions: text ids with a type prefix; times are Unix **milliseconds**; secrets are stored only as SHA-256 hashes; JSON columns hold small configuration objects only. Migrations are numbered files and are never edited after release.

## Changes from the spec's entity list

| Spec entity | Treatment |
|---|---|
| users | Not created: v1 has one administrator secret and no accounts |
| anonymous_sessions | Merged into `workers` (an anonymous session *is* a worker) |
| worker_capabilities | JSON column on `workers` |
| job_attempts, job_leases | One table: each attempt is exactly one lease |
| matches | A match is an experiment of kind `match`; games reference it |
| benchmark_reports | Deferred until there are benchmarks to report |

## Migration 0001: registry and experiments (built; copy of `migrations/0001_registry.sql`)

```sql
CREATE TABLE schema_meta (version INTEGER NOT NULL);
INSERT INTO schema_meta VALUES (1);

CREATE TABLE engines (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
  developer TEXT, category TEXT NOT NULL CHECK (category IN
    ('alpha_beta','nnue','mcts','nn_guided','human_prediction','hybrid','experimental','unknown')),
  protocols TEXT NOT NULL DEFAULT '["uci"]', repository_url TEXT, license TEXT NOT NULL,
  created_at INTEGER NOT NULL);

CREATE TABLE engine_versions (
  id TEXT PRIMARY KEY, engine_id TEXT NOT NULL REFERENCES engines(id),
  version TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (engine_id, version));

CREATE TABLE engine_builds (
  id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES engine_versions(id),
  build_label TEXT NOT NULL, environment TEXT NOT NULL CHECK (environment IN ('browser_wasm','native','gpu')),
  platforms TEXT NOT NULL, requirements TEXT NOT NULL, uci_options TEXT,
  capabilities TEXT NOT NULL, provenance TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','registered','tested','approved','revoked')),
  last_tested_at INTEGER, UNIQUE (version_id, build_label, environment));

CREATE TABLE build_files (
  build_id TEXT NOT NULL REFERENCES engine_builds(id), path TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('loader','binary','network','license')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64), PRIMARY KEY (build_id, path));

CREATE TABLE experiments (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('analysis','match','selfplay')),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', research_question TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL, config_hash TEXT NOT NULL, seed INTEGER, version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','configured','validated','running','completed','failed','cancelled','archived')),
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER);
CREATE INDEX experiments_status ON experiments(status, created_at);
CREATE INDEX experiments_recent ON experiments(created_at, id);

CREATE TABLE experiment_engines (
  experiment_id TEXT NOT NULL REFERENCES experiments(id), slot INTEGER NOT NULL,
  build_id TEXT NOT NULL REFERENCES engine_builds(id), options TEXT NOT NULL DEFAULT '{}',
  search_limit TEXT NOT NULL, PRIMARY KEY (experiment_id, slot));

CREATE TABLE experiment_logs (
  id INTEGER PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  at INTEGER NOT NULL, level TEXT NOT NULL, event TEXT NOT NULL, detail TEXT);
CREATE INDEX experiment_logs_exp ON experiment_logs(experiment_id, id);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT, detail TEXT);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL, route TEXT NOT NULL, request_hash TEXT NOT NULL,
  response TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (key, route));
```

## Migration 0002: coordination (built; copy of `migrations/0002_coordination.sql`)

`attempt_count` numbers the leases; `failure_count` counts expiries, engine errors and rejections and is what `max_attempts` limits, so a volunteer pressing Stop never uses up a job.

```sql
CREATE TABLE workers (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('browser','desktop','gpu')),
  capabilities TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, token_expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','stopped','blocked')),
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  accepted_count INTEGER NOT NULL DEFAULT 0, rejected_count INTEGER NOT NULL DEFAULT 0);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  type TEXT NOT NULL CHECK (type IN ('analysis','game')),
  build_id TEXT NOT NULL REFERENCES engine_builds(id),
  payload TEXT NOT NULL, payload_hash TEXT NOT NULL, limits TEXT NOT NULL,
  replica INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'created', attempt_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  current_lease_id TEXT, created_at INTEGER NOT NULL, completed_at INTEGER,
  UNIQUE (experiment_id, payload_hash, replica));
CREATE INDEX jobs_claim ON jobs(state, build_id, priority, created_at);

CREATE TABLE job_transitions (from_state TEXT, to_state TEXT, PRIMARY KEY (from_state, to_state));
INSERT INTO job_transitions VALUES
 ('created','queued'),('queued','available'),('available','leased'),('leased','running'),
 ('leased','submitted'),('running','submitted'),('submitted','validating'),
 ('validating','accepted'),('validating','rejected'),('accepted','completed'),
 ('rejected','available'),('rejected','failed'),
 ('leased','available'),('running','available'),('leased','failed'),('running','failed'),
 ('created','cancelled'),('queued','cancelled'),('available','cancelled'),('leased','cancelled'),
 ('running','cancelled'),('submitted','cancelled'),('validating','cancelled');

CREATE TRIGGER jobs_initial_state BEFORE INSERT ON jobs WHEN NEW.state <> 'created'
BEGIN SELECT RAISE(ABORT, 'jobs must start as created'); END;

CREATE TRIGGER jobs_state_guard BEFORE UPDATE OF state ON jobs
WHEN NEW.state <> OLD.state AND NOT EXISTS (SELECT 1 FROM job_transitions
  WHERE from_state = OLD.state AND to_state = NEW.state)
BEGIN SELECT RAISE(ABORT, 'illegal job state transition'); END;

CREATE TABLE job_leases (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  worker_id TEXT NOT NULL REFERENCES workers(id), attempt INTEGER NOT NULL,
  token_hash TEXT NOT NULL, leased_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  ended_at INTEGER, outcome TEXT CHECK (outcome IN ('submitted','expired','released','cancelled','error')),
  UNIQUE (job_id, attempt));
CREATE UNIQUE INDEX one_open_lease ON job_leases(job_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX one_open_lease_per_worker ON job_leases(worker_id) WHERE ended_at IS NULL;
CREATE INDEX lease_expiry ON job_leases(expires_at) WHERE ended_at IS NULL;

CREATE TABLE results (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
  lease_id TEXT NOT NULL UNIQUE REFERENCES job_leases(id),
  output_hash TEXT NOT NULL, raw_output TEXT NOT NULL CHECK (length(raw_output) <= 262144),
  environment TEXT, submitted_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
  verification TEXT NOT NULL DEFAULT 'none' CHECK (verification IN
    ('none','structural','replicated_match','replicated_mismatch','admin_reproduced')),
  rejection_reason TEXT);
CREATE UNIQUE INDEX one_accepted_result ON results(job_id) WHERE status = 'accepted';
CREATE INDEX jobs_experiment ON jobs(experiment_id, state);
CREATE INDEX jobs_replicas ON jobs(experiment_id, payload_hash);
CREATE INDEX results_job ON results(job_id);
CREATE INDEX leases_worker ON job_leases(worker_id, job_id);
CREATE INDEX workers_seen ON workers(last_seen_at);
UPDATE schema_meta SET version = 2;
```

## Migration 0003: matches (Milestone 5, built)

```sql
ALTER TABLE jobs ADD COLUMN build2_id TEXT REFERENCES engine_builds(id);

CREATE TABLE games (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id), result_id TEXT NOT NULL UNIQUE REFERENCES results(id),
  game_no INTEGER NOT NULL, pair_no INTEGER NOT NULL, white_slot INTEGER NOT NULL CHECK (white_slot IN (0,1)),
  opening_name TEXT NOT NULL, start_fen TEXT NOT NULL, opening_plies INTEGER NOT NULL, moves TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('1-0','0-1','1/2-1/2')), termination TEXT NOT NULL,
  ply_count INTEGER NOT NULL, moves_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (experiment_id, game_no));

UPDATE schema_meta SET version = 3;
```

## Migration 0004: disagreement lab (Milestone 6, built)

```sql
-- What the comparison needs from each accepted analysis, so ranking does not re-read raw output.
CREATE TABLE analyses (
  result_id TEXT PRIMARY KEY REFERENCES results(id), job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  experiment_id TEXT NOT NULL REFERENCES experiments(id), best_move TEXT,
  score_type TEXT CHECK (score_type IN ('cp','mate')), score_value INTEGER,
  bound TEXT NOT NULL CHECK (bound IN ('exact','lower','upper')), wdl TEXT,
  depth INTEGER, nodes INTEGER, pv TEXT NOT NULL);
CREATE INDEX analyses_experiment ON analyses(experiment_id);

UPDATE schema_meta SET version = 4;
```

Positions stay in `experiments.config` and `jobs.payload`; disagreements are computed from `analyses` when requested and not stored, so a change of scorer version needs no migration. The tables below were planned for M6 and are **not used**; `positions` is still the plan for M7, and `disagreement_categories` is dropped.

## Planned, replaced by migration 0005 (see below): positions

```sql
CREATE TABLE positions (
  id TEXT PRIMARY KEY, position_key TEXT NOT NULL UNIQUE, fen TEXT NOT NULL,
  side_to_move TEXT NOT NULL CHECK (side_to_move IN ('w','b')),
  source_kind TEXT NOT NULL, source_ref TEXT, license TEXT, created_at INTEGER NOT NULL);

CREATE TABLE position_analyses (
  id TEXT PRIMARY KEY, position_id TEXT NOT NULL REFERENCES positions(id),
  result_id TEXT NOT NULL REFERENCES results(id), build_id TEXT NOT NULL REFERENCES engine_builds(id),
  search_config TEXT NOT NULL, restricted_move TEXT NOT NULL DEFAULT '', best_move TEXT,
  completion TEXT NOT NULL CHECK (completion IN ('complete','timeout','stopped','error')),
  time_ms INTEGER, UNIQUE (result_id, position_id, restricted_move));
CREATE INDEX analyses_position ON position_analyses(position_id, build_id);

CREATE TABLE analysis_lines (
  analysis_id TEXT NOT NULL REFERENCES position_analyses(id), multipv INTEGER NOT NULL,
  depth INTEGER, nodes INTEGER, score_type TEXT CHECK (score_type IN ('cp','mate','wdl')),
  score_value INTEGER, score_white INTEGER, bound TEXT NOT NULL CHECK (bound IN ('exact','lower','upper')),
  wdl TEXT, pv TEXT NOT NULL, PRIMARY KEY (analysis_id, multipv));

CREATE TABLE disagreements (
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
  position_id TEXT NOT NULL REFERENCES positions(id),
  analysis_a TEXT NOT NULL REFERENCES position_analyses(id),
  analysis_b TEXT NOT NULL REFERENCES position_analyses(id),
  scorer_version TEXT NOT NULL, score REAL NOT NULL CHECK (score BETWEEN 0 AND 100),
  components TEXT NOT NULL, notes TEXT, created_at INTEGER NOT NULL,
  UNIQUE (analysis_a, analysis_b, scorer_version));
CREATE INDEX disagreements_rank ON disagreements(score DESC, id);

CREATE TABLE disagreement_categories (
  disagreement_id TEXT NOT NULL REFERENCES disagreements(id), category TEXT NOT NULL,
  assigned_by TEXT NOT NULL CHECK (assigned_by IN ('rule','researcher')),
  PRIMARY KEY (disagreement_id, category));
```

## Migration 0005: datasets (Milestone 7, built)

```sql
-- Positions are stored once, whoever imports them. A dataset is an ordered list of positions with a licence.
CREATE TABLE positions (
  id TEXT PRIMARY KEY, position_key TEXT NOT NULL UNIQUE, fen TEXT NOT NULL,
  side_to_move TEXT NOT NULL CHECK (side_to_move IN ('w','b')), created_at INTEGER NOT NULL);

CREATE TABLE datasets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
  license TEXT NOT NULL, redistributable INTEGER NOT NULL CHECK (redistributable IN (0,1)),
  experiment_id TEXT REFERENCES experiments(id), position_count INTEGER NOT NULL DEFAULT 0,
  checksum TEXT, frozen_at INTEGER, created_at INTEGER NOT NULL,
  CHECK ((frozen_at IS NULL) = (checksum IS NULL)));

CREATE TABLE dataset_items (
  dataset_id TEXT NOT NULL REFERENCES datasets(id), seq INTEGER NOT NULL,
  position_id TEXT NOT NULL REFERENCES positions(id), note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (dataset_id, seq), UNIQUE (dataset_id, position_id));

-- A frozen dataset never changes: its checksum is a promise about what an export contains.
CREATE TRIGGER items_frozen_insert BEFORE INSERT ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = NEW.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER items_frozen_update BEFORE UPDATE ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = OLD.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER items_frozen_delete BEFORE DELETE ON dataset_items
  WHEN (SELECT frozen_at FROM datasets WHERE id = OLD.dataset_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER datasets_frozen_update BEFORE UPDATE ON datasets
  WHEN OLD.frozen_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;
CREATE TRIGGER datasets_no_delete BEFORE DELETE ON datasets
  WHEN OLD.frozen_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'dataset is frozen'); END;

UPDATE schema_meta SET version = 5;
```

Differences from the plan: `positions` has no `source_kind`, `source_ref` or `license` (those belong to the dataset, which is what a licence applies to); `datasets` has `redistributable` and no `format`, `game_count` or `validation_status`; `dataset_items` holds positions only (no `game_id`, no `split`) and has a `note` for the lab score. Triggers make a frozen dataset immutable at the database level. Games as dataset items, splits and validation status are not built.

## Migration 0006: library (Milestone 8, built)

```sql
-- A catalogue of research resources. UCRN stores descriptions, licences and hashes, not the files themselves.
CREATE TABLE research_resources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('engine','network','dataset','paper','tool','other')),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', creator TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, UNIQUE (kind, name));

CREATE TABLE resource_versions (
  id TEXT PRIMARY KEY, resource_id TEXT NOT NULL REFERENCES research_resources(id),
  version TEXT NOT NULL, license TEXT NOT NULL, source TEXT NOT NULL, format TEXT NOT NULL,
  size_bytes INTEGER, sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  compatibility TEXT NOT NULL DEFAULT '',
  redistributable INTEGER NOT NULL CHECK (redistributable IN (0,1)),
  location TEXT, dataset_id TEXT REFERENCES datasets(id),
  withdrawn_at INTEGER, created_at INTEGER NOT NULL,
  UNIQUE (resource_id, version),
  CHECK (location IS NULL OR dataset_id IS NULL),
  -- A link is stored only for something that may be handed out.
  CHECK (location IS NULL OR redistributable = 1));
CREATE INDEX resource_versions_resource ON resource_versions(resource_id);

-- Records are not edited or deleted. The one change allowed is withdrawing a version.
CREATE TRIGGER resources_no_update BEFORE UPDATE ON research_resources BEGIN SELECT RAISE(ABORT, 'resources are not edited'); END;
CREATE TRIGGER resources_no_delete BEFORE DELETE ON research_resources BEGIN SELECT RAISE(ABORT, 'resources are not deleted'); END;
CREATE TRIGGER versions_no_delete BEFORE DELETE ON resource_versions BEGIN SELECT RAISE(ABORT, 'versions are not deleted'); END;
CREATE TRIGGER versions_only_withdraw BEFORE UPDATE ON resource_versions
  WHEN OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
    OR NEW.id IS NOT OLD.id OR NEW.resource_id IS NOT OLD.resource_id OR NEW.version IS NOT OLD.version OR NEW.license IS NOT OLD.license
    OR NEW.source IS NOT OLD.source OR NEW.format IS NOT OLD.format OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.sha256 IS NOT OLD.sha256
    OR NEW.compatibility IS NOT OLD.compatibility OR NEW.redistributable IS NOT OLD.redistributable OR NEW.location IS NOT OLD.location
    OR NEW.dataset_id IS NOT OLD.dataset_id OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'a version can only be withdrawn, once'); END;

UPDATE schema_meta SET version = 6;
```

Differences from the plan: no stored `verification` column (the one check UCRN can make, a hash match with a registered file, is computed when read); `redistributable` has no default; a link is allowed only when redistributable (a CHECK); a version may point at a dataset; versions can be withdrawn; `UNIQUE (kind, name)` on resources; `compatibility` is plain text.

## Migration 0007: worker slots (milestone 11, built)

See `migrations/0007_slots.sql`: a worker may hold as many open leases as the slots it registered, enforced by a trigger.

## Migration 0008: breakthroughs (milestone 12, built; copy of `migrations/0008_breakthroughs.sql`)

```sql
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
```

Rows are written only by the server: a breakthrough when a confirmation match (an experiment whose config has `confirmationOf`) accepts H1, and its credits in the same batch from `games → results (accepted) → job_leases.worker_id`, over both the screening and the confirmation. There is no API to edit or delete them.

## Migration 0009: proposals, reviewers, main line and rewards (milestone 12c, built; copy of `migrations/0009_proposals.sql`)

Never deployed in its earlier milestone 12b form, so it was rewritten in place rather than followed by a 0010.

```sql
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
```

## Migration 0010: online games (milestone 13, built; copy of `migrations/0010_play.sql`)

```sql
-- Milestone 13: games between people on the Play page. Every move is checked on the server with src/shared/variants.ts.
-- Players are anonymous: each seat is a random token held by the player's browser; only its SHA-256 is stored.
CREATE TABLE play_games (
  id TEXT PRIMARY KEY,
  variant TEXT NOT NULL CHECK (variant IN ('standard','chess960','kingofthehill','threecheck','atomic','antichess','horde','racingkings','crazyhouse','fog')),
  start_fen TEXT NOT NULL,
  fens TEXT NOT NULL,                       -- JSON array: every position from the start; the last is the current one
  moves TEXT NOT NULL DEFAULT '[]',         -- JSON array of UCI moves
  white_hash TEXT, black_hash TEXT,         -- seat token hashes; NULL while the seat is free
  white_name TEXT, black_name TEXT,         -- optional public names, not verified
  status TEXT NOT NULL CHECK (status IN ('open','active','finished','aborted')),
  result TEXT CHECK (result IS NULL OR result IN ('1-0','0-1','1/2-1/2')),
  reason TEXT,
  initial_ms INTEGER NOT NULL CHECK (initial_ms >= 0), increment_ms INTEGER NOT NULL CHECK (increment_ms >= 0),
  white_ms INTEGER NOT NULL, black_ms INTEGER NOT NULL,
  turn_started_at INTEGER,                  -- when the side to move started thinking (clock), NULL before the game starts
  draw_offer TEXT CHECK (draw_offer IS NULL OR draw_offer IN ('white','black')),
  listed INTEGER NOT NULL DEFAULT 1,        -- shown in the lobby while open
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX play_games_lobby ON play_games(status, listed, created_at);
CREATE INDEX play_games_updated ON play_games(status, updated_at);
UPDATE schema_meta SET version = 10;
```

## Migration 0011: rated online games (built; see `migrations/0011_stakes.sql`)

`reward_ledger` is rebuilt (rows copied) so its `kind` check also allows `game_stake` (negative, when the second player joins), `game_payout` (`2 × stake` to the winner) and `game_refund` (a stake back after a draw or abort); the `UNIQUE (account_id, kind, ref)` with the game id as `ref` makes each happen at most once. `play_games` gains `stake INTEGER NOT NULL DEFAULT 0 CHECK (stake >= 0)`, `white_account` and `black_account` (references to `reward_accounts`), `settled INTEGER NOT NULL DEFAULT 0`, and the partial index `play_games_unsettled ON play_games(settled, status) WHERE stake > 0`. Schema version 11.

## Migration 0012: ratings (built; see `migrations/0012_ratings.sql`)

`reward_accounts` gains `rating REAL NOT NULL DEFAULT 1500`, `rated_games INTEGER NOT NULL DEFAULT 0`, `peak_rating REAL NOT NULL DEFAULT 1500`, `public_name TEXT` (the name last used in a rated game, unverified) and the index `reward_accounts_rating(rated_games, rating)`. `play_games` gains `rated`, `white_stake` and `black_stake` (each seat's share of the pot `2 × stake`), `white_rating` and `black_rating` (at the start), `white_delta` and `black_delta` (once settled), `max_gap` (the creator's limit, NULL for any) and `white_title`/`black_title`. Staked games from 0011 become rated with equal shares. `play_games_unsettled` is recreated `WHERE rated = 1`. New table `rating_history(account_id, game_id, before, after, opponent, score, at)`, primary key `(account_id, game_id)`, index `(account_id, at)`: one row per player per rated game, which also makes the rating change happen at most once. Settling is one batch whose every statement is guarded by `settled = 0`; the last sets `settled = 1`. Schema version 12.

## Migration 0013: fair play (built; see `migrations/0013_fair_play.sql`)

`play_games` gains `times` (server think time per ply, ms, JSON), `signals` (the page's report per ply or null, JSON), `white_net`/`black_net` (a keyed hash of each rated player's network, /64 for IPv6, never the address) and `white_look`/`black_look`. `reward_accounts.fair_play` is `ok` or `closed`. `reward_ledger` is rebuilt to allow the kinds `fair_play_clawback` and `fair_play_refund`. New tables: `fairplay_reports` (one per game and account: engine, analysed moves, engine matches, hard positions and matches, centipawn loss, accuracy, time variation and time/difficulty correlation, blurred moves, page-report flags, per-move details), `fairplay_cases` (one per account: watch/open/cleared/closed, score, reasons, evidence, decision and who made it) and `fairplay_adjustments` (guards that a closed account's opponent gets a lost rating back once). Schema version 13.

## Migration 0014: fair-play reports (built; see `migrations/0014_fair_play_reports.sql`)

New table `fairplay_flags(game_id, seat CHECK IN ('white','black'), reporter_account, reported_account, reason, at)` with primary key `(game_id, seat)`, so each seat can report once per game, and an index on `(reported_account, at)`. Schema version 14.

## Migration 0015: payments and points for playing (built; see `migrations/0015_payments_activity.sql`)

`reward_ledger` is rebuilt (rows copied unchanged) to allow the kinds `activity_game` (points for a finished rated game; `ref` is the game id, so once per game and player) and `milestone` (`ref` is the milestone id, so once per account), with a new index `reward_ledger_kind_at(account_id, kind, at)` for the daily cap. New table `payments(session_id PRIMARY KEY, account_id, item_id, amount, currency, status CHECK IN ('open','paid','refunded'), payment_intent, created_at, paid_at, refunded_at)`, indexed by account and by payment intent: one row per Stripe Checkout started. Money never creates ledger rows; a paid row gives a `reward_items` row. Schema version 15.

## Migration 0016: resumable checkouts (built; see `migrations/0016_payment_sessions.sql`)

`payments` gains `url TEXT` (the Stripe Checkout address) and `expires_at INTEGER` (milliseconds; 30 minutes after the checkout was made). Checkout reuses an open, unexpired row with a url for the same account and item. Older rows have neither and are never reused. Schema version 16.

## Migration 0017: Glicko-2 ratings (built; see `migrations/0017_glicko.sql`)

New table `player_ratings(account_id, pool, rating, deviation, volatility, peak, games, last_at)`, primary key `(account_id, pool)`, index `(pool, rating)`: `pool` is `chess` or a variant, and `peak` is NULL until the rating has been established. It is filled from `rating_history`: an account's old rating becomes its rating in every pool it has played, with a deviation set by the number of games there. `play_games` gains `white_deviation`, `black_deviation` (at the start) and `settled_by` (the run that settled the game: every other write of a settlement checks it). `rating_history` gains `pool` and `deviation` (after the game). `reward_accounts.rating`, `peak_rating` and `rated_games` stay as the most-played pool's rating, the best established rating in any pool, and the games in all pools. Schema version 17.

## Retention (proposed)

Expired or stopped workers with no results: delete after 7 days. Rejected raw output: 30 days. Accepted results, games and analyses: kept. Review when the database passes 300 MB of the 500 MB free limit.
