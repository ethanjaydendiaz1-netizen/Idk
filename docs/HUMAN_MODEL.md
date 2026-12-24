# The practice partner

The practice partner on the Play page chooses moves the way people of a given rating do, from 600 to 2400. This page says how it works, what was measured, and what it does not do.

**Its rating says whose choices it copies. It is not a measured playing strength**, and the site does not say that it is.

## How it chooses

1. Stockfish 19 Lite, in the player's browser, scores every legal move twice: once with 30,000 positions for the whole set, and once looking only two half-moves ahead. The first says what is good. The second says what looks good at a glance.
2. Each move becomes 35 numbers (`src/shared/human.ts`): how much winning chance it gives away by each search, whether it takes something, gives check, castles, goes backwards, leaves a piece hanging, answers near the last move, and so on.
3. A conditional logit turns these into a chance for every move. Each number has a weight, and each weight changes with the rating (`src/shared/human-model.ts`).
4. The partner draws one move by those chances.

So it finds what people at that level find, misses what they miss, and does not play the same game twice. Nothing is sent to the server.

It needs the browser build it was measured with (Stockfish 19 Lite, single thread), so it appears once the owner has approved that build. It plays ordinary chess only.

## What it was fitted to

Rated blitz and rapid games on Lichess that started between 00:00 and 05:28 UTC on 1 June 2025, from the [open database](https://database.lichess.org/) (public domain, CC0): the first 122 MB of that month's file, 374,308 games, SHA-256 `0bb5b296f7273ef6455319e53084be9cd07ce050c5468808e17858bff1848e21`. For every 200 rating points from 600 to 2600, up to 2,400 players were sampled, with one position from one game of each. 379 of these had no real choice or too few moves. That leaves **21,749 moves by 21,345 players** (a player whose rating crossed one of those lines can appear twice). Accounts that Lichess has closed since were not removed.

To repeat it (the first command three times with `--part 1/3`, `2/3` and `3/3` to use three cores):

```sh
node dist/ucrn-train.mjs human-moves --pgn 2025-06-head.pgn.zst --out moves.jsonl
node dist/ucrn-train.mjs human-fit --data moves.jsonl --out src/shared/human-model.ts
```

The sampled moves are not in the repository. The file holds positions and ratings, with players' names replaced by a hash.

## How well it predicts people

Every figure here is for players the fit had not seen: the players were split into four groups, and each group was predicted by a fit to the other three.

- Its first guess is the move played **41.0%** of the time. The engine's own first choice is the move played 36.9% of the time.
- The move played is among its first three guesses 68.5% of the time.
- Log loss 2.022, against 3.307 for guessing among the legal moves.

"Loss" is the winning chance given away by a move, in points out of 100. A blunder here gives away more than 20.

| Rating | Moves | Loss, people | Loss, model | Best move, people | Best move, model | Blunders, people | Blunders, model | First guess right |
|---|---|---|---|---|---|---|---|---|
| 600 to 799 | 2,265 | 5.7 | 5.6 | 32.0% | 31.3% | 8.0% | 7.5% | 36.8% |
| 800 to 999 | 2,334 | 5.2 | 5.3 | 33.6% | 33.8% | 6.9% | 6.8% | 39.2% |
| 1000 to 1199 | 2,354 | 4.7 | 5.0 | 34.2% | 34.5% | 5.3% | 6.0% | 39.2% |
| 1200 to 1399 | 2,356 | 4.5 | 4.3 | 35.0% | 35.3% | 5.3% | 4.7% | 40.2% |
| 1400 to 1599 | 2,366 | 3.9 | 3.7 | 36.3% | 37.2% | 3.9% | 3.7% | 40.3% |
| 1600 to 1799 | 2,363 | 3.5 | 3.5 | 37.9% | 37.2% | 2.8% | 3.2% | 40.3% |
| 1800 to 1999 | 2,376 | 3.2 | 3.1 | 39.7% | 39.3% | 2.8% | 2.6% | 43.4% |
| 2000 to 2199 | 2,382 | 2.9 | 2.9 | 39.4% | 39.9% | 2.2% | 2.1% | 42.6% |
| 2200 to 2399 | 2,385 | 2.6 | 2.7 | 42.4% | 42.3% | 2.2% | 1.9% | 45.0% |
| 2400 to 2599 | 568 | 2.1 | 2.3 | 44.0% | 42.9% | 1.8% | 1.4% | 48.9% |

How often moves were played, by the chance the model gave them:

| Chance given | Played | Moves |
|---|---|---|
| 0.3% | 0.2% | 374,244 |
| 1.8% | 1.5% | 159,925 |
| 5.3% | 5.8% | 90,999 |
| 13.9% | 17.4% | 23,028 |
| 27.8% | 30.1% | 12,826 |
| 48.7% | 44.4% | 4,370 |
| 69.3% | 56.5% | 2,385 |
| 91.7% | 78.6% | 2,707 |

It is too sure of itself when a move looks obvious: people miss those moves more often than it says. A version with occasional lapses was tried on an earlier sample and barely helped (log loss 1.990 against 1.993), so the simpler model was kept.

The features were chosen while looking at these held-out figures on an earlier sample of 22,434 moves from the same file, so the figures above may be slightly flattering.

## Do higher settings beat lower ones?

Each pair played 42 games, half with each colour, from the ordinary starting position. A game that reached 300 half-moves was called a draw.

| Settings | Games | Score of the higher | Margin (95%) | Half-moves, median |
|---|---|---|---|---|
| 1000 against 600 | 42 | 74% | ±10 | 151 |
| 1400 against 1000 | 42 | 70% | ±13 | 119 |
| 1800 against 1400 | 42 | 68% | ±13 | 126 |
| 2200 against 1800 | 42 | 65% | ±14 | 113 |

The higher setting scored more in every pair. The gaps are smaller than between people: by the usual rating formula, someone rated 400 points higher should score 91%. A likely reason, not tested, is that every move is drawn separately: a strong setting now and then plays a move that a strong player would not, and those moves decide games.

## Limits

- It has no memory and no plans, and it does not know the time on a clock.
- Games run long, as the table shows. The partner does not resign, and in the games above it often took many moves to finish a won endgame.
- It has no opening book. Its first moves are drawn like any others.
- Lichess ratings are not the ratings of this site, FIDE or other sites.
- Ratings above 2400 and below 600 are not offered, because there were too few games to measure them.
