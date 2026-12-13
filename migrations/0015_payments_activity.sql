-- Earning without engine work, and buying perks with money.
-- reward_ledger gains two kinds: 'activity_game' (points for a qualifying rated game, ref = game id) and 'milestone'
-- (ref = milestone id). SQLite cannot change a CHECK in place, so the table is rebuilt with every row kept.
CREATE TABLE reward_ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('patch_passed','upstream_accepted','purchase','game_stake','game_payout','game_refund','fair_play_clawback','fair_play_refund','activity_game','milestone')),
  points INTEGER NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL,
  UNIQUE (account_id, kind, ref));
INSERT INTO reward_ledger_new(id,account_id,kind,points,ref,at) SELECT id,account_id,kind,points,ref,at FROM reward_ledger;
DROP TABLE reward_ledger;
ALTER TABLE reward_ledger_new RENAME TO reward_ledger;
CREATE INDEX reward_ledger_kind_at ON reward_ledger(account_id, kind, at);

-- One row per checkout started with the payment provider. The item is given only when the provider's signed webhook says
-- the payment succeeded, and taken back if it says the payment was refunded in full.
CREATE TABLE payments (
  session_id TEXT PRIMARY KEY,            -- the provider's checkout session id
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  item_id TEXT NOT NULL,
  amount INTEGER NOT NULL,                -- smallest currency unit
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','paid','refunded')),
  payment_intent TEXT,                    -- set when paid, to match a later refund
  created_at INTEGER NOT NULL, paid_at INTEGER, refunded_at INTEGER);
CREATE INDEX payments_account ON payments(account_id, created_at);
CREATE INDEX payments_intent ON payments(payment_intent);

UPDATE schema_meta SET version = 15;
