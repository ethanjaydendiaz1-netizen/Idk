-- Milestone 14: points staked on online games, and piece finishes as their own look.
-- Rated online games: both players stake the same points when the game starts (escrow), the winner takes both stakes, a draw or
-- an aborted game returns them. Points move between players; none are created, and they do not count toward a rank.
-- SQLite cannot change a CHECK constraint, so the ledger is rebuilt with the new kinds; ids and rows are copied unchanged.
CREATE TABLE reward_ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('patch_passed','upstream_accepted','purchase','game_stake','game_payout','game_refund')),
  points INTEGER NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL,
  UNIQUE (account_id, kind, ref));
INSERT INTO reward_ledger_new(id,account_id,kind,points,ref,at) SELECT id,account_id,kind,points,ref,at FROM reward_ledger;
DROP TABLE reward_ledger;
ALTER TABLE reward_ledger_new RENAME TO reward_ledger;

ALTER TABLE play_games ADD COLUMN stake INTEGER NOT NULL DEFAULT 0 CHECK (stake >= 0);
ALTER TABLE play_games ADD COLUMN white_account TEXT REFERENCES reward_accounts(id);
ALTER TABLE play_games ADD COLUMN black_account TEXT REFERENCES reward_accounts(id);
-- 1 once the stakes of a finished or aborted rated game have been paid out or returned.
ALTER TABLE play_games ADD COLUMN settled INTEGER NOT NULL DEFAULT 0;
CREATE INDEX play_games_unsettled ON play_games(settled, status) WHERE stake > 0;

UPDATE schema_meta SET version = 11;
