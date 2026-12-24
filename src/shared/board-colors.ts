// The two square colours of each board without a photo texture, for places that cannot draw its material: the 3D board and swatches.
// The board's own styles are in src/web/looks.css and app.css.
export const BOARD_COLORS: Record<string, [light: string, dark: string]> = {
  'board-classic': ['#b9c3d0', '#6b7a90'], 'board-tournament': ['#eeeed2', '#769656'], 'board-walnut': ['#e3c79f', '#7a4e2d'],
  'board-marble': ['#e8e6e1', '#8d8b87'], 'board-ocean': ['#cfe8ef', '#2f6f8f'], 'board-midnight': ['#4a5260', '#232831'],
  'board-ivory': ['#f7efe0', '#221d1a'], 'board-royal': ['#e8c870', '#4e2580'], 'board-throne': ['#e2bb5e', '#7a1222'],
  'board-glass': ['#d6e6f7', '#6a8db5'], 'board-lux-rosewood': ['#ecd3a4', '#7d2f1d'], 'board-lux-walnut': ['#ecd3a4', '#5b3a22'],
  'board-lux-carrara': ['#f4f2ee', '#3e4147'], 'board-lux-malachite': ['#efe9de', '#0f6b45'], 'board-lux-lapis': ['#f4f2ee', '#1b3a92'],
  'board-lux-leather': ['#9c5d2f', '#511519'], 'board-lux-gold': ['#d4a843', '#3e4147'], 'board-lux-diagram': ['#efe3c4', '#b9a27c'],
  'board-lux-grandmaster': ['#f4f2ee', '#3e4147'], 'board-lux-ebony': ['#ecd9a0', '#231912'], 'board-lux-zebra': ['#d9bd8c', '#231912'],
  'board-lux-olive': ['#cbb27e', '#5b3a22'], 'board-lux-cherry': ['#f2e6cf', '#9a4a2c'], 'board-lux-teak': ['#d9c27a', '#a8743f'],
  'board-lux-travertine': ['#e6d8bd', '#3c434b'], 'board-lux-granite': ['#f6f5f2', '#8e8a86'], 'board-lux-sandstone': ['#d9b77f', '#3c434b'],
  'board-lux-verde': ['#f6f5f2', '#2d5a43'], 'board-lux-rosso': ['#f6f5f2', '#8a2a2a'], 'board-lux-noir': ['#f6f5f2', '#16161a'],
  'board-lux-terrazzo': ['#ece6dc', '#3c434b'], 'board-lux-amethyst': ['#f4efe7', '#5b2d86'], 'board-lux-rosequartz': ['#f1c6cf', '#0e0d12'],
  'board-lux-turquoise': ['#f6f5f2', '#3fb4ae'], 'board-lux-tigerseye': ['#ecd9a0', '#8b5a1c'], 'board-lux-emerald': ['#f4efe7', '#0f6b45'],
  'board-lux-sapphire': ['#f4efe7', '#163c9c'], 'board-lux-ruby': ['#f4efe7', '#9b1028'], 'board-lux-obsidian': ['#f4efe7', '#0e0d12'],
  'board-lux-baize': ['#cfe0c3', '#1f5e3a'], 'board-lux-denim': ['#e9e1d0', '#2f4f7a'], 'board-lux-navy': ['#e7d6b3', '#1d2c4b'],
  'board-lux-washi': ['#f3ecdf', '#3c434b'], 'board-lux-chalk': ['#e9e1d0', '#2b3a33'], 'board-lux-ice': ['#cfe9f6', '#4c84aa'],
  'board-lux-blueprint': ['#2f5f9e', '#1d3f72'], 'board-lux-neon': ['#16122a', '#0b0916'], 'board-lux-sunset': ['#ffe1c4', '#8b5fa8'],
  'board-lux-mint': ['#e3f6ec', '#f19c8c'], 'board-lux-contrast': ['#ffffff', '#4d5966'], 'board-lux-artdeco': ['#efe2bf', '#111014'],
};
