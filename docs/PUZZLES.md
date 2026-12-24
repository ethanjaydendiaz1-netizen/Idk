# Puzzles

The Puzzles page has 19,464 puzzles in five kinds: rated ones near your level, one for everyone each day, practice by theme, and two runs (Climb: each harder than the last, one mistake ends it; Three minutes: as many as you can, three mistakes end it).

## Where they come from

All of them are from the [Lichess puzzle database](https://database.lichess.org/#puzzles), which is in the public domain (CC0). Lichess made them from positions in real games and rated each one by who solved it. They were not made by this site. A solved puzzle links to its page at Lichess, and Help credits the source. The licence does not require either.

They are files of this site (`assets/puzzles`, served from `/puzzles/`), one for each 100 rating points, about 39 KB each once compressed. A visitor's browser loads only the ones near their level and never contacts Lichess.

## How they were chosen

```sh
node dist/ucrn-train.mjs puzzles --file lichess_db_puzzle.csv.zst --out DIR
```

The database had 6,217,718 puzzles when it was downloaded on 24 December 2026. `assets/puzzles/manifest.json` records the SHA-256 of that file, the settings, how many were left out and why, and the SHA-256 of every file made. The build stops if a file does not match it.

| Left out because | Puzzles |
|---|---|
| Their rating is unsure (deviation above 85) | 1,702,303 |
| Fewer than 88 in 100 solvers liked them, on balance (Lichess's popularity figure) | 1,413,926 |
| They were played fewer than 800 times | 1,188,730 |
| Rated below 500, or 2800 and above | 127,562 |
| Longer than six moves for the solver | 2,659 |
| Good enough, but more than needed | 1,763,074 |

From the rest, each 100 rating points got up to 900: first at least 14 of every theme, where the database has them, then others at random. No two come from the same game. Every puzzle chosen was played through: its moves are legal, it ends on the solver's move, and one that promises mate ends in mate. The lowest and highest groups are smaller (236 at 500, 328 at 2700).

## Rules

- The stored move is right, and so is any other move that gives mate at once.
- A wrong move, a hint or the solution makes the puzzle count as missed. It can still be finished.
- The rating is Glicko-2, the same method as for games, with each puzzle as an opponent. It starts at 1500. Only the rated puzzles change it.
- Puzzle ratings follow Lichess's scale for puzzles. They say nothing about a playing rating here or anywhere else.
- The puzzle of the day is worked out from the date (UTC), so everyone gets the same one without the server being asked. It comes from the 1400 group, and none is repeated for 900 days.

## What is kept, and what is not

The rating, history, days in a row, best runs and results by theme are kept in the visitor's own browser. Nothing is sent to the server. Clearing the browser loses them, and they do not move to another device.

Because the solutions are in the files the browser downloads, anyone who looks can read them. That is why puzzles earn no points and there is no public ranking.
