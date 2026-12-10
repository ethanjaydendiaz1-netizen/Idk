-- Milestone 15: Elo ratings for online games between reward keys, stakes weighted by rating, fair matchmaking, titles.
-- A reward key's rating starts at 1500 and changes only through rated games (src/shared/rating.ts).
ALTER TABLE reward_accounts ADD COLUMN rating REAL NOT NULL DEFAULT 1500;
ALTER TABLE reward_accounts ADD COLUMN rated_games INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reward_accounts ADD COLUMN peak_rating REAL NOT NULL DEFAULT 1500;
-- The name last used in a rated game, shown on the rating list; players choose it, it is not verified.
ALTER TABLE reward_accounts ADD COLUMN public_name TEXT;
CREATE INDEX reward_accounts_rating ON reward_accounts(rated_games, rating);

-- A rated game changes both ratings when it ends. Stakes are optional and are split by expected score: each seat's share of the pot.
ALTER TABLE play_games ADD COLUMN rated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE play_games ADD COLUMN white_stake INTEGER NOT NULL DEFAULT 0;
ALTER TABLE play_games ADD COLUMN black_stake INTEGER NOT NULL DEFAULT 0;
ALTER TABLE play_games ADD COLUMN white_rating INTEGER;   -- ratings when the game started (the creator's when created)
ALTER TABLE play_games ADD COLUMN black_rating INTEGER;
ALTER TABLE play_games ADD COLUMN white_delta REAL;       -- rating change, once the game is settled
ALTER TABLE play_games ADD COLUMN black_delta REAL;
ALTER TABLE play_games ADD COLUMN max_gap INTEGER;        -- the creator's limit on the rating difference; NULL is any
ALTER TABLE play_games ADD COLUMN white_title TEXT;       -- a title the player owned and wore when they sat down
ALTER TABLE play_games ADD COLUMN black_title TEXT;

-- Staked games from 0011 are rated games with equal stakes; their settling continues under the new rules.
UPDATE play_games SET rated = 1, white_stake = stake, black_stake = stake WHERE stake > 0;
DROP INDEX play_games_unsettled;
CREATE INDEX play_games_unsettled ON play_games(settled, status) WHERE rated = 1;

-- One row per account and game: the rating before and after. Makes the rating change happen once, and is the rating history.
CREATE TABLE rating_history (
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  game_id TEXT NOT NULL REFERENCES play_games(id),
  before REAL NOT NULL, after REAL NOT NULL, opponent REAL NOT NULL, score REAL NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (account_id, game_id));
CREATE INDEX rating_history_account ON rating_history(account_id, at);

UPDATE schema_meta SET version = 12;
