// The rating rule (Glicko-2) against the worked example its author published, and the properties the site relies on.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { afterGame, afterGames, aged, ESTABLISHED, expectedScore, forecast, isProvisional, MIN_DEVIATION, NEW_PLAYER, PERIODS_PER_DAY, poolOf, RATING_FLOOR, ratingIn, seeded, stakesFor, type PoolRating, type Rated } from '../src/shared/rating.ts';
import { compareSystems, elo, glicko, type RatedGame } from '../src/train/ratings.ts';

const DAY = 86_400_000;
const at = (rating: number, deviation: number): Rated => ({ rating, deviation, volatility: 0.06, at: 0 });

describe('Glicko-2', () => {
  it('reproduces the worked example of the paper: 1500 (200) becomes 1464.06 (151.52)', () => {
    // http://www.glicko.net/glicko/glicko2.pdf, "Example calculation": one rating period, a win and two losses.
    const now = DAY / PERIODS_PER_DAY, still = (r: number, d: number): Rated => ({ ...at(r, d), at: null });
    const r = afterGames(at(1500, 200), [{ against: still(1400, 30), score: 1 }, { against: still(1550, 100), score: 0 }, { against: still(1700, 300), score: 0 }], now);
    expect(r.rating).toBeCloseTo(1464.06, 1); expect(r.deviation).toBeCloseTo(151.52, 1); expect(r.volatility).toBeCloseTo(0.05999, 4);
  });

  it('moves a new player a long way, a settled one little, and less against an opponent whose rating is unsure', () => {
    const settled = at(1500, 50), gain = (a: Rated, b: Rated) => afterGame(a, b, 1, 0).rating - a.rating;
    expect(gain(NEW_PLAYER, settled)).toBeGreaterThan(150);
    expect(gain(settled, settled)).toBeLessThan(10);
    expect(gain(settled, NEW_PLAYER)).toBeLessThan(gain(settled, settled));
    expect(gain(settled, at(1900, 50))).toBeGreaterThan(gain(settled, at(1500, 50)));
    expect(afterGame(settled, settled, 0.5, 0).rating).toBeCloseTo(1500, 6);
  });

  it('settles after about a dozen games, loosens slowly while away, and stays within its bounds', () => {
    let r: Rated = NEW_PLAYER, n = 0;
    while (isProvisional(r)) { r = afterGame(r, at(1500, 60), n % 2, 0); n++; }
    expect(n).toBeGreaterThanOrEqual(8); expect(n).toBeLessThanOrEqual(16);
    for (let i = 0; i < 300; i++) r = afterGame(r, at(1500, 50), i % 2, 0);
    expect(r.deviation).toBe(MIN_DEVIATION);
    const year = aged({ ...r, deviation: 60, volatility: 0.06 }, 365 * DAY).deviation;
    expect(year).toBeGreaterThan(ESTABLISHED - 5); expect(year).toBeLessThan(ESTABLISHED + 5);
    expect(aged(r, 200 * 365 * DAY).deviation).toBe(350);
    let low: Rated = at(RATING_FLOOR + 5, 200);
    for (let i = 0; i < 5; i++) low = afterGame(low, at(120, 60), 0, 0);
    expect(low.rating).toBe(RATING_FLOOR);
  });

  it('never produces a number that is not finite, over extreme ratings and long runs', () => {
    for (const a of [100, 1500, 3500]) for (const b of [100, 1500, 3500]) for (const d of [45, 110, 350]) for (const score of [0, 0.5, 1]) {
      let r: Rated = at(a, d);
      for (let i = 0; i < 50; i++) r = afterGame(r, at(b, 350 - d + 45), score, i * DAY);
      expect([r.rating, r.deviation, r.volatility].every(Number.isFinite), `${a} ${b} ${d} ${score}`).toBe(true);
    }
  });

  it('forecasts what a game then does, and stakes follow the expected score', () => {
    const me = at(1600, 80), them = at(1750, 120), now = 3 * DAY, f = forecast(me, them, now);
    expect(me.rating + f.win).toBeCloseTo(afterGame(me, them, 1, now).rating, 9);
    expect(f.win).toBeGreaterThan(f.draw); expect(f.draw).toBeGreaterThan(0); expect(f.loss).toBeLessThan(0);
    expect(expectedScore(me, them) + expectedScore(them, me)).toBeCloseTo(1, 12);
    const s = stakesFor(50, f.expected);
    expect(s.white + s.black).toBe(100); expect(s.white).toBeLessThan(s.black);
    expect(stakesFor(5, 0.9999)).toEqual({ white: 9, black: 1 }); expect(stakesFor(0, 0.5)).toEqual({ white: 0, black: 0 });
  });

  it('starts a new pool from the most-played one, once that has settled', () => {
    const pool = (p: PoolRating['pool'], rating: number, deviation: number, games: number): PoolRating => ({ pool: p, rating, deviation, volatility: 0.06, at: 0, games, peak: null });
    expect(poolOf('standard')).toBe('chess'); expect(poolOf('atomic')).toBe('atomic');
    expect(ratingIn([pool('chess', 1900, 60, 50), pool('atomic', 1300, 60, 9)], 'horde')).toMatchObject({ rating: 1900, deviation: 200, games: 0 });
    expect(ratingIn([pool('chess', 1900, 200, 2)], 'horde')).toMatchObject({ rating: 1500, deviation: 350 });
    expect(seeded(null)).toEqual(NEW_PLAYER);
  });

  it('the comparison command’s arithmetic prefers the rule that fits the games', () => {
    // Forty players of known strength; results drawn from it. A rating that learns must beat a coin toss, and Glicko-2 must learn
    // new players faster than Elo.
    let s = 7; const rand = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
    const games: RatedGame[] = Array.from({ length: 1500 }, (_, i) => {
      const a = Math.floor(rand() * 40), b = (a + 1 + Math.floor(rand() * 39)) % 40;
      return { white: `p${a}`, black: `p${b}`, score: rand() < 1 / (1 + 10 ** (((b - a) * 40) / 400)) ? 1 : 0, at: i * 600_000, speed: 'blitz', elo: null } as RatedGame;
    });
    const [e, g, coin] = compareSystems(games, [elo('elo'), glicko('glicko'), { name: 'coin', expect: () => 0.5, learn() {} }], 0.2);
    expect(coin!.logLoss).toBeCloseTo(1, 9); expect(e!.logLoss).toBeLessThan(0.95); expect(g!.logLoss).toBeLessThan(e!.logLoss);
  });
});

describe('the move from Elo to Glicko-2 (migration 0017)', () => {
  it('keeps every rating, in each pool played, and holds it more loosely the fewer games it rests on', () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(':memory:'), files = readdirSync('migrations').sort(), upTo = files.findIndex(f => f.startsWith('0017'));
    for (const f of files.slice(0, upTo)) db.exec(readFileSync(`migrations/${f}`, 'utf8'));
    db.exec(`INSERT INTO reward_accounts(id, key_hash, created_at, rating, rated_games, peak_rating) VALUES('ra_a','a',0,1720,21,1760),('ra_b','b',0,1440,21,1500),('ra_c','c',0,1500,0,1500)`);
    const cols = (db.prepare('PRAGMA table_info(play_games)').all() as { name: string; notnull: number; dflt_value: unknown; type: string }[]).filter(c => c.notnull && c.dflt_value === null && c.name !== 'id' && c.name !== 'variant');
    for (let i = 0; i < 21; i++) {
      const variant = i < 17 ? 'standard' : 'atomic';
      db.prepare(`INSERT INTO play_games(id,variant,${cols.map(c => c.name).join(',')}) VALUES(?,?,${cols.map(c => (c.name === 'status' ? "'finished'" : c.type === 'TEXT' ? "''" : '0')).join(',')})`).run(`pg_${i}`, variant);
      for (const a of ['ra_a', 'ra_b']) db.prepare('INSERT INTO rating_history(account_id,game_id,before,after,opponent,score,at) VALUES(?,?,1500,1500,1500,0.5,?)').run(a, `pg_${i}`, i);
    }
    db.exec(readFileSync(`migrations/${files[upTo]}`, 'utf8'));
    const rows = db.prepare('SELECT account_id, pool, rating, deviation, volatility, peak, games, last_at FROM player_ratings ORDER BY account_id, pool').all();
    expect(rows).toHaveLength(4); // an account that never played a rated game gets no row: it is a new player
    expect(rows[1]).toMatchObject({ account_id: 'ra_a', pool: 'chess', rating: 1720, peak: 1760, games: 17, last_at: 16, volatility: 0.06 });
    expect(rows[0]).toMatchObject({ account_id: 'ra_a', pool: 'atomic', rating: 1720, peak: null, games: 4, last_at: 20 });
    expect(rows[0]!.deviation).toBeGreaterThan(rows[1]!.deviation as number);
    expect(db.prepare("SELECT COUNT(*) n FROM rating_history WHERE pool='chess'").get()).toEqual({ n: 34 });
    expect(db.prepare('SELECT rating, peak_rating FROM reward_accounts WHERE id=?').get('ra_a')).toEqual({ rating: 1720, peak_rating: 1760 });
  });
});
