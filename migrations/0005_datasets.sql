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
