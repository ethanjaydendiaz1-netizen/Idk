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
