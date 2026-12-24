# The UCRN Student's network

`model.json` is the evaluation the site's own engine, the UCRN Student, uses in the browser (Play, Analyse, Review when no Stockfish build is approved). It was trained for this site with the pipeline in `src/train/`; nothing in it was copied from another engine's network.

| | |
|---|---|
| Name | `m-525d1ef923fd` |
| SHA-256 | `525d1ef923fd584704f33f80254a52bf6cd250121b6a2be319b99359c039e959` |
| Format | `ucrn-eval-1`, kind `nnue`: 768 inputs for each side, one shared layer of 64 units, 4 output layers chosen by the number of pieces, and a piece-square shortcut |
| Weights | 50,116 |
| Licence | AGPL-3.0-or-later, like the rest of the site's code |

`tests/student-model.test.ts` checks the hash. The command-line engine (`mini`) still starts from plain material values; `mini:engines/student/model.json` plays with this network.

## What it was trained on

Two datasets, joined (2,261,711 positions for training, 47,295 for validation, 46,928 for testing; the split is by position group, so no test position was trained on):

1. **`5cd20b196f05…`**, 1,973,646 training positions made with `import-evals` from the first 300 MiB of the Lichess evaluation database (`lichess_db_eval.jsonl.zst`, file dated 2026-12-02, [CC0](https://database.lichess.org/)). SHA-256 of the part read: `88ab3ee1040065371917e18af2aa5ad434bfaf5538fab024d4f796e5ca584df3`. Kept: depth 20 or more, not in check, the best move quiet, within 2,000 centipawns.
2. **`4a3dc9bfd85b…`**, 288,065 training positions made with `visited`: positions sampled from 12,537 searches by the previous network (`m-d64a011aeb50`, trained on the first dataset alone), each scored by the Stockfish 19 lite build this site ships at 1,000 nodes.

## How it was trained

```
node dist/ucrn-train.mjs train --data full,visited1 --model nnue --hidden 64 --epochs 14 --seed 1 …
```

One CPU core, 371 seconds, 14 epochs; the 13th was the best on the validation split and is the one kept. Test loss (mean squared error in expected score): 0.0222, against 0.0449 for material values and 0.0592 for always saying 0.5. Loss is not strength; the games below are.

## How strong it is

Games were played in pairs, each random opening from both sides, against the same search with another evaluation. Elo differences are between these two at this limit, with 95% intervals from the pairs. They are not a rating on any scale people use.

| Against | Limit | Games | Score | Elo |
|---|---|---|---|---|
| material values (what the site used before) | 5,000 nodes | 240 | 66.2% | +117 [+78, +159] |
| tapered piece-square tables, `m-99c26dc9c1ef` | 5,000 nodes | 240 | 53.7% | +26 [−9, +62] |
| the same network trained on dataset 1 alone, `m-d64a011aeb50` | 5,000 nodes | 240 | 55.6% | +39 [+4, +75] |
| material values | 100 ms | 120 | 60.4% | +73 [+25, +125] |
| tapered piece-square tables | 100 ms | 120 | 47.1% | −20 [−73, +32] |

The network takes longer to work out than the tables: 420,000 to 580,000 nodes a second against 720,000 to 1,130,000 for material values, on the four positions timed. At equal time that cancels its lead over the tables, so it is not shown to be better than them there. It is better than material values at both limits, and it replaced those.

`docs/research/LOG.md` has the full record, including the larger network that did worse.
