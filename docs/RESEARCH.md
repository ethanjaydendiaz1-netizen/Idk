# Phase 1 — Research findings

The repository was empty when this project started, so there was no existing
bot to inspect. Research therefore covers the game's mechanics and the one
published description of its official AI. Everything here comes from public
sources (listed at the end). Where sources disagree, or give no number, that is
stated, and the value our simulator uses is marked as **our choice**.

## 1. Confidence levels

- **Verified (several independent sources agree):** stated as fact.
- **Single source:** marked *(1 source)*.
- **Unknown:** no reliable number found; the simulator makes the value a
  parameter (`src/sim/config.js`) and picks a reasonable default.

## 2. Core rules

| Mechanic | Finding | Confidence |
|---|---|---|
| Damage | One hit kills a tank. | Verified (game guides, several clones) |
| Own bullets | Your own bullets kill you; this drives most of the strategy. | Verified |
| Bullets per tank | At most 5 of your bullets on screen; you can fire again only once one expires. | Verified (fan guides, two clones) |
| Ricochet | Bullets reflect off walls like a ball (mirror reflection). | Verified |
| Bullet lifetime | Disagreement: "7–8 s" *(1 source, for TT2)*, "a few seconds", "20 s" (a fan clone), "5 bounces" (an RL clone). | **Unknown.** Our choice: 8 s, time-based, with unlimited bounces. |
| Bullet speed | Faster than tanks. No exact figure found. | Unknown. Our choice: about 1.6× tank speed. |
| Tank movement | Forward/back plus rotation (tank controls). Walls block tanks. | Verified |
| Tank shape | A rectangle (the official mobile AI uses Box2D bodies and axis-aligned bounding boxes). | Verified *(1 source, but primary: the AI author)* |
| Maze | Random each round, walls on the edges of a grid of cells, corridors about 2 tanks wide, every cell reachable. | Verified (wiki, clones) |
| Spawns | Tanks and power-ups appear at random reachable cells; a power-up can appear at any time from round start up to about 40 s in. | *(1 source)* |
| Round | Last tank standing wins the round. Deathmatch variant: 60 s, points for kills, a point lost for a suicide. | Verified |
| Tick rate | The official mobile AI runs at 30 Hz. | *(1 source, primary)* |

## 3. Power-ups (weapons)

A box appears in the maze; driving over it replaces your next shot with a
special weapon. Reported weapons, with the behaviour the sources describe:

| Weapon | Reported behaviour |
|---|---|
| Laser | Very fast shot with a dotted aiming guide. The tank cannot move for a split second after firing. Bounces; cannot be dodged at close range. |
| Double barrel | 10 shots alternating between two barrels, shorter range; up to 15 on screen. |
| Shotgun | A spread of about 20 fast, short-range pellets; 3 shots. |
| Homing missile | Bounces normally for about 2 s, then chases the nearest tank — including its owner — and can switch targets. |
| Booby trap (mines) | 3 invisible mines; driving over one arms it, driving off it detonates it. |
| Shield | Deflects all projectiles for 6 s; a shot fired against a wall inside the shield can still kill its owner. |
| Gatling (old) | Fires many small bullets while the button is held, after a ~1 s spin-up. |
| Frag bomb (old) | One big bullet; pressing fire again (or hitting a tank) bursts it into shards. |
| Death ray (old) | ~2 s charge, tank frozen, beam passes through inner walls. |
| RC missile (old) | Missile steered by the tank's controls; the tank cannot move meanwhile. |

Durations, speeds and ranges are mostly unpublished; the simulator implements a
subset with parameters set by us (see `src/sim/config.js`).

## 4. The official AI ("Laika"), as described by its author

The author of the mobile version's AI published how it works. It is a priority
list of six behaviours, checked in order each update:

1. **Wait after map** — reaction-time delay at round start.
2. **Shoot player** — 23 raycasts over a 230° arc in front of the tank,
   following 0 / 1 / 2 bounces depending on difficulty. Fire when a ray hits
   the player and not itself. Wall borders are offset by the bullet radius.
   Rays that come back near the shooter are rejected. Difficulty adds aim
   delay (0.6–0 s), refire delay (3–1 s) and deliberate misses.
3. **Unstick** — if wedged on a wall, drive to the cell centre (only when no
   bullets are nearby).
4. **Dodge bullets** — trace each bullet's path; if it passes close, trace two
   edge rays per segment to test a hit. Then search the surrounding area for a
   location no bullet passes through and that can be reached safely, using
   only two orthogonal headings. Fallback: sidestep the nearest bullet.
5. **Path to player** — A* on the maze grid.
6. **Loiter** — stand still.

Takeaways for our design:

- Firing is ray sampling, and dodging is a reactive search over destinations.
  Neither predicts where the target will be, nor where the AI itself will be
  when the bullet arrives.
- The dodge search ignores time (a position through which a bullet *ever*
  passes is unsafe), which is over-conservative in long corridors and blind to
  timing-based dodges.
- Each behaviour runs alone: it cannot dodge and aim at the same time.

A second open-source AI (a C++ clone) adds: simulate candidate escape manoeuvres
(rotate only; rotate then drive; drive while turning) step by step against
bullets and walls, and pick the side using the cross product of bullet
direction and bullet-to-tank vector. It re-plans every tick, accepting that a
plan is overwritten before it finishes.

## 5. What the bot can observe and control

There is no game client here, so we define the interface ourselves, matching
what a bot reading game state would have:

- **Observation:** full state each tick — maze walls, every tank (position,
  heading, alive, ammo, weapon, shield), every projectile (position, velocity,
  owner, age, type), every power-up box.
- **Control per tick:** `drive ∈ {-1, 0, 1}`, `turn ∈ {-1, 0, 1}`, `fire ∈ {true, false}`.

## 6. Physics model used by our simulator

Because the original physics constants are not published, the simulator uses
its own constants and states them. All are in `src/sim/config.js`.

- Fixed step 1/60 s; bot decisions every tick.
- Tanks: constant speed (no acceleration found in any source), fixed turn
  rate, collision shape a circle (simplification of the rectangle: keeps
  tank–wall collision cheap and orientation-free; documented as a deviation).
- Bullets: small circles, swept movement with exact reflection on
  axis-aligned wall rectangles, including corner hits.
- Own bullets can hit the owner once they have left the barrel.

## 7. Follow-up: speeds, turn rate and reload (second research pass)

Searched for the live game's numeric constants (client code quoted in
userscripts, clones, wikis). Findings:

- **Movement model — verified from the live client code** (quoted in a
  userscript that patches `Tank.update`): every update the game sets the Box2D
  body's linear velocity to `speed` along the heading and its angular velocity
  to `rotationSpeed`. So there is **no acceleration**: a tank is at full speed
  (or stopped) the instant a key changes, and turning is a constant angular
  velocity. A `locked` flag zeroes both (used e.g. after a laser shot). Our
  simulator matches this model exactly.
- **Tank size:** a userscript falls back to `Constants.TANK.WIDTH/HEIGHT` of
  32 × 40 px when reading the live game. *(1 source)*
- **Numeric speed / turn rate / bullet speed:** not published anywhere we could
  read. The constants live in the game's minified client and were not quoted
  in any source. **Unknown**, kept as parameters.
- **Reload (time between shots):** no official value. One open-source clone
  uses 200 ms between bullets; ours uses 100 ms. *(clone only)*
- **Bullet lifetime:** clones use 15 s and 20 s; a TT2 page says 7–8 s.
  **Unknown**; we keep 8 s.

How to calibrate to the real game: in a local game, time how long a tank
takes to drive across N maze cells and to turn 360°, and how far a bullet
travels in one second, then set `tankSpeed`, `tankTurnRate`, `bulletSpeed` in
`src/sim/config.js` (in cell units: our cell is 60). Every system in the agent
reads these from the config, so nothing else changes.

Additional sources: Greasy Fork "Classic Mouse" (patches `Tank.update`),
"TT Team Markers" (tank size constants), ethanbaker/tank-trouble (200 ms
reload), pbsinclair42/TankTrouble (15 s lifetime), tickle.io Tank Trouble page.

## 8. Game generations ("1, 2, 3, 4") and how we support them (third pass)

The numbering is not official. Sources agree on this much:

| Generation | What it is | Distinguishing rules | Confidence |
|---|---|---|---|
| Original (2008 Flash, Mads Purup; later HTML5 at the official site) | the only official game | classic arsenal: gatling gun, laser with aiming guide, death ray (through thin walls, not the border), RC missile (tank cannot move while steering), frag bomb (detonate any time, auto-detonates), homing missile (nearest tank after ~2 s), booby trap (3 mines, invisible once placed); 2–3 local players, 3rd on the mouse | High (fan wiki copying the developer's descriptions; Supervolcano's guide) |
| Modern online version (same developer) | current HTML5 game, online play, ranked | laser, double barrel (10 shots, 15 on screen), shotgun (20 pellets, 3 shots), homing, booby trap, shield (6 s); gatling/frag/death ray/RC listed as "old weapons" | High |
| "Tank Trouble 2" on portals | independent sequel by a third party (Construct 2), or a reskin | original physics and key layout, crates with the classic arsenal, a computer tank, 3rd and 4th keyboard players | Medium (one detailed fan write-up; portal pages) |
| Chinese "Tank Trouble 2" (7k7k) | separate game with the same name | wall-penetrating laser, steerable missile, homing, firework shells, stealth mines; slower tank dies when tanks collide; bullets vanish after 7–8 s; 5 shells | Medium (Baidu Baike) |
| "Tank Trouble 3" on portals | level-based remake | 1–3 players, 40 levels, items "rockets, scatter bombs, double cannon", lasers | Low (portal descriptions only) |
| "Tank Trouble 4" on portals | remake / reskin | 1–4 players, computer opponent on Normal or Hard, missiles and lasers | Low (portal descriptions only) |

What we built (src/sim/rulesets.js): rule presets `classic`, `sequel`,
`levels`, `quad`, `modern`, `plain`. Each sets the power-up pool and the tank
count; the simulator gained the five classic weapons (gatling, frag, death
ray, RC missile, booby traps) with the behaviour the sources describe and our
own numbers (config.js marks them). Not modelled: the collision-kill rule and
firework shells of the Chinese game, and level progression of the "3" remakes.

## 9. Browser extension research

- Manifest V3 is required by Chrome and supported by Firefox (121+) and
  Safari. Chrome only runs background service workers; Firefox and Safari use
  background scripts/event pages. Listing both `background.service_worker`
  and `background.scripts` gives one manifest that loads in all three (MDN,
  "background" manifest key; Chrome ignores `scripts` from version 121).
- Extension pages may not run inline scripts (default CSP `script-src 'self'`),
  so the game's script lives in its own module file; module workers from the
  extension's own files are allowed.
- `action.onClicked` + `tabs.create({ url: runtime.getURL(...) })` opens a
  page without any permission.
- Our extension is a self-contained copy of the game: no permissions, no host
  access, no content scripts, no network requests (fonts are not loaded). It
  deliberately does not touch any website: an extension that played the
  official online game would be a bot playing against real people.

Sources: MDN "background" (https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background),
MDN "Build a cross-browser extension", Chrome "Migrate to a service worker"
(https://developer.chrome.com/docs/extensions/develop/migrate/to-service-workers),
Chrome manifest reference; for the generations: tanktrouble.org blog post
"Tank Trouble 2 and the Original" (2026), kbhgames "Tank Trouble 4",
run3.run "Tank Trouble 3", tanktrouble3.club power-ups page, Baidu Baike.

## Sources

- Tustvold, "TankTrouble Single Player AI", Subterranean Software (2014) — https://www.subterraneansoftware.com/tanktrouble-single-player-ai/
- Supervolcano's Tank Trouble Tips & Tricks, Beginner's Guide — https://sv4t.weebly.com/beginners-guide.html
- TankTrouble Wiki (archive), Weapons — https://tanktrouble-archive.fandom.com/wiki/Weapons
- TankTrouble (Tank Game) Wikia, Weapons and Mazes — https://tanktrouble-tank-game.fandom.com/wiki/Weapons , https://tanktrouble-tank-game.fandom.com/wiki/Mazes
- JustDoIt0910/TankTrouble (C++ clone with AI) — https://github.com/JustDoIt0910/TankTrouble and its write-up https://juejin.cn/post/7213171664711712827
- mystic-qaq/tank-trouble-rl — https://github.com/mystic-qaq/tank-trouble-rl
- Baidu Baike, Tank Trouble 2 — https://baike.baidu.com/en/item/Tank%20Trouble%202/3326082
- sameergoyal.github.io/tanktrouble — https://sameergoyal.github.io/tanktrouble/
