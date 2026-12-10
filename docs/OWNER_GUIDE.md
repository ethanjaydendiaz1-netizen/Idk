# Owner guide: patches, floods and the Play page

This guide is for the person who runs this site. It covers three things: what to do when a fork's change passes the test, what to do when too many changes arrive at once, and what the Play page needs from you.

## First, three corrections

**A passed change is not sent to you.** Nothing is emailed or forwarded when a change passes. The proposal's status becomes `passed` on the Contribute page. Its author then sees a button that opens a pull request on the official Stockfish repository. The author opens the pull request, not you, and the Stockfish maintainers review it, not you.

**Our test is not fishtest.** Fishtest is the Stockfish project's own testing service, with thousands of machines. Our test is a smaller, separate SPRT match played by desktop workers that you or your volunteers run. Passing here is evidence that is worth a pull request. It is not a promise that Stockfish will accept the change. The Stockfish maintainers usually ask for their own fishtest run.

**"5 per minute" is per IP address, and it is only one of several limits.** It is also best-effort: each Cloudflare isolate counts separately, so the real total can be higher. The other limits, below, are firm because they are counted in the database.

## How a change gets from a fork to Stockfish

1. You set the **main line** on the Contribute page: an official Stockfish commit and its bench.
2. A contributor forks `official-stockfish/Stockfish`, edits files under `src/`, pushes a commit with `Bench: N` in its message, and submits the commit on the Contribute page.
3. **The first change from a fork owner waits for a reviewer.** You are a reviewer when you are signed in as administrator. You can also give reviewer tokens to people you trust: go to Settings, then Reviewers. A reviewer reads the diff on GitHub and either approves it, which trusts that owner from then on, or rejects it.
4. Changes from trusted owners are tested at once. Only desktop workers started with `--community-patches` play the test. They build both commits in a sandbox and refuse diffs that touch anything except `src/*.cpp` and `src/*.h`.
5. The test has two stages: an SPRT at 250 ms a move, then a confirmation at 4× that time. Both must accept the change.
6. **When a change passes:** you do not need to do anything. The author opens a pull request upstream and links it on the proposal. The server checks the pull request on GitHub. When it is merged, the server does three things:
   - marks the proposal accepted,
   - gives the author reward points,
   - moves the main line to the merge commit.

   If it is closed without merging, the proposal is marked declined.

### What you may want to do after a pass

- **Optionally, read the diff** before the author opens the pull request. A pass shows that the change won games. It does not show that the code is clean.
- **The upstream is not on GitHub:** automatic checking works only for GitHub pull requests. When the change is accepted upstream, a reviewer records it by hand with the Accept button.
- **Set `GITHUB_TOKEN`** as a Worker secret. Without it, the GitHub checks share GitHub's low anonymous rate limit.
- **Keep enough desktop workers running.** Each worker may play at most `maxWorkerShare` of a stage's games, so one stage needs at least three workers by default.

## The limits that stop a flood

| Limit | Default | Where it is counted | Answer when hit |
|---|---|---|---|
| Submissions per IP address | 5 a minute | each isolate's memory (best effort) | 429 `rate_limited` |
| Proposals waiting for review, site-wide | 300 | database | 503 `queue_full` |
| Open proposals per fork owner (waiting or under test) | 3 (`perOwnerOpen`) | database | 429 `owner_busy` |
| The same commit from the same fork | refused while not rejected, failed or declined | database | 409 `duplicate` |
| All new submissions | off (`paused: false`) | `PATCH_POLICY` | 503 `submissions_paused` |
| Games one worker may play in a stage | 34% of the games (`maxWorkerShare`), and at least 8 | database, at claim time | the worker gets other work |

**Untrusted owners cost nothing to run.** A flood of first-time submissions only fills the review queue. Nothing is built or played until a reviewer approves the change.

### `PATCH_POLICY`

`PATCH_POLICY` is a JSON value in the Worker's variables. You set it in `wrangler.jsonc` under `vars`, or in the Cloudflare dashboard under Settings, then Variables. Every field is optional. A missing field uses its default. An unknown field or an invalid value makes the patch routes answer with 500 `bad_policy`; fix the JSON to clear it.

```json
{
  "movetimeMs": 250, "games": 2000, "elo0": 0, "elo1": 5,
  "alpha": 0.025, "beta": 0.05, "confirmFactor": 4,
  "maxWorkerShare": 0.34, "perOwnerOpen": 3, "paused": false,
  "randomPlies": 2, "positions": []
}
```

- **`alpha` and `beta`:** the error rates of each stage.
  - `alpha` is the chance of passing a change that does not help. It is 0.025 by default, half of fishtest's usual 0.05. Two stages must both pass, so a change with no gain passes about once in 1,600 tries.
  - `beta` is the chance of failing a change that does help.
- **`elo0` and `elo1`:** the SPRT bounds. Raise `elo1` to accept only bigger gains.
- **`maxWorkerShare`:** the most any one worker may play of a stage's games. This stops one computer from deciding a test alone. It does not stop one person from starting many workers; see the Sybil note in `docs/SECURITY_MODEL.md`.
- **`paused`:** while true, new submissions are refused. Tests already running carry on.

## Flood playbook

You are getting a burst of submissions, for example dozens a minute from many addresses.

1. **Pause submissions.** Set `"paused": true` in `PATCH_POLICY` and deploy. New submissions get a clear "paused" message. Nothing already submitted is lost.
2. **Look at the queue** on the Contribute page.
   - Junk from one fork: reject it, and do not trust that owner.
   - A trusted owner who is misbehaving: revoke the trust. Use Settings, then "Trusted fork owners", or `POST /api/trusted-owners/revoke`. Their future changes wait for review again.
3. **If a reviewer token leaked,** revoke that reviewer in Settings. The token stops working at once.
4. **For a sustained attack from many addresses,** add a Cloudflare rate-limiting rule on `POST /api/proposals`, for example 10 requests a minute per IP. Cloudflare enforces it before the Worker runs. It is firmer than our own per-isolate counter.
5. **Lower `perOwnerOpen`** to 1 if one person is cycling through many forks. Remember that each GitHub account is a separate owner.
6. **Unpause** when the queue is under control.

You do not need to delete anything. Rejected and failed proposals stay as a record.

## The Play page

- **Against the computer and computer vs computer** run entirely in the visitor's browser. Nothing is stored.
  - Opponents: the built-in Variant bot (every mode, weak to medium strength) and the UCRN Student (standard chess only).
  - Stockfish appears once you have approved a Stockfish browser build on the Engines page. It plays standard chess and Chess960.
  - Leela appears when its network file is installed (see the README). It plays standard chess only.
- **Online games** are stored in the `play_games` table. They are anonymous: each player's browser keeps a secret seat key.
  - Open games nobody joins are withdrawn after 2 hours.
  - Games nobody touches for a day end as abandoned.
  - At most 200 games can wait in the lobby at once.
  - The usual abuse answer is a Cloudflare rate-limiting rule on `POST /api/play/games`.
- **Real textures and more piece sets.** Run `scripts/fetch-assets.mjs` on your own computer (see the README), commit what it writes, and deploy. Each texture or set becomes a shop item. Before you charge money for anything on the site, read Poly Haven's terms: the textures are CC0, but the API terms are theirs. Keep the "from Poly Haven" credit.
- **3D piece sets.** Download a model whose licence allows it (CC0, CC BY, CC BY-SA; never NC, ND or store licences) as a `.glb`, run `node scripts/add-model.mjs <file> --id … --name … --author … --license … --license-url … --source …`, check it on the Play page, commit `assets/models/`, and deploy. The README explains how to fix piece names and orientation.
- **The cinematic intros** are drawn live in the browser. Visitors can skip them or switch them off. People who ask their system for reduced motion get a still title card instead.

## Ranks and prices

Ranks, discounts and earned items are in `src/shared/rewards.ts` (`RANKS` and the items with `unlock`).
- You can change thresholds or discounts at any time. Ranks are worked out from points when they are asked for, so nothing in the database needs changing.
- Never rename an item id: owned items are stored by id. The piece finishes keep their old `mod-finish-*` ids although they are now their own kind (`finish`).
- Points for engine changes are `PATCH_PASSED_POINTS` (2,500) and `UPSTREAM_ACCEPTED_POINTS` (15,000). Changing them affects only awards made afterwards.
- Rated online games (stakes of 10–100 points) only move points between players and never count toward rank. Each player stakes their expected share of the pot, so the favourite risks more to win less. If you want stakes off, take the stake choice out of the Play page and refuse `stake` > 0 in `playCreateInput` and `playQuickInput`; games already staked still settle.
- The Elo settings are in `src/shared/rating.ts`: start 1500, K 40 for the first 20 rated games and 20 after, floor 100, quick-match window 150 (default) and 600 (most). Changing K affects only games settled afterwards; past ratings are not recomputed.
- Titles and features are items like any other (`kind: 'title'` and `'feature'`). The rating titles (Club Player to Site Grandmaster) unlock from `peak_rating`, so a player keeps them after a bad run. They are not FIDE titles, and their descriptions say so: keep it that way.
- Feature prices: Rating history 2,500, Board designer 4,000, Grandmaster computer 6,000. Bought titles cost 2,000–8,000; the two prestige titles cost 25,000 and 60,000, so they mean something. For scale: a passed engine change pays 2,500 and an upstream merge 15,000.
- Names on the rating list are chosen by the players and not checked. If one is abusive, set `public_name` to NULL for that account; it is set again the next time they play a rated game.
- Never turn an earned item into a sold one or back. Accounts that already own it keep it either way, but the rule you announced would change.
- If you raise a threshold, some people's rank drops. Tell them first.

