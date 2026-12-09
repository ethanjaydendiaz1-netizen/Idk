-- Milestone 11: a worker may hold several leases at once, up to the number of slots it registered (one unless it said otherwise).
-- The old index allowed exactly one open lease per worker. The trigger keeps the same guarantee in the database itself,
-- but counted against the worker's own slots, so a bug in the coordinator still cannot hand one worker more jobs than it asked for.
DROP INDEX one_open_lease_per_worker;
CREATE INDEX open_leases_per_worker ON job_leases(worker_id) WHERE ended_at IS NULL;
CREATE TRIGGER lease_within_slots BEFORE INSERT ON job_leases
BEGIN
  SELECT RAISE(ABORT, 'worker has no free slot')
  WHERE (SELECT COUNT(*) FROM job_leases WHERE worker_id = NEW.worker_id AND ended_at IS NULL)
        >= COALESCE((SELECT json_extract(capabilities, '$.slots') FROM workers WHERE id = NEW.worker_id), 1);
END;
UPDATE schema_meta SET version = 7;
