# How the fair-play scoring was measured

The scoring in `src/shared/fairplay.ts` asks, for every move, how likely a person with that rating was to find it in that position. The answers are in `src/shared/fairplay-model.ts` and come from the games described here. `docs/OWNER_GUIDE.md`, "Fair play", says how to use it.

**In short**

- Accounts in good standing: 2 of 628 with six games were opened as a case, and none of 88 with twenty games. The coefficients were fitted without the accounts they were tried on; two design choices were not (see "Honest accounts").
- An engine used on every move is found within six games; on half of the moves, two times in three within six games and nine in ten within twenty.
- An engine asked only at the critical moments, about one move in sixteen, is found half the time after twenty games.
- An engine asked now and then, on one move in ten at random, is mostly **not** found.
- A score opens a case for a person to look at. It never closes an account.

## The games

The first 126 MB of the June 2025 file of the [Lichess open database](https://database.lichess.org/) (CC0): 375,017 games that started between 00:00 and 05:28 UTC on 1 June 2025. SHA-256 of the part read: `0bb5b296f7273ef6455319e53084be9cd07ce050c5468808e17858bff1848e21`.

| | |
|---|---|
| Rated blitz and rapid games of about 25 moves or more | 190,718 |
| Accounts with six or more of them | 18,522 |
| Of those, closed by Lichess for breaking its rules, when asked in December 2026 | 384 |
| Sampled: six games each of 383 closed accounts and 675 in good standing, the latter spread evenly over ratings from 800 to 2400 and above | 6,112 games |
| Moves that count (after the first 10 plies, not forced, neither side more than 4 pawns ahead) | 248,769 |
| Second sample, for long histories: 88 other accounts in good standing, about 20 games each | 1,744 games |

Every position was searched by the Stockfish 19 lite build this site ships, at 10,000 nodes with two lines and again at 1,000 nodes. These are the `fairplay` command's defaults, and a report made with anything else is not scored.

No names were kept. The repository has only the totals on this page.

**What the closed accounts can and cannot show.** Lichess closes accounts for many reasons (sandbagging, abuse, more than one account, engine use) and does not publish which. Even an account closed for engine use may have used none in the six games sampled. So these accounts are not "known cheats", and the share of them that the scoring opens is not a detection rate.

## What people find, by rating

| Rating | Plays the engine's first choice | The same, where a short search misses the move | Winning chances lost a move |
|---|---|---|---|
| 800–999 | 31.6% | 18.6% | 8.8 points |
| 1200–1399 | 33.8% | 18.9% | 6.6 |
| 1600–1799 | 35.5% | 19.9% | 5.3 |
| 2000–2199 | 39.1% | 22.6% | 4.5 |
| 2400–2599 | 43.9% | 24.9% | 3.6 |

Rating matters much less than the position. Between the first and last rows the share of engine moves differs by 12 points. Between positions where a short search misses the best move and the next one is nearly as good, and positions where it is obvious and 2 pawns better, it differs by 63: 19% against 82%. A plain "engine match rate" therefore mostly measures which positions a game happened to have. The scoring compares every move with what was expected in that position instead.

Another strong engine (pawnocchio 2.0.1 at 60,000 nodes, 2,680 of the same positions) agreed with Stockfish's first choice 66% of the time, 48% where a short search misses the move. So **an engine user is not expected to match 100%** either: the test compares a player with people on one side and with this figure on the other.

## The model

For a position with rating *r*, gap *g* between the best and second-best move, whether a 1,000-node search already found the best move, the number of legal moves and the score:

- a logistic regression gives the chance that a person plays the engine's first choice;
- a log-linear one gives the winning chances they lose on average;
- a second logistic regression gives the chance that another strong engine plays the first choice.

They are fitted on 198,890 moves by accounts that Lichess had not closed for breaking its rules. The exact coefficients are in `fairplay-model.ts`.

An account is looked at in two ways.

- **Over all moves**, the average of two tests, the first counting double because it tells the two apart better:
  1. *Engine test.* Each move counts for how much more likely an engine is than a person to find it. An obvious move counts for nothing.
  2. *Loss test.* Winning chances lost, against what was expected.
- **Over the critical moves alone**, the engine test again. A critical move is one that 40% or fewer of people with that rating find and that is at least a quarter of a pawn better than the next best: 17.5% of all moves. People find 29% of them, and it hardly varies from one person of a rating to the next. An engine asked only at such moments disappears in the average over all moves, and shows here. An account needs 20 of them.

The score is the more unusual of the two, reduced for having looked twice, and 0 when neither is unusual.

Moves by one person are not independent, and people are better or worse than their rating. Both effects were measured on the same accounts, and enter the spread of each test:

| | Spread within a game, against independent moves | Spread between people of one rating (τ²) | 95% interval of τ² |
|---|---|---|---|
| Engine test | 1.11 | 0.0042 | 0.0009 to 0.0074 |
| Loss test | 0.14 | 0.0170 | 0.0115 to 0.0228 |
| Critical moves | 1.05 | 0 | not measurably above 0 |

The second column matters for people with many games: without it, an honest player who is a little better than their rating would drift towards a case the more they played. The uncertainty of the player's own rating is added on top.

## Honest accounts

The accounts were split in two at random. Each half was scored with figures fitted only on the other half. "Over all moves" is the first of the two views; a perfect scale has mean 0 and deviation 1 there. Accounts with 60 or more counted moves:

| | Accounts | Over all moves: mean | deviation | 95% of scores below | Highest score | Opened |
|---|---|---|---|---|---|---|
| Good standing, first half | 322 | 0.01 | 0.97 | 1.5 | 3.2 | 1 |
| Good standing, second half | 306 | 0.06 | 0.99 | 1.8 | 3.3 | 1 |
| Closed by Lichess (final figures) | 351 | | | 2.9 | 5.2 | 12 |

The scale is built so that 1 honest account in 700 is above 3. Two in 628 fits that, and is also compatible with a rate up to about 1 in 90 (95% confidence). **On a site with 5,000 rated players, expect between a handful and a few dozen honest accounts in the queue.** That is why a person decides.

**What was not independent.** Counting the engine test double, and testing the critical moves alone, were decided after looking at results on these same accounts, the 88 below included. The weight changed little (1 opened case of 628 before, 2 after). Still, expect a new set of players to do slightly worse than these tables.

**Long histories.** A score that grows with the number of games would sooner or later accuse every regular. So the final figures were also tried on 88 other accounts in good standing with about 20 games each, none of them in the first sample:

| Newest games used | Counted moves | Over all moves: mean | deviation | Highest score | Opened |
|---|---|---|---|---|---|
| 5 | 109 | −0.27 | 1.01 | 1.4 | 0 of 79 |
| 10 | 200 | −0.37 | 1.03 | 1.6 | 0 of 88 |
| 20 | 401 | −0.34 | 1.06 | 2.4 | 0 of 88 |

The spread stays at 1 as the games add up. (People who play 20 games in five hours play a little below their rating.) Histories of 50 games, the most the scoring uses, were not available. The test for a sudden change, 10 newest games against the 10 before, has a deviation of 0.94 on the 80 accounts with enough moves, and a highest value of 1.8 against a line of 3.

## Engine use, simulated

No public set of proven cases was used, so engine use was put into honest accounts' games: some of the counted moves were replaced by what pawnocchio did in a position of the same difficulty, its misses included. Those are the same 2,680 pawnocchio moves the engine figure above was fitted on. Share of accounts opened:

| Moves played by the engine | 6 games (628 accounts) | 20 games (88 accounts) | 48 games (made by joining accounts of neighbouring ratings) |
|---|---|---|---|
| every move | 100% | 100% | 100% |
| 1 in 2 | 66% | 93% | 100% |
| 1 in 3 | 22% | 55% | 91% |
| 1 in 5 | 6% | 11% | 30% |
| 1 in 10 | 1% | 0% | 7% |
| every critical moment (1 move in 16) | 14% | 48% | 84% |
| half of the critical moments (1 in 32) | 3% | 7% | 35% |

"Critical moment" here means a move that fewer than 35% of people find and that is at least 0.4 pawns better than the next best, which is narrower than the scoring's own definition, so that the simulation is not made to fit the test.

Someone who uses an engine in some games and not in others is easier to find than this, because one game can open a case by itself.

## Against the scoring it replaced

The earlier rules compared match rates, centipawn loss, runs and think times with other players near the same rating, with weights that had been chosen, not measured. Both were given the same accounts, with the line for each set where 1% of the 628 honest accounts would be opened:

| Moves played by the engine, 6 games | Earlier rules | Now |
|---|---|---|
| 1 in 2 | 77% | 86% |
| 1 in 3 | 37% | 44% |
| 1 in 5 | 11% | 15% |
| 1 in 10 | 4% | 5% |
| every critical moment | 6% | **27%** |
| half of the critical moments | 3% | 8% |

So for an engine used all over the game the gain is small, and for one used at the critical moments it is large. The other gain is in what the number means. The earlier score of an ordinary honest account rose with the number of games (median 1.3 after 10, 2.0 after 20, and one of 88 above its own line of 4.5), so its line meant something else for every player.

At the lines each uses in practice, the earlier rules opened **more** of the accounts with an engine on a third of the moves over 20 games: 54 of 88 against 48. The new line is stricter there, on purpose.

## What is shown but not scored

- **How even the think times are, and whether they follow difficulty.** Both are often named as signs of engine use. Here they did not separate closed accounts from the others (area under the curve 0.45 for both, where 0.5 is a coin toss and more is better). The middle 90% of accounts in good standing: spread 0.72 to 1.33, rank correlation with difficulty −0.07 to 0.31.
- **Long runs of engine moves and near-perfect games.** The scoring already counts the same moves, with their difficulty. Longest run over 20 games, the middle 90%: 3 to 10.

The score itself separates closed accounts from the others only a little (area 0.55), for the reasons given above.

These are on the review page for a person to look at.

## What is not known

- **This site's own players.** Ratings here are not Lichess ratings. The scoring estimates the difference from all accounts' games together (each account counts once, with a limited pull, so a few engine users cannot move it), and falls back on "no difference" while there are few. That correction was tested on made-up data only.
- **Other kinds of game.** Only blitz and rapid were measured. Classical games, where people play better than their blitz rating, may give higher scores. Variants and Chess960 are not analysed.
- **Better moves after leaving the page.** Public games do not say when a player looked away, so this supporting sign was not measured. It does not open a case alone.
- **Whether engine use looks like the simulation.** Pawnocchio stands in for every engine and every way of using one.
- **A careful cheat.** Weak engines, a second-best move now and then, or one question every few games are not found by this.
