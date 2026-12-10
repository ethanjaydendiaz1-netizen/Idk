// Writes the board textures in src/web/looks/ from the recipes below: SVG noise filters, no images, nothing downloaded.
// Run `node scripts/gen-looks.mjs` after changing a recipe; the output is committed, and the build inlines it as data: URLs.
// The first textures (maple, rosewood, carrara, …) were tuned by hand and are not regenerated here.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../src/web/looks');
const rgb = hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3));
const head = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="2 2 252 252">';
/** One noise layer: turbulence, coloured `ink`, with alpha shaped by a transfer table. */
function layer(id, { type = 'fractalNoise', freq, octaves = 4, seed = 1, ink, table, slope }) {
  const [r, g, b] = rgb(ink);
  const alpha = slope ? `<feFuncA type="linear" slope="${slope[0]}" intercept="${slope[1]}"/>` : `<feFuncA type="table" tableValues="${table}"/>`;
  return `<filter id="${id}" x="0" y="0" width="100%" height="100%"><feTurbulence type="${type}" baseFrequency="${freq}" numOctaves="${octaves}" seed="${seed}" stitchTiles="stitch"/>`
    + `<feColorMatrix type="matrix" values="0 0 0 0 ${r}  0 0 0 0 ${g}  0 0 0 0 ${b}  1 0 0 0 0"/><feComponentTransfer>${alpha}</feComponentTransfer></filter><rect width="256" height="256" filter="url(#${id})"/>`;
}
const svg = (base, ...layers) => `${head}<rect width="256" height="256" fill="${base}"/>${layers.map((l, i) => layer(`l${i}`, l)).join('')}${''}</svg>`;

// Recipes by material.
const wood = (base, ink, seed, cloud) => svg(base, { freq: '0.02', octaves: 3, seed: seed + 50, ink: cloud, table: '0 .35 0 .3' },
  { freq: '0.006 0.45', octaves: 3, seed, ink, table: '0 .65 0 .45 0 .7 0 .5 0 .6 0' });
const marble = (base, vein, seed, cloud, strength = '.75 .3 .08 0 0 0 0 0 0 0') => svg(base, { freq: '0.01', octaves: 3, seed: seed + 9, ink: cloud, slope: [0.45, 0] },
  { type: 'turbulence', freq: '0.007', octaves: 5, seed, ink: vein, table: strength });
const banded = (base, ink, seed, light) => svg(base, { freq: '0.006 0.013', octaves: 3, seed, ink, table: '0 .75 0 .7 0 .75 0 .7 0 .75 0 .7 0' },
  { freq: '0.012 0.02', octaves: 2, seed: seed + 3, ink: light, table: '0 0 .35 0 0 .3 0 0' });
const speckled = (base, chips, seed, size = '0.35', fine = '#000000') => svg(base, { freq: '0.05', octaves: 3, seed: seed + 1, ink: fine, table: '.12 .05 0 .08 .15' },
  ...chips.map((c, i) => ({ freq: size, octaves: 1, seed: seed + 7 * i, ink: c, slope: [22, -15.4 - i * 0.5] })));
const cloth = (base, ink, seed, f = '0.8 0.08') => svg(base, { freq: f, octaves: 2, seed, ink, table: '0 .28 0 .3 0' }, { freq: '0.04', octaves: 3, seed: seed + 2, ink, table: '0 .18 0 .12' });
const gem = (base, ink, light, seed) => svg(base, { freq: '0.012', octaves: 4, seed, ink, table: '.6 .2 0 0 .1 .35' },
  { type: 'turbulence', freq: '0.01', octaves: 4, seed: seed + 4, ink: light, table: '.55 .2 0 0 0 0 0 0' });

const RECIPES = {
  ebony: wood('#231912', '#0b0705', 3, '#3d2a1c'), boxwood: wood('#ecd9a0', '#b8964d', 4, '#f6e7bb'),
  zebra: svg('#d9bd8c', { freq: '0.004 0.06', octaves: 2, seed: 5, ink: '#3b2614', table: '0 .9 0 0 .85 0 0 .9 0 0 .8 0' }),
  olive: svg('#cbb27e', { type: 'turbulence', freq: '0.02 0.03', octaves: 4, seed: 6, ink: '#5d4423', table: '.85 .45 .1 0 0 0 0' }, { freq: '0.006 0.3', octaves: 2, seed: 7, ink: '#7c6438', table: '0 .3 0 .25 0' }),
  cherry: wood('#9a4a2c', '#4f1d0e', 8, '#b8613b'), birch: wood('#f2e6cf', '#c9b48f', 9, '#fbf4e6'),
  teak: wood('#a8743f', '#5a3816', 10, '#c48c52'), bamboo: svg('#d9c27a', { freq: '0.003 0.5', octaves: 2, seed: 11, ink: '#9c7f35', table: '0 .4 0 .3 0' }, { freq: '0.25 0.004', octaves: 1, seed: 12, ink: '#7a6024', slope: [9, -7.6] }),
  travertine: svg('#e6d8bd', { freq: '0.004 0.04', octaves: 4, seed: 13, ink: '#b39a73', table: '0 .5 0 0 .35 0 .45' }, { freq: '0.2', octaves: 2, seed: 14, ink: '#8d7552', slope: [10, -7.9] }),
  slate: cloth('#3c434b', '#1c2126', 15, '0.02 0.3'), granite: speckled('#8e8a86', ['#2a2826', '#e8e4dd', '#6b4f45'], 16),
  sandstone: svg('#d9b77f', { freq: '0.003 0.08', octaves: 4, seed: 17, ink: '#a5733e', table: '0 .45 .1 .35 0 .4' }, { freq: '0.6', octaves: 1, seed: 18, ink: '#7d5730', table: '0 .25 0' }),
  verde: marble('#2d5a43', '#d9efe2', 19, '#173a29'), rosso: marble('#8a2a2a', '#f2d6cc', 20, '#5c1414'), noir: marble('#16161a', '#e7d9a8', 21, '#2a2a33'),
  bianco: marble('#f6f5f2', '#9aa0a8', 22, '#e7e6e1', '.55 .2 .05 0 0 0 0 0 0 0'),
  terrazzo: speckled('#ece6dc', ['#c1503f', '#2f6f73', '#e0b44b', '#6b6b6b'], 23, '0.08'),
  amethyst: gem('#5b2d86', '#2c1046', '#d6b8f5', 24), rosequartz: gem('#f1c6cf', '#d998a8', '#fff2f4', 25),
  turquoise: svg('#3fb4ae', { type: 'turbulence', freq: '0.02', octaves: 4, seed: 26, ink: '#3b2c22', table: '.9 .25 0 0 0 0 0 0 0 0' }, { freq: '0.02', octaves: 3, seed: 27, ink: '#1f7f86', table: '0 .4 0 .3' }),
  tigerseye: svg('#8b5a1c', { freq: '0.002 0.09', octaves: 3, seed: 28, ink: '#f0b54a', table: '0 .8 0 .7 0 .85 0 .7 0' }, { freq: '0.003 0.1', octaves: 2, seed: 29, ink: '#3b2207', table: '0 .5 0 .4 0' }),
  emerald: gem('#0f6b45', '#033221', '#8ff0c0', 30), sapphire: gem('#163c9c', '#071a52', '#9fbaff', 31), ruby: gem('#9b1028', '#4a0412', '#ff9fb0', 32),
  pearl: svg('#f4efe7', { freq: '0.008', octaves: 3, seed: 33, ink: '#d7e2f2', table: '0 .5 0 .4 0' }, { freq: '0.01', octaves: 3, seed: 34, ink: '#f2d8e2', table: '0 0 .45 0 .35 0' }),
  obsidian: gem('#0e0d12', '#000000', '#5b4f7a', 35),
  baize: cloth('#1f5e3a', '#0c2e1b', 36, '0.9 0.9'), baizelight: cloth('#cfe0c3', '#8fae7f', 37, '0.9 0.9'),
  denim: cloth('#2f4f7a', '#18283f', 38, '0.9 0.12'), linen: cloth('#e9e1d0', '#b9ab8c', 39, '0.6 0.06'),
  navyleather: svg('#1d2c4b', { freq: '0.1', octaves: 4, seed: 40, ink: '#0a1224', table: '0 .55 0 .6 .1 .5 0 .55' }),
  creamleather: svg('#e7d6b3', { freq: '0.1', octaves: 4, seed: 41, ink: '#a68a5b', table: '0 .45 0 .5 .1 .4 0 .45' }),
  washi: svg('#f3ecdf', { freq: '0.006 0.06', octaves: 3, seed: 42, ink: '#c9b99b', table: '0 .25 0 .3 0' }, { type: 'turbulence', freq: '0.05', octaves: 2, seed: 43, ink: '#d6c7a8', table: '.4 0 0 0 0 0' }),
  ice: svg('#cfe9f6', { type: 'turbulence', freq: '0.012', octaves: 4, seed: 44, ink: '#ffffff', table: '.9 .3 0 0 0 0 0' }, { freq: '0.02', octaves: 3, seed: 45, ink: '#7fb3d4', table: '0 .35 0 .25' }),
  glacier: svg('#4c84aa', { type: 'turbulence', freq: '0.012', octaves: 4, seed: 46, ink: '#d9f1ff', table: '.8 .25 0 0 0 0 0' }, { freq: '0.02', octaves: 3, seed: 47, ink: '#21506f', table: '0 .4 0 .3' }),
  chalk: svg('#2b3a33', { freq: '0.03', octaves: 4, seed: 48, ink: '#c9d6cf', table: '0 .12 0 .08 .15' }),
};

for (const [name, text] of Object.entries(RECIPES)) writeFileSync(join(OUT, `${name}.svg`), text + '\n');
console.log(`wrote ${Object.keys(RECIPES).length} textures to ${OUT}`);
