# UCRN API Specification (v1)

Endpoints for milestones 1 to 8 are built and tested; only those marked 10 are design. Base path `/api`. JSON only. Same-origin; no CORS headers are emitted unless an origin is configured.

## Conventions

- **Errors:** `{"error":{"code":"lease_expired","message":"...","requestId":"..."}}`
- **Pagination:** `?limit=` (default 25, max 100) and `?cursor=`; response `{"items":[],"nextCursor":null}`
- **Validation:** schema-checked on the server; unknown fields rejected; body limit 16 KB unless stated
- **Auth classes:** `public`; `admin` (session cookie obtained with the admin secret, `Origin` checked on writes); `worker` (`Authorization: Bearer <worker token>`); `lease` (worker token **plus** `X-Lease-Token`)
- **Rate limits** are targets per minute. Limited so far: failed sign-ins and the worker routes, in memory, per Worker instance. Limits on other rows are not implemented

| Code | HTTP |
|---|---|
| invalid_request | 400 |
| unauthorized, token_expired | 401 |
| forbidden, not_your_job | 403 |
| not_found | 404 |
| method_not_allowed | 405 |
| conflict, illegal_transition, submission_mismatch, not_in_release | 409 |
| lease_expired | 410 |
| payload_too_large | 413 |
| validation_failed | 422 |
| rate_limited | 429 (`Retry-After`) |
| internal | 500 |
| storage_unavailable, admin_not_configured | 503 |

## Endpoints

| Method and path | Auth | Limit/min | Milestone | Notes |
|---|---|---|---|---|
| GET /health | public | 60 | 1 | `{status, db, schemaVersion, release, source, contact}`. `source` and `contact` are the owner's `SOURCE_URL` and `CONTACT`, or null |
| GET /overview | public | none | 1 | Counts computed from rows |
| GET /builds | public | none | 1 | Non-revoked builds (max 200), with capabilities and, when files match the release, `runtime{base, files, source}`. A native build lists `native{sha256, sizeBytes}`, the hash of its one binary, which the desktop worker checks a local file against; `runtime` is null |
| GET, DELETE /admin/session | public | none | 1 | Session state; sign out |
| POST /admin/session | admin secret | 5 failures | 1 | HttpOnly, SameSite=Strict cookie, Secure except on localhost |
| GET /engines, /engines/:id, /engines/:id/versions | public | 120 | 1 | |
| GET /engines/:id/matches | public | 120 | 1 | The engine’s ten newest matches with games: won, drawn and lost from its side, each different game once. Matches are never added up |
| POST /engines | admin | 30 | 1 | `Idempotency-Key` |
| POST /engines/:id/versions | admin | 30 | 1 | Version, builds and file hashes |
| POST /builds/:id/revoke | admin | 30 | 1 | Audited |
| POST /builds/:id/approve | admin | 30 | 2 | Body `{idName, uciOptions[], capabilities{multipv, searchmoves, wdl, limits[], repeatable}}`. `409 not_in_release` unless a browser build's path, size and hash all match the release, or a native build is exactly one binary (licence files allowed). The desktop worker's `--approve-build` runs the self-test on the real program and posts this body as the administrator a shipped package; planned and revoked builds refused |
| GET /release/engines | public | none | 2 | Known packages with pinned hashes and `available` (false when a supplied file was not in the build). Approval and `runtime` need an available package |
| GET /experiments, /experiments/:id | public | 120 | 1 | |
| POST /experiments | admin | 30 | 1 | `Idempotency-Key`. A limit above the engine package's maximum is `422`. Match config may carry `randomPlies` (1 to 8, optional, milestone 11): each pair starts from its opening plus that many legal moves chosen from `seed` and the pair number, both games of a pair from the same position. Absent means unchanged behaviour, and the config hash is unchanged. Any other kind with `randomPlies` is saved as a draft whose `missing` list says so, and cannot start. Match config may also carry `confirm: {factor: 2..16}` (needs `sprt`) and `author` (≤ 80 characters): when the sequential test accepts H1, the server creates (`created_by` `auto`) and starts a confirmation experiment with every limit ×factor, a new seed and `confirmationOf` set; if that accepts H1, a breakthrough is recorded. Neither field is in the config hash |
| POST /experiments/:id/start | admin | 10 | 3 | Creates all jobs in one transaction (max 500); repeat calls never duplicate. Analysis and match; self-play returns `409 not_supported` |
| POST /experiments/:id/cancel | admin | 10 | 3 | Idempotent |
| GET /experiments/:id/results | public | 60 | 3 | `{jobs:{state:count}, items, nextOffset}`, 20 per page with `?offset=`. Accepted only unless admin |
| GET /experiments/:id/games | public | 60 | 5 | `{jobs, items, stats}`: every accepted game (max 500) with space-separated UCI moves. PGN is built by the client |
| GET /jobs/:id, /jobs/:id/status | public | 120 | 3 | No worker identity or lease data |
| POST /jobs/:id/cancel | admin | 30 | 3 | |
| POST /workers/register | public | 5 | 3 | Optional `creditName` (milestone 12): 2–32 letters, digits, spaces, `._-`; public and unverified. Optional `rewardKey` (12c): accepted results earn points for that key |
| POST /workers/credit | worker | 30 | 12 | `{workerId, creditName, acceptedGames, breakthroughs:[{id, createdAt, games}]}` for the token's own worker |
| GET /breakthroughs | public | none | 12 | Newest first, at most 100: candidate and base build names, author, confirmation Elo with interval (or null), `major` (interval above `majorElo` = 30), pairs, games, named credits (top 10) and anonymous games |
| GET /mainline | public | none | 12c | `{current, history, policy}`: per engine the main line commit, its repository, bench and upstream repository, and the proposal it came from (if any); `policy` is the patch test without its positions (`null` if `PATCH_POLICY` is invalid), including `maxWorkerShare`, `perOwnerOpen` and `paused` |
| POST /mainline | admin | none | 12c | `{engineId, repoUrl, commit, bench, upstreamUrl, note?}`: set an engine's main line. Creates a source build (native, approved, built by community-patch workers). 201 |
| GET /proposals | public | none | 12c | Newest first, at most 100: title, engine, author and their badges, fork address and owner, commit, bench, screening/confirmation ids, status (`submitted`, `testing`, `rejected`, `failed`, `passed`, `upstream`, `accepted`, `declined`), note, upstream address and pull request number |
| POST /proposals | public (same Origin) | 5 per address | 12c | `{engineId, title, repoUrl, commit, bench, author?, description?, rewardKey?}`. Address on github.com, gitlab.com or codeberg.org; full 40-character commit. If the fork owner is trusted, the strict test starts at once (`status: testing`). 409 `no_mainline`; 503 `queue_full` past 300 waiting; 503 `submissions_paused` when `PATCH_POLICY.paused`; 429 `owner_busy` when the fork owner already has `perOwnerOpen` changes waiting or under test; 409 `duplicate` for the same commit from the same fork unless it was rejected, failed or declined |
| POST /proposals/:id/approve | reviewer or admin | none | 12c | Trusts the fork owner (host, owner) and starts the test |
| POST /proposals/:id/reject | reviewer or admin | none | 12c | `{note}`, from `submitted` |
| POST /proposals/:id/accept | reviewer or admin | none | 12c | `{note}`: record an upstream merge by hand, from `passed`, `upstream` or `declined`; awards the points |
| POST /proposals/:id/upstream | public (same Origin) | 10 per address | 12c | `{url}`: a pull request on the main line's upstream repository whose head is the proposal's fork owner; from `passed`. 409 `not_your_pull_request`. The scheduled handler then checks it: merged → `accepted` (and the main line moves to the merge commit if its message gives `Bench:`), closed → `declined` |
| GET /trusted-owners | reviewer or admin | none | 12c | |
| POST /trusted-owners/revoke | reviewer or admin | none | 12c | `{host, owner}` |
| GET, POST /reviewers | admin | none | 12c | POST `{name}` returns the token (`ucrn_rv_…`) once; only its hash is stored |
| POST /reviewers/:id/revoke | admin | none | 12c | |
| POST /reviewers/me | reviewer or admin | none | 12c | Checks a token |
| GET /play/games | public | 240 reads/min per address | 13 | Open, listed games waiting for an opponent (newest 50, at most 2 h old) and the number being played |
| POST /play/games | public (same Origin) | 10/min per address | 13 | `{variant, color: white\|black\|random, minutes 0–60, incrementSeconds 0–60, name?, listed, position960?, stake?: 0\|10\|25\|50\|100, rated?: boolean, maxRatingGap?: 50–1000, rewardKey?}` → 201 `{id, seat, token}`. A stake makes a game rated. A rated game needs a clock and a reward key (422), and the creator needs the whole pot (`2 × stake`, 409 `not_enough_points`). With a reward key, the creator's rating and worn title are stored with the game. The seat token (`ucrn_pg_…`) is shown once; only its hash is stored. 503 `lobby_full` at 200 open games |
| GET /play/games/:id | public; `Authorization: Bearer ucrn_pg_…` makes you a player | 240/min | 13 | The game as that seat may see it: clocks, moves, `legal` (for the side to move). Fog: a player gets a masked FEN, the squares they see, and only their own moves; spectators get `fen: null` until the game ends. A side whose clock ran out loses on this read |
| POST /play/games/:id/join | public (same Origin) | 20/min | 13 | `{name?, rewardKey?}` → `{id, seat, token}`; 409 `not_open`. A rated game (`rated` in the game and lobby) needs a reward key (422), not the creator's (409 `same_account`), and within `maxRatingGap` of the creator's current rating (409 `rating_gap`). Each player's share of the pot `2 × stake` is `round(2 × stake × expected score)`, at least 1; both shares are taken in the same transaction as the seat, each guarded by that player's balance (409 `not_enough_points`). When the game ends, the winner gets the pot (`game_payout`), a draw splits it (White gets the odd point), and an abort returns each share (`game_refund`). Ratings change in the same transaction (Glicko-2, in the pool of the game's variant; docs/RATINGS.md) and are recorded in `rating_history`. The game view has `rated` and, per seat, `name`, `title`, `rating`, `provisional`, `stake` and `delta`; the lobby adds `hostRating` and `hostDeviation`. Once per game; `/rewards/me` gives `fromRatedGames` (net), which is not part of `lifetime` |
| POST /play/quick | public (same Origin) | 10/min per address (shared with create) | 15 | `{variant, minutes 0.5–60, incrementSeconds, stake, name?, rewardKey}` → `{id, seat, token, matched}`. Joins the open rated game with the same variant, clock and stake whose host's rating is closest to yours, within `min(600, maxRatingGap)` (`matched: true`). Otherwise opens a listed rated game that accepts players within 200 (`matched: false`) |
| GET /play/ratings | public | 240/min | 15 | `?pool=` (`chess` if left out, or a variant; 422 for anything else) → `{pool, pools: [{id, name, players}], items: [{place, name, title, rating, peak, deviation, games, provisional}]}`: the top 50 of that pool, established ratings before provisional ones; `peak` is null until the rating has been established |
| POST /play/history | reward key, as for `/rewards/me` | 60 per address | 15 | → `{rating, items: [{gameId, variant, color, opponent, opponentRating, score, before, after, deviation, pool, points, at}]}`: your last 200 rated games, newest first; `points` is your net from that game's stake, payout and refund. Needs `feature-history` (409 `feature_locked`) |
| POST /play/games/:id/move | seat token | 120/min per seat | 13 | `{uci, ply, client?}`. The server records its own think time for every move (now − when the turn started). `client` is the page's fair-play report for that move, `{blurMs?, blurs?, foreign?, untrusted?, automation?, engineTab?, tamper?}` (`tamper` 0–20: how many signs of a modified page, such as replaced built-in functions, userscript managers, or scripts the site did not serve) (strict, bounded; 422 otherwise). It is a claim by the mover's page: stored as evidence, never trusted to clear anyone. The ply must equal the number of moves played (409 `stale`); 422 `illegal_move`; 409 `not_your_turn` |
| POST /play/games/:id/report | seat token | | 14 | `{reason: 3–500 chars}` → 201 `{reported: true}`. A seated player reports the opponent of a finished game, once per game and seat (409 `already_reported`). 409 `not_over` before the end; 409 `no_account` when either player has no reward key; 403 `not_a_player` without a seat token. Recomputes the opponent's fair-play case: one reporter means watch, two different reporters in 90 days open it |
| POST /play/games/:id/resign | seat token | | 13 | Cancels an open game; aborts before both sides moved; otherwise resigns |
| POST /play/games/:id/draw | seat token | | 13 | `{action: offer\|accept\|decline}` |
| GET /rewards/catalog | public | none | 12c | Shop items (an item with `unlock` is earned, never sold), earned badges, `ranks`, `milestones` and how points are earned (`earning` includes `perRatedGame`, `ratedGamesPerDay`, `minPlies`) |
| POST /rewards/me | reward key | 60 per address | 12c | `Authorization: Bearer ucrn_rk_…`. Balance, points from results and from changes, `lifetime` (every point earned), `rank` `{id,name,discount}`, `next` rank or null, owned items (earned items included once unlocked), equipped items, badges, proposals, `rating` `{value, games, peak, provisional, deviation, pool, pools[]}` (`value` and `deviation` are of the most-played pool). Creates the account on first use. Also `earnedFromPlaying` (activity and milestone points, part of `lifetime`) and `activity` `{qualifyingGames, today, perDay, results, milestones[]}`; milestones reached are granted on this call |
| GET /pay/config | public | none | 15 | `{enabled, currency, prices}`: whether the owner turned payments on (`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` both set) and the money price of each item in the currency's smallest unit. Never lists earned items or `feature-premove` |
| POST /pay/checkout | reward key | | 15 | `{itemId}` → 201 `{url}`, a Stripe Checkout address for the browser, or 200 `{url, resumed: true}` when the same account already has an open, unexpired checkout for that item (a checkout expires after 30 minutes). 404 `payments_off`, 404 `not_for_sale`, 409 `already_owned`, 429 after 10 a minute per account, 502 `payment_provider` when Stripe cannot be reached or refuses (nothing is recorded then). Records an `open` row in `payments` with the address and expiry (schema 16); grants nothing |
| POST /pay/webhook | Stripe signature | | 15 | Stripe events, body checked against `Stripe-Signature` (HMAC-SHA256 with `STRIPE_WEBHOOK_SECRET`, 5-minute tolerance; 400 `bad_signature`). `checkout.session.completed` / `checkout.session.async_payment_succeeded` with `payment_status: paid` grants the item if the amount, currency and `client_reference_id` match our row; `charge.refunded` with `refunded: true` takes it back unless it was also bought with points. A paid checkout for an item the account already owns is marked paid and refunded through Stripe at once (idempotency key per session); the answer is `{duplicate: true, refund: requested|failed}`. A body that is not JSON is 400 `invalid_request`. Idempotent |
| POST /pay/mine | reward key | | 15 | `{items: [{itemId, amount, currency, status: paid\|refunded, at, refundedAt}]}`, newest first |
| POST /rewards/buy | reward key | 60 per address | 12c | `{itemId}`. Price less the rank's discount, rounded up. 409 `not_enough_points`, 409 `earned_only` for items with `unlock`; the debit and the item are written together |
| POST /play/accuracy | reward key | | 14 | Needs `feature-accuracy` (409 `feature_locked`). `{waiting, items[]}`: per analysed rated game the player's accuracy, average centipawn loss, inaccuracies/mistakes/blunders and the worst three moves. Never returns engine-match figures |
| POST /play/openings | reward key | | 14 | Needs `feature-openings` (409 `feature_locked`). `{games, white[], black[]}`: the first 2, 4 and 6 plies of the player's standard rated games (last 500), each with games and score % |
| GET /admin/fairplay | admin | | 14 | Review queue: cases by status and score, and `pendingGames` (finished rated games without reports) |
| GET /admin/fairplay/pending?limit | admin | | 14 | Finished rated games to analyse: moves, start position, server think times and page reports |
| POST /admin/fairplay/reports | admin | | 14 | `{engine, items[≤50]: {gameId, white, black}}` side reports from `ucrn-train fairplay`. Counts must add up and per-move entries must name moves actually played (422). A per-move entry is `[ply, played, best, cpl, hard, ms, cp, gap, legal]`; the last three (the score before the move, how much better the best move is than the next, and the number of legal moves) are needed for the report to be scored, and may be missing in reports from older versions. Account and rating are taken from the game row, not the body. Recomputes the cases of both players |
| GET /admin/fairplay/accounts/:id | admin | | 14 | Evidence for one account: `assessment` (score, its parts under `z`, moves found and expected, the same for critical moves, winning chances lost and expected, `byGame`, `best` game, `signs` that are shown but not scored, page flags, `reasons` in words, and `scale`, how this site's ratings compare with the measured ones), the per-game reports with `scored`, results context and same-network opponents |
| GET /admin/fairplay/games/:id | admin | | 14 | One game for the inspector. Each move has: think time (ms), page report, engine best, match, hard, cpl, `chance` (how likely a person with that rating was to find the engine's move, 0 to 1, or null when the report cannot be scored), and the reasons it is marked. Also returns the longest engine run per side, the reports against either player, and `sameNetwork` |
| POST /admin/fairplay/accounts/:id/decision | admin | | 14 | `{decision: clear\|close, note}`. Audited. Close: the account can no longer play rated games (403 `fair_play_closed`), leaves the rating list, and every rated game it won points in is repaid to the opponent (`fair_play_clawback` / `fair_play_refund`) along with the rating the opponent lost. Points it earned by playing (`activity_game`) and from games milestones are taken back (`fair_play_clawback`); the answer counts them in `playPointsTaken`. Idempotent |
| POST /rewards/equip | reward key | 60 per address | 12c | `{board, pieces, finish?: id\|null, finishWhite?: id\|null, finishBlack?: id\|null, mods[], title?: id\|null, colors?: {light, dark}\|null}`; `finishWhite`/`finishBlack` override `finish` for that colour's pieces (missing keeps, null removes): owned items of the right kind only (`finish` must be a `finish` item, `title` a `title` item). `colors` are `#rrggbb` and need `feature-designer` (409 `not_owned`). A missing `title` or `colors` keeps the current one; `null` removes it. A finish sent among `mods`, as before finishes were their own kind, is still accepted if it is the only one (422 for two). The answer's `equipped` always has `finish` |
| GET /contributors | public | none | 12 | Accepted results and breakthroughs per credit name (case ignored, names added together), plus an anonymous total |
| POST /workers/renew | worker | 5 | 3 | Rotates the token (added to the spec's list) |
| POST /workers/heartbeat | worker | 6 | 3 | |
| POST /workers/claim | worker | 60 | 3 | One open lease per worker |
| POST /workers/:id/progress | lease | 12 | 3 | `:id` must equal the token's worker |
| POST /workers/:id/submit | lease | 30 | 3 | Body limit 256 KB |
| POST /workers/:id/release | lease | 30 | 3 | `stopped` does not use up an attempt; `engine_error` and `unsupported` do |
| GET /experiments/:id/disagreements | public | 60 | 6 | Comparison experiments only. `{status:'compared'|'waiting'|'incomplete', scorer, engines[{label, humanModel}], items[{position, score, components, missing, ...}]}` sorted by score, computed from stored analyses; no worker identity. Replaces the planned `/positions` and `/disagreements` routes |
| GET /datasets | public | 60 | 7 | Up to 100 datasets: name, licence, `redistributable`, `frozen`, `checksum`, `positionCount` |
| POST /datasets | admin | 30 | 7 | `Idempotency-Key`. `{name, description, source, license, redistributable}`; licence and `redistributable` are required with no default |
| GET /datasets/:id | public | 60 | 7 | Metadata and, when redistributable, positions 100 per page (`?offset=`, `nextOffset`). Otherwise `itemsHidden: true` and no positions |
| POST /datasets/:id/positions | admin | 30 | 7 | `{fens[1..500]}`, body limit 96 KB. Any illegal line refuses all (`422`, "Position n"). `{received, added, duplicates, newToRegistry}`. A repeated position adds nothing. `409 dataset_frozen` once frozen; 2,000 positions at most |
| POST /datasets/:id/freeze | admin | 30 | 7 | Fixes the contents and records the SHA-256 of the export text. Repeating it changes nothing. `409` when empty |
| GET /datasets/:id/export | public | 30 | 7 | `?offset=`. NDJSON, 500 lines a page, headers `x-next-offset` (empty on the last page), `x-dataset-checksum`, `x-dataset-count`. `403 not_redistributable`; `409 not_frozen` |
| POST /experiments/:id/dataset | admin | 30 | 7 | `Idempotency-Key`. From a disagreement-lab experiment: `{name, description, license, redistributable, minScore, limit}` keeps compared positions at or above `minScore`, ranked, with `{experiment, position, score, scorer}` as each note. `201`  when created |
| GET /resources | public | 60 | 8 | `?kind=&tag=&q=&offset=`, 50 a page. Name, kind, creator, tags, number of versions and of downloadable versions |
| POST /resources | admin | 30 | 8 | `Idempotency-Key`. `{kind, name, description, creator, tags[]}`. Same kind and name again is `409` |
| GET /resources/:id | public | 60 | 8 | With all versions. `location` and `download` appear only for a redistributable, not withdrawn version. `knownFile` is true when the SHA-256 is a registered engine-build file |
| POST /resources/:id/versions | admin | 30 | 8 | `Idempotency-Key`. `{version, license, source, format, sizeBytes, sha256, compatibility, redistributable, location, datasetId}`. `redistributable` is required unless `datasetId` is given (then it is taken from the dataset). `location` must be https to a public host and is accepted only when redistributable |
| POST /resources/:id/versions/:vid/withdraw | admin | 30 | 8 | Once; repeating returns the same record |
| GET /resources/:id/versions/:vid/download | public | 60 | 8 | `302` to the link (or the dataset export). `403 not_redistributable`, `410 withdrawn`, `404 no_file` |
| GET /benchmarks | public | 60 | 10 | Not implemented until benchmarks exist |

## Worker protocol schemas

```ts
// register
req  { kind:'browser'|'desktop', buildsSupported:string[], crossOriginIsolated:boolean, threads:number }
res  { workerId, token, expiresAt }                       // token lives 1 hour

// claim
req  { buildsSupported:string[], jobTypes?:('analysis'|'game'|'restricted')[] }   // default ['analysis']
res  { job:null, retryAfterMs } |
     { job:{ id, experimentId, type, build:{id, files:[{path,role,sha256,size}]},
             payload, limits:{type:'nodes'|'depth'|'movetime', value, wallTimeoutMs}, payloadHash,
             attempt, maxAttempts },
       lease:{ id, token, expiresAt } }
// A game job also has build2 (engine B; build is engine A),
//   limits:{ a:{type,value}, b:{type,value}, wallTimeoutMs } (wall timeout is per move),
//   payload:{ gameNo, pairNo, whiteSlot:0|1, openingName, startFen, openingMoves[], maxPlies }
// GameOutput = { completion:'complete', moves:string[] }   // UCI, after the opening, at most 400
//   The result and termination are computed by the server; a worker cannot send them.
// A game lease can be renewed up to 30 minutes, analysis up to 10.

// A comparison job (experiment config compare:true) has payload.role:'main'|'budget'|'own'|'other'.
//   'own' and 'other' also carry payload.move (UCI) and are searched with searchmoves; they are created
//   queued and released only when both main searches are accepted and the moves differ. Only workers
//   claiming 'restricted' receive them. The server rejects an answer whose best move is not payload.move.

// progress
req  { jobId, leaseId, state:'running', fraction? }
res  { leaseExpiresAt, cancel:boolean }

// submit
req  { jobId, leaseId, payloadHash, outputHash,
       output: AnalysisOutput | GameOutput,
       environment:{ userAgentFamily, threads, wallMs } }
res  { resultId, status:'accepted'|'rejected', duplicate:boolean, reason? }

// release
req  { jobId, leaseId, reason:'stopped'|'engine_error'|'unsupported', detail? }

type AnalysisOutput = { bestMove:string|null, completion:'complete'|'timeout'|'stopped'|'error',
  rawLines:string[] /* UCI, max 500 */ }
type GameOutput = { startFen:string, moves:string[] /* max 1024 */, result, termination,
  perMove?:{ nodes?:number, score?:string }[] }
```

The server parses `rawLines` itself; it does not accept client-computed scores, categories or verification status.

## Idempotency and submission rules

1. A lease accepts one result. Repeating the same `leaseId` and `outputHash` returns the stored response with `duplicate:true`.
2. Same `leaseId`, different hash: `409 submission_mismatch`, audited.
3. Expired lease: `410`, even if no one else has claimed the job yet.
4. `jobId`, `leaseId`, worker token and `payloadHash` must all match, or `403`.
5. Result insert, lease close and job transition happen in one batch.

### Fair play (round 5)

Admin GET routes need the administrator cookie only; the Origin check applies to admin requests that change something, because browsers send no Origin on a same-origin GET. The cookie is SameSite=Strict, so no other site can send it. The game view gives each seat its `look` (the finish that player wears on the colour they play), so both players see each other's style.


### Game review (browser only)

Game review has no server route. It reads a finished game from `GET /play/games/:id` (standard and Chess960 only), or a game played on this device through `sessionStorage`. It then analyses every position in the browser, using the approved Stockfish build if the server lists one, else the student engine. The engine lock applies: no review runs while this browser is in an online game. Move classes and their thresholds are in `src/shared/review.ts`, and opening names are in `src/shared/book.ts`.
