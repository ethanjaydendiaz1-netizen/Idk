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
