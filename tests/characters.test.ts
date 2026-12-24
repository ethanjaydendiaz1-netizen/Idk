import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHARACTER_BOARDS, characterOf, figureFile, lightness, MIN_SQUARE_GAP, mix } from '../src/shared/characters.ts';
import { itemById, SHOP } from '../src/shared/rewards.ts';

const file = (name: string) => readFileSync(new URL(`../assets/figures/${name}`, import.meta.url));

describe('character boards', () => {
  it('are all in the shop, each with its own id', () => {
    expect(CHARACTER_BOARDS.length).toBeGreaterThan(20);
    expect(new Set(CHARACTER_BOARDS.map(c => c.id)).size).toBe(CHARACTER_BOARDS.length);
    for (const c of CHARACTER_BOARDS) {
      const item = itemById(`board-char-${c.id}`)!;
      expect(item).toMatchObject({ kind: 'board', category: 'Characters', name: c.name, price: c.unlock ? 0 : c.price });
      expect(!!item.unlock).toBe(!!c.unlock);
      if (!c.unlock) expect(item.price).toBeGreaterThan(0);
      expect(item.description).toContain(c.art.author);
      expect(characterOf(item.id)).toBe(c);
    }
    expect(characterOf('board-classic')).toBeNull();
    expect(new Set(SHOP.map(i => i.id)).size).toBe(SHOP.length);
  });

  it('keep light and dark squares apart, inside the figure as well as around it', () => {
    for (const c of CHARACTER_BOARDS) {
      const [light, dark] = c.colors;
      const inLight = mix(light, c.ink, c.strength[0]), inDark = mix(dark, c.glow, c.strength[1]);
      expect(lightness(light) - lightness(dark), c.id).toBeGreaterThan(MIN_SQUARE_GAP);
      expect(lightness(inLight) - lightness(inDark), `${c.id} inside the figure`).toBeGreaterThan(MIN_SQUARE_GAP);
      // And the figure is visible on both colours of square.
      expect(Math.abs(lightness(light) - lightness(inLight)), `${c.id} on light squares`).toBeGreaterThan(5);
      expect(Math.abs(lightness(dark) - lightness(inDark)), `${c.id} on dark squares`).toBeGreaterThan(5);
    }
  });

  it('use figures whose bytes, artist, source and licence are recorded', () => {
    const credits = file('LICENSE.md').toString();
    for (const c of CHARACTER_BOARDS) {
      const bytes = file(c.art.file);
      expect(createHash('sha256').update(bytes).digest('hex'), c.id).toBe(c.art.sha256);
      expect(bytes.toString()).not.toMatch(/<script|\bon\w+=|href=|<foreignObject/i);
      expect(c.art.source).toMatch(/^https:\/\/game-icons\.net\//);
      expect(c.art.license).toMatch(/CC.BY.3\.0/);
      expect(credits).toContain(c.art.author);
      for (const m of [c.light, c.dark]) expect(existsSync(new URL(`../src/web/looks/${m}.svg`, import.meta.url)), m).toBe(true);
      expect(figureFile(c, 'light')).toBe(`/figures/${c.id}-light.svg`);
    }
    const used = new Set(CHARACTER_BOARDS.map(c => c.art.file));
    expect(readdirSync(new URL('../assets/figures/', import.meta.url)).filter(f => f.endsWith('.svg') && !used.has(f))).toEqual([]);
  });
});
