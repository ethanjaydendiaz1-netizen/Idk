// Rule presets for the game generations researched in docs/RESEARCH.md §8.
// Only the original game is official; the numbered sequels found on game
// portals are third-party remakes whose rules differ from site to site, so
// each preset encodes the rules the sources agree on and nothing more.
// Mechanics shared by all: random maze, one-hit kills, ricochet, 5 shells.

export const RULESETS = {
  classic: {
    label: 'Classic (2008 Flash era)',
    note: 'Original arsenal: gatling, laser, death ray, RC missile, frag bomb, homing missile, booby traps. 2–3 tanks.',
    maxTanks: 3,
    cfg: { powerupTypes: ['gatling', 'laser', 'deathray', 'rc', 'frag', 'homing', 'mine'] },
  },
  sequel: {
    label: 'Sequel (portal "2")',
    note: 'Same physics and crates with the classic arsenal, a computer tank, up to 4 players.',
    maxTanks: 4,
    cfg: { powerupTypes: ['gatling', 'laser', 'deathray', 'homing', 'rc', 'frag', 'mine'], powerupInterval: [5, 10] },
  },
  levels: {
    label: 'Level-based (portal "3")',
    note: 'Rockets, scatter bombs and a double cannon; 1–3 players. Modelled as homing, frag and double.',
    maxTanks: 3,
    cfg: { powerupTypes: ['homing', 'frag', 'double', 'laser', 'gatling'] },
  },
  quad: {
    label: 'Four-player (portal "4")',
    note: '1–4 players, computer opponent on Normal or Hard, missiles and lasers.',
    maxTanks: 4,
    cfg: { powerupTypes: ['laser', 'homing', 'rc', 'gatling', 'shield'] },
  },
  modern: {
    label: 'Modern (current HTML5 game)',
    note: 'Laser, double barrel, shotgun, homing missile, booby traps, shield.',
    maxTanks: 4,
    cfg: { powerupTypes: ['laser', 'double', 'shotgun', 'homing', 'mine', 'shield'] },
  },
  plain: {
    label: 'Bullets only',
    note: 'No power-ups: pure ricochet duel.',
    maxTanks: 4,
    cfg: { powerups: false },
  },
};

export const RULESET_KEYS = Object.keys(RULESETS);
