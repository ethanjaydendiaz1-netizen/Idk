-- What the comparison needs from each accepted analysis, so ranking does not re-read raw output.
CREATE TABLE analyses (
  result_id TEXT PRIMARY KEY REFERENCES results(id), job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  experiment_id TEXT NOT NULL REFERENCES experiments(id), best_move TEXT,
  score_type TEXT CHECK (score_type IN ('cp','mate')), score_value INTEGER,
  bound TEXT NOT NULL CHECK (bound IN ('exact','lower','upper')), wdl TEXT,
  depth INTEGER, nodes INTEGER, pv TEXT NOT NULL);
CREATE INDEX analyses_experiment ON analyses(experiment_id);

UPDATE schema_meta SET version = 4;
