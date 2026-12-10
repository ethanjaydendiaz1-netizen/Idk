-- Milestone 13: games between people on the Play page. Every move is checked on the server with src/shared/variants.ts.
-- Players are anonymous: each seat is a random token held by the player's browser; only its SHA-256 is stored.
CREATE TABLE play_games (
  id TEXT PRIMARY KEY,
  variant TEXT NOT NULL CHECK (variant IN ('standard','chess960','kingofthehill','threecheck','atomic','antichess','horde','racingkings','crazyhouse','fog')),
  start_fen TEXT NOT NULL,
  fens TEXT NOT NULL,                       -- JSON array: every position from the start; the last is the current one
  moves TEXT NOT NULL DEFAULT '[]',         -- JSON array of UCI moves
  white_hash TEXT, black_hash TEXT,         -- seat token hashes; NULL while the seat is free
  white_name TEXT, black_name TEXT,         -- optional public names, not verified
  status TEXT NOT NULL CHECK (status IN ('open','active','finished','aborted')),
  result TEXT CHECK (result IS NULL OR result IN ('1-0','0-1','1/2-1/2')),
  reason TEXT,
  initial_ms INTEGER NOT NULL CHECK (initial_ms >= 0), increment_ms INTEGER NOT NULL CHECK (increment_ms >= 0),
  white_ms INTEGER NOT NULL, black_ms INTEGER NOT NULL,
  turn_started_at INTEGER,                  -- when the side to move started thinking (clock), NULL before the game starts
  draw_offer TEXT CHECK (draw_offer IS NULL OR draw_offer IN ('white','black')),
  listed INTEGER NOT NULL DEFAULT 1,        -- shown in the lobby while open
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX play_games_lobby ON play_games(status, listed, created_at);
CREATE INDEX play_games_updated ON play_games(status, updated_at);
UPDATE schema_meta SET version = 10;
