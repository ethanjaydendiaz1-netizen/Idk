# Owner guide: patches, floods and the Play page

This guide is for the person who runs this site. To put it online, start with [CLOUDFLARE_UPLOAD.md](CLOUDFLARE_UPLOAD.md). This guide covers three things: what to do when a fork's change passes the test, what to do when too many changes arrive at once, and what the Play page needs from you.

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

- **Against the computer and computer vs computer** run entirely in the visitor's browser. Games against the computer are kept in that browser, so an unfinished one can be carried on. The server stores nothing.
  - The practice partner, which plays like a person of a chosen rating, appears with the single-thread Stockfish 19 build. Approve that build first: it is the friendliest opponent for new visitors ([HUMAN_MODEL.md](HUMAN_MODEL.md)).
  - Opponents: the built-in Variant bot (every mode, weak to medium strength) and the UCRN Student (standard chess only).
  - Stockfish appears once you have approved a Stockfish browser build on the Engines page. It plays standard chess and Chess960. The multi-threaded build searches with up to four threads here.
  - Every engine’s card on the Engines page has a Play button that opens this page with it chosen. A mode the chosen opponent does not play switches to one that does.
  - Leela appears when its network file is installed (see the README). It plays standard chess only.
- **Online games** are stored in the `play_games` table. They are anonymous: each player's browser keeps a secret seat key.
  - Open games nobody joins are withdrawn after 2 hours.
  - Games nobody touches for a day end as abandoned.
  - At most 200 games can wait in the lobby at once.
  - The usual abuse answer is a Cloudflare rate-limiting rule on `POST /api/play/games`.
- **Real textures and more piece sets.** Run `scripts/fetch-assets.mjs` on your own computer (see the README), commit what it writes, and deploy. Each texture or set becomes a shop item. Before you charge money for anything on the site, read Poly Haven's terms: the textures are CC0, but the API terms are theirs. Keep the "from Poly Haven" credit.
- **3D piece sets.** Download a model whose licence allows it (CC0, CC BY, CC BY-SA; never NC, ND or store licences) as a `.glb`, run `node scripts/add-model.mjs <file> --id … --name … --author … --license … --license-url … --source …`, check it on the Play page, commit `assets/models/`, and deploy. The README explains how to fix piece names and orientation.

## Ranks and prices

Ranks, discounts and earned items are in `src/shared/rewards.ts` (`RANKS` and the items with `unlock`).
- You can change thresholds or discounts at any time. Ranks are worked out from points when they are asked for, so nothing in the database needs changing.
- Never rename an item id: owned items are stored by id. The piece finishes keep their old `mod-finish-*` ids although they are now their own kind (`finish`).
- Points for engine changes are `PATCH_PASSED_POINTS` (2,500) and `UPSTREAM_ACCEPTED_POINTS` (15,000). Changing them affects only awards made afterwards.
- Rated online games (stakes of 10–100 points) only move points between players and never count toward rank. Each player stakes their expected share of the pot, so the favourite risks more to win less. If you want stakes off, take the stake choice out of the Play page and refuse `stake` > 0 in `playCreateInput` and `playQuickInput`; games already staked still settle.
- The rating settings are in `src/shared/rating.ts` (Glicko-2; `docs/RATINGS.md` explains each and how it was checked). The quick-match window is 150 (default) and 600 (most). A change affects only games settled afterwards; past ratings are not recomputed. Before changing one, run `node dist/ucrn-train.mjs rating-check --pgn FILE` on real games and see whether it predicts them better.
- Titles and features are items like any other (`kind: 'title'` and `'feature'`). The rating titles (Club Player to Site Grandmaster) unlock from `peak_rating`, so a player keeps them after a bad run. They are not FIDE titles, and their descriptions say so: keep it that way.
- Feature prices: Rating history 2,500, Board designer 4,000, Grandmaster computer 6,000. Bought titles cost 2,000–8,000; the two prestige titles cost 25,000 and 60,000, so they mean something. For scale: a passed engine change pays 2,500 and an upstream merge 15,000.
- Names on the rating list are chosen by the players and not checked. If one is abusive, set `public_name` to NULL for that account; it is set again the next time they play a rated game.
- Never turn an earned item into a sold one or back. Accounts that already own it keep it either way, but the rule you announced would change.
- If you raise a threshold, some people's rank drops. Tell them first.


## Points without engine work, and selling perks for money

**Points for playing.** A finished rated game of at least 20 plies, in which each player took at least 20 seconds over their moves in total (the server's own move clock), gives each player 20 points (`activity_game`), win or lose, at most 5 such games a UTC day, once a day per opponent, only when the two players' network hashes differ, and never to an account closed for fair play. One-off **milestones** pay for 1, 10, 50 and 200 such games and for 100, 1,000 and 10,000 accepted analysis results. Both count toward rank. The numbers are `ACTIVITY` and `MILESTONES` in `src/shared/rewards.ts`; changing them affects only later awards. Someone with several accounts on several networks can still farm about 100 points a day per account; the caps limit that, they do not stop it. Closing an account for fair play takes back the points it earned by playing and its games milestones; contribution points and bought items are kept.

**What stays free.** Playing (all modes, rated games, stakes), standard game review (2 threads, 64 MB), the eval bar where allowed, Analyse and contributing. Perks (Deep review, mistake trainer, coach, accuracy report, opening explorer, rating history, board designer, Grandmaster bot, premoves) and looks are bought with points or, if you turn it on, money.

**Selling items for money (off by default, experimental).** Payments use Stripe Checkout. It has not been run against Stripe itself yet. To run the checkout tests against Stripe test mode, set `STRIPE_TEST_SECRET_KEY=sk_test_…` and run `npx vitest run tests/pay.test.ts` and `node tests/e2e-pay.mjs`; then do a test-mode purchase and refund on your site before going live.
1. In Stripe, create a webhook endpoint at `https://YOUR-SITE/api/pay/webhook` for the events `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `charge.refunded`.
2. `wrangler secret put STRIPE_SECRET_KEY` (a restricted key that can create Checkout Sessions is enough) and `wrangler secret put STRIPE_WEBHOOK_SECRET` (the endpoint's `whsec_…`). Payments are on only when both are set. Use test keys first.
3. Optional vars: `PAID_CURRENCY` (three letters, default `usd`) and `PAID_PRICES`, JSON of item id to price in the smallest unit, e.g. `{"feature-deep-review":499}`. It replaces the default list (`PAID_DEFAULT_PRICES`). Prices must be whole numbers from 50 to 100000; anything else, any earned item and `feature-premove` are dropped.

Rules the code keeps: money buys an item, never points (points can be staked on rated games; bought points would turn stakes into betting with money). Premoves are never sold, because they change how a rated game is played. Earned titles and looks are never sold. An item is given only when Stripe's signed event says the checkout was paid, with the amount, currency and account matching the row made at checkout; a full refund takes it back unless the player also bought it with points. Pressing Pay twice reopens the same checkout for 30 minutes instead of starting a second one, and if a player still manages to pay twice for one item, the second payment is refunded automatically through Stripe (check the Stripe dashboard if the answer says the refund failed). Before you sell anything: you are the merchant, so taxes, consumer law (refund rights, the right of withdrawal for digital content in the EU and UK), terms of sale and a privacy notice are yours to sort out. The site keeps no card data; Stripe has it. If you turn payments off, people keep what they bought.

## Fair play: how cheating is detected, and what a page can and cannot stop

**What the site does during a rated game.** The site's own engines (the computer opponent, the Analyse page, the engine-vs-engine tab) refuse to start in any tab of that browser while a rated game is in progress, and a running one stops. The page reports, with each move: how long the tab was hidden or unfocused, whether the input came from a real user event, whether scripts, frames or foreign elements were added to the board, and whether the browser says it is automated. **None of this can stop an engine on a second device, or a determined person who edits the page.** That is why the server never trusts the page: the reports can only make their own player look worse, and the decision comes from the moves themselves.

**What the server records.** Its own think time for every move (not the clock the page shows), the page report, and a keyed hash of each rated player's network (not the address).

**Analysis (your machine).** Run

```
UCRN_ADMIN_SECRET=… node dist/ucrn-train.mjs fairplay --server https://your-site
```

Add `--dry-run` to see what would be sent. For every finished rated game, the Stockfish build this site ships searches each position after the first 10 plies twice: 10,000 nodes with its two best lines, and 1,000 nodes. For each player it uploads, move by move, what was played, what the engine preferred, what the difference cost, and how hard the position was. Forced moves and decided positions (more than 4 pawns ahead or behind) are left out. A game takes a few seconds. Use the default engine and search sizes: the scoring was measured with them, so a report made with others is stored and shown but not scored.

**Scoring.** The question asked of every move is how likely a person with that rating was to find it *in that position*. An obvious recapture says nothing; a quiet move that few people find says a lot. The answers come from real games ([FAIR_PLAY.md](FAIR_PLAY.md) has the source, the method, every figure and the limits). Two tests add the moves up: how often the player found the engine's move, with moves that tell engines from people counting for more, and how much winning chance their other moves gave away. The same is done for the critical moves alone, the ones few people find and that clearly matter, because an engine asked only then hardly shows in the average. The score is the more unusual of the two. Nothing unusual is 0, most honest accounts are below 1.6, and the scale is built so that about one in 700 is above 3. It allows for how sure the site is of the player's rating.

A case opens when an account has 60 or more scored moves and

- the score is 3 or more; or
- the score is 2.5 or more and something else points the same way: play that suddenly became more like an engine's, better moves after leaving the page, or a modified page on three moves or more.

It also opens when one game stands out by 3 or more after allowing for how many were played, when a page reports automation, or when it reports three moves or more made by a script. Two different opponents reporting a player within 90 days opens one too. Repeated lopsided results against one account (5 or more games in 30 days, scoring 80% or more, or 20% or less) or from the same network open a case for possible rating or points manipulation. The player's own results are shown to you but never count towards the score, and neither do think times, long runs of engine moves or near-perfect games: on real accounts they did not tell closed accounts from others.

**What this can and cannot find.** In simulations on real games it found an engine used on every move within six games, on half of the moves nine times in ten within twenty, and at every critical moment about half the time within twenty. **It mostly does not find someone who asks an engine now and then**, and an engine on a phone is invisible to the page. Read [FAIR_PLAY.md](FAIR_PLAY.md) before relying on a score.

**Reviewing.** Settings → Fair play review (signed in). Each case gives the reasons in words, the score, a bar for every game, and what else was seen. **Inspect** shows one game move by move: the move played, the engine's choice, the share of people with that rating who would find it, what it cost, the server's think time, time away from the page, and why the move is marked. "Marked moves only" filters the table.

- **Clear** keeps the account and only reopens the case if the score grows clearly (+1.5).
- **Close** is a decision by a person, never automatic: the account loses rated play and leaves the rating list, and every opponent it beat in a rated game gets the points and rating back, once.

Both are written to the audit log. A score between 3 and 5 is a reason to look, not proof: with a few thousand players, some honest ones will reach 3. Look for the same thing in several games, or for a game that no person of that strength could have played, and write down what you saw.

**What the page adds.**

- *Every online game locks the site's engines*, rated or not. The evaluation bar and the coach exist only in games on this device against the computer, or computer against computer.
- *Page checks.* With each move the page reports whether its own network, timer, event, storage and JSON functions are still the browser's built-in ones, and whether there are userscript managers or scripts the site did not serve. **A careful script can hide from all of these checks**, and the report comes from the page itself. That is why it only ever counts against the player who sent it, and why the moves remain the real evidence.
- *Reports from opponents.* After a finished game, a seated player with a reward key can report the opponent once per game ("Report for fair play", at most 500 characters). One report keeps the case on watch with a reason; it is not evidence, and the queue shows it in a "Reported" column.

**Points security.** Every points change is written by the server in one transaction with a guard (balance checks, one payout per game, unique ledger refs). The page cannot award points; editing the page changes only what that browser shows.
