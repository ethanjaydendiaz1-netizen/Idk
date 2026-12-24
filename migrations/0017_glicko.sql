-- Glicko-2 ratings (src/shared/rating.ts): each rating has a deviation (how unsure it is) and a volatility, ordinary chess has one
-- rating at every speed, and each variant its own.
CREATE TABLE player_ratings (
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  pool TEXT NOT NULL,                     -- 'chess', or the variant
  rating REAL NOT NULL, deviation REAL NOT NULL, volatility REAL NOT NULL,
  peak REAL,                              -- the best rating held while it was established; NULL until then
  games INTEGER NOT NULL DEFAULT 0, last_at INTEGER,
  PRIMARY KEY (account_id, pool));
CREATE INDEX player_ratings_list ON player_ratings(pool, rating);

-- Ratings from before carry over: an account's rating becomes its rating in every pool it has played, with a deviation that falls
-- with the number of games (what Glicko-2 gives after about that many games against equal opponents).
INSERT INTO player_ratings(account_id, pool, rating, deviation, volatility, peak, games, last_at)
  SELECT a.id, CASE g.variant WHEN 'standard' THEN 'chess' ELSE g.variant END, a.rating,
    CASE WHEN COUNT(*) >= 40 THEN 65 WHEN COUNT(*) >= 20 THEN 85 WHEN COUNT(*) >= 12 THEN 108 WHEN COUNT(*) >= 5 THEN 150 ELSE 230 END, 0.06,
    CASE WHEN COUNT(*) >= 12 THEN a.peak_rating END, COUNT(*), MAX(h.at)
  FROM rating_history h JOIN reward_accounts a ON a.id = h.account_id JOIN play_games g ON g.id = h.game_id GROUP BY a.id, CASE g.variant WHEN 'standard' THEN 'chess' ELSE g.variant END;

-- reward_accounts.rating, peak_rating and rated_games stay, as the account's rating in its most-played pool, its best established
-- rating in any pool, and its rated games in all.
ALTER TABLE play_games ADD COLUMN white_deviation REAL;
ALTER TABLE play_games ADD COLUMN black_deviation REAL;
-- Which run settled a game: everything a settlement writes is written only by the run that took the game.
ALTER TABLE play_games ADD COLUMN settled_by TEXT;
ALTER TABLE rating_history ADD COLUMN pool TEXT;
ALTER TABLE rating_history ADD COLUMN deviation REAL;      -- after the game
UPDATE rating_history SET pool = (SELECT CASE g.variant WHEN 'standard' THEN 'chess' ELSE g.variant END FROM play_games g WHERE g.id = game_id);

UPDATE schema_meta SET version = 17;
