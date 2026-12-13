-- A started checkout keeps its address and when it expires, so pressing Pay again sends the buyer back to the same checkout
-- instead of opening a second one that could be paid as well.
ALTER TABLE payments ADD COLUMN url TEXT;
ALTER TABLE payments ADD COLUMN expires_at INTEGER;

UPDATE schema_meta SET version = 16;
