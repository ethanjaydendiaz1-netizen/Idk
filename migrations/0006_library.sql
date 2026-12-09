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
