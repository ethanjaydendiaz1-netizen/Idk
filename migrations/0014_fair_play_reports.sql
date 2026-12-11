-- Players can report the opponent of a finished game for a fair-play review; one report per seat per game.
CREATE TABLE fairplay_flags (
  game_id TEXT NOT NULL REFERENCES play_games(id),
  seat TEXT NOT NULL CHECK (seat IN ('white','black')),
  reporter_account TEXT REFERENCES reward_accounts(id),
  reported_account TEXT REFERENCES reward_accounts(id),
  reason TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (game_id, seat));
CREATE INDEX fairplay_flags_reported ON fairplay_flags(reported_account, at);

UPDATE schema_meta SET version = 14;
