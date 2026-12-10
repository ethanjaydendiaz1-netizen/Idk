-- Milestone 16: fair play. The server records what it needs to look for engine use in rated games, and the owner's analysis
-- (dist/ucrn-train.mjs fairplay) adds an engine report for each player of each rated game. Accounts whose play is unlike people
-- of their rating are put up for review; only the administrator closes an account (src/api/fairplay.ts).

-- How long each move took, as the server measured it (milliseconds from the end of the previous move to this one), and what the
-- player's own page reported while they thought (focus lost, input not from a person, automation, the site's engines running).
-- Both are JSON arrays with one entry per move; the page's reports are claims, never proof, and are only ever held against the
-- player who sent them.
ALTER TABLE play_games ADD COLUMN times TEXT NOT NULL DEFAULT '[]';
ALTER TABLE play_games ADD COLUMN signals TEXT NOT NULL DEFAULT '[]';
-- A keyed hash of the network address each seat joined from (rated games only), to notice one person playing both sides.
ALTER TABLE play_games ADD COLUMN white_net TEXT;
ALTER TABLE play_games ADD COLUMN black_net TEXT;
-- The piece finish each player wears for their colour, so both players see it.
ALTER TABLE play_games ADD COLUMN white_look TEXT;
ALTER TABLE play_games ADD COLUMN black_look TEXT;

-- ok: plays rated games. closed: closed for fair play by the administrator; no rated games, off the rating list.
ALTER TABLE reward_accounts ADD COLUMN fair_play TEXT NOT NULL DEFAULT 'ok' CHECK (fair_play IN ('ok','closed'));

-- The ledger gains the two kinds a fair-play closure writes: the points a closed account won in rated games are taken back
-- (fair_play_clawback) and returned to the opponents who lost them (fair_play_refund). Rebuilt as in 0011; rows copied unchanged.
CREATE TABLE reward_ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('patch_passed','upstream_accepted','purchase','game_stake','game_payout','game_refund','fair_play_clawback','fair_play_refund')),
  points INTEGER NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL,
  UNIQUE (account_id, kind, ref));
INSERT INTO reward_ledger_new(id,account_id,kind,points,ref,at) SELECT id,account_id,kind,points,ref,at FROM reward_ledger;
DROP TABLE reward_ledger;
ALTER TABLE reward_ledger_new RENAME TO reward_ledger;

-- One engine report per player per rated game. Counts, not verdicts: the account's assessment is worked out from them.
CREATE TABLE fairplay_reports (
  game_id TEXT NOT NULL REFERENCES play_games(id),
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  rating REAL NOT NULL,                   -- the player's rating when the game started
  engine TEXT NOT NULL,                   -- what analysed it: spec, id name and SHA-256, and the search limits
  moves INTEGER NOT NULL,                 -- the player's moves in the game
  analysed INTEGER NOT NULL,              -- moves that count: not in the opening, not forced, the game not already decided
  matches INTEGER NOT NULL,               -- analysed moves that were the engine's first choice
  hard INTEGER NOT NULL, hard_matches INTEGER NOT NULL, -- the same, on positions where a short search chose differently
  cpl_sum REAL NOT NULL,                  -- centipawns lost over the analysed moves
  accuracy REAL,                          -- 0 to 100, from the change in winning chances
  time_cv REAL, time_corr REAL,           -- think time: spread (sd / mean), and rank correlation with how hard the position was
  blurred INTEGER NOT NULL DEFAULT 0, blurred_matches INTEGER NOT NULL DEFAULT 0, -- analysed moves made after the page lost focus
  flags TEXT NOT NULL DEFAULT '{}',       -- counts of page reports: untrusted input, automation, the site's engines, foreign elements, none sent
  per_move TEXT NOT NULL DEFAULT '[]',    -- [ply, played, best, cpl, hard, ms] for each analysed move, for the reviewer
  created_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, account_id));
CREATE INDEX fairplay_reports_account ON fairplay_reports(account_id, created_at);

-- An account's assessment, kept up to date as reports arrive. open: waiting for the administrator. cleared and closed: decided.
CREATE TABLE fairplay_cases (
  account_id TEXT PRIMARY KEY REFERENCES reward_accounts(id),
  status TEXT NOT NULL CHECK (status IN ('watch','open','cleared','closed')),
  score REAL NOT NULL,                    -- the combined evidence (see src/shared/fairplay.ts)
  cleared_score REAL,                     -- the score when it was last cleared; it reopens only well above this
  reasons TEXT NOT NULL DEFAULT '[]',
  evidence TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL, decided_at INTEGER, decided_by TEXT, note TEXT);
CREATE INDEX fairplay_cases_status ON fairplay_cases(status, score);

-- Ratings given back to the opponents of a closed account, once per opponent and game.
CREATE TABLE fairplay_adjustments (
  account_id TEXT NOT NULL REFERENCES reward_accounts(id),
  game_id TEXT NOT NULL REFERENCES play_games(id),
  rating REAL NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (account_id, game_id));

UPDATE schema_meta SET version = 13;
