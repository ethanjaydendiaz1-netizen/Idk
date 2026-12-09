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
