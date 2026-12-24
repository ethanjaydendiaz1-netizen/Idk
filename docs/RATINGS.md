# Player ratings

Rated online games between two reward keys use Glicko-2 (Mark Glickman, <http://www.glicko.net/glicko/glicko2.pdf>). The
arithmetic is `src/shared/rating.ts`; `src/api/ratings.ts` stores it, and `settle` in `src/api/play.ts` applies it. These are
ratings of people on this site. They say nothing about engines, and are not comparable with FIDE, Lichess or any other list.

## The rule

| | |
|---|---|
| Start | 1500, deviation 350, volatility 0.06 |
| After each game | both players are updated from where both stood before it; time away counts as 0.2144 rating periods a day |
| Provisional ("?") | while the deviation is above 110, about a dozen games for a new player |
| Deviation | never below 45, so a rating can always follow a player who improves; never above 350 |
| Pools | one rating for ordinary chess at every speed, one for each variant |
| First game in another pool | starts from the most-played pool's rating with a deviation of at least 200, once that one has settled |
| Best rating | counts only while the rating is not provisional, so a title cannot be won by a lucky start |
| Rating list | established ratings first, then provisional ones, 50 for each pool; closed accounts are left out |
| Stakes | each player puts their expected share into the pot; the expected score takes both deviations into account |

A game is settled once. One database transaction takes the game (`play_games.settled_by`), and only if both players still have
the number of games their new ratings were worked out from; the ratings, history, points and stakes are written only by the
run that took it. If another game of either player ended in between, the change is worked out again.

Closing an account for fair play gives back the rating its opponents lost to it, in the pool of each game, once per game.

## Why Glicko-2, and why one rating for every speed

The site used Elo with K 40 for 20 games and K 20 after. Both choices above were measured on games between people, not assumed:

```
node dist/ucrn-train.mjs rating-check --pgn lichess_db_standard_rated_2013-01.pgn.zst
```

plays through every game in order, asks each rule for the expected score before it, and then shows it the result. Everyone
starts unknown to every rule. The first half warms the ratings up and the second half is scored. Data: the January 2013 file of
the Lichess open database (CC0, <https://database.lichess.org/>), 121,332 rated games of 4,922 players, 60,666 scored
(SHA-256 `aa40b3671fa3cf1072eb182892cd90b0e1e003a4a5943492f64b77e7f3fd1635`).

| Rule | Log loss, bits (lower is better) | Brier score | Difference from the old rule, 95% interval |
|---|---|---|---|
| Elo, one rating (the old rule) | 0.9124 | 0.2134 | |
| Elo, one rating for each speed | 0.9169 | 0.2148 | +0.0022 to +0.0067 |
| **Glicko-2, one rating (the site now)** | **0.8923** | **0.2071** | −0.0224 to −0.0179 |
| Glicko-2, one rating for each speed | 0.8989 | 0.2089 | −0.0167 to −0.0102 |
| Ratings printed in the file | 0.8940 | 0.2070 | −0.0221 to −0.0147 |
| Coin toss | 1.0000 | 0.2419 | |

The intervals resample blocks of four hours. The printed ratings are a reference, not a competitor: they knew many players from
before the file starts, but the usual formula applied to them here ignores how sure each one was.

The constants were checked on the first three quarters of the same file (30,333 games scored). A volatility limit (tau) of 0.3 or
0.75, a starting volatility of 0.04 or 0.09, and a lowest deviation of 30 or 60 each changed the loss by 0.0013 or less, and a
starting deviation of 200 to 300 was worse by 0.0005 to 0.0039. The values stayed as they were.

What this does not show:

- The players are Lichess players of 2013. This site's may differ. Run the command on a newer file, or on an export of this
  site's own games once there are enough.
- The file has no variants. Rating each variant apart is a judgement, not a measured result.
- One rating for every speed wins partly because most players in the file have few games, which splitting makes fewer still. A
  site with many games a player could find otherwise.
