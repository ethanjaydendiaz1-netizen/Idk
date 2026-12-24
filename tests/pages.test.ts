// The parts of the pages that decide what is listed.
import { describe, expect, it } from 'vitest';
import { SHOP } from '../src/shared/rewards.ts';
import { filterItems, matchCards, type EngineFilter } from '../src/web/listing.ts';

describe('the engine list', () => {
  const card = (name: string, where: 'plays' | 'worker' | 'waiting' | 'none', group = 'site', facts: string[] = []) => ({ name, where, group, facts, note: '', summary: '' });
  const cards = [card('Stockfish', 'plays', 'site', ['NNUE', 'GPL-3.0']), card('Reckless', 'worker', 'site', ['NNUE', 'AGPL-3.0']), card('Planned', 'none'), card('Tested soon', 'waiting'), card('My engine', 'plays', 'yours')];
  const names = (filter: EngineFilter, search: string) => matchCards(cards, filter, search).map(c => c.name);
  it('filters by where an engine runs and by whose it is', () => {
    expect(names('all', '')).toHaveLength(5);
    expect(names('plays', '')).toEqual(['Stockfish', 'My engine']);
    expect(names('worker', '')).toEqual(['Reckless']);
    expect(names('waiting', '')).toEqual(['Planned', 'Tested soon']);
    expect(names('yours', '')).toEqual(['My engine']);
  });
  it('searches every word in the name, licence and developer', () => {
    expect(names('all', 'nnue gpl')).toEqual(['Stockfish', 'Reckless']);
    expect(names('all', 'NNUE agpl')).toEqual(['Reckless']);
    expect(names('plays', 'reckless')).toEqual([]);
  });
});

describe('the shop list', () => {
  const me = { owned: ['board-walnut'], balance: 500, lifetime: 0 };
  const list = (f: Partial<Parameters<typeof filterItems>[0]>) => filterItems({ view: 'board', cat: '', q: '', show: 'all', sort: 'default', ...f }, me);
  it('shows one kind at a time, and every kind when searching', () => {
    expect(list({}).every(i => i.kind === 'board')).toBe(true);
    expect(list({})).toHaveLength(SHOP.filter(i => i.kind === 'board').length);
    expect(new Set(list({ q: 'gold' }).map(i => i.kind)).size).toBeGreaterThan(1);
    expect(list({ q: 'no such thing at all' })).toEqual([]);
  });
  it('knows what is owned, new and affordable', () => {
    expect(list({ show: 'owned' }).map(i => i.id)).toEqual(['board-walnut']);
    const open = list({ show: 'new' });
    expect(open.some(i => i.id === 'board-walnut' || i.unlock)).toBe(false);
    const rest = open.filter(i => i.price > me.balance), affordable = filterItems({ view: 'board', cat: '', q: '', show: 'afford', sort: 'default' }, me);
    expect(affordable.length).toBeGreaterThan(0);
    expect(affordable.length + rest.length).toBe(open.length);
  });
  it('sorts by price both ways', () => {
    const up = list({ sort: 'low' }).map(i => i.price), down = list({ sort: 'high' }).map(i => i.price);
    expect(up).toEqual([...up].sort((x, y) => x - y));
    expect(down).toEqual([...up].reverse());
  });
});
