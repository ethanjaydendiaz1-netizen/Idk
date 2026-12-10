// Piece sets drawn by other people, copied unchanged from the Lichess source (github.com/lichess-org/lila, public/piece/<id>) and
// served by this site from assets/pieces. Only sets whose licence allows redistribution, including commercial use, are here: the
// Lichess sets under CC BY-NC-SA and the "freeware" or unlicensed ones are left out. Each file's SHA-256 is pinned in
// assets/pieces/hashes.json and checked by build.mjs. Attribution and licence texts: assets/pieces/LICENSES.md.

export interface PieceSet { id: string; name: string; author: string; license: string; licenseUrl: string; price: number; description: string }

export const PIECE_SETS: PieceSet[] = [
  { id: 'cburnett', name: 'Cburnett', author: 'Colin M.L. Burnett', license: 'GPL-2.0-or-later', licenseUrl: 'https://www.gnu.org/licenses/gpl-2.0.txt', price: 120, description: 'The clean classic drawn for Wikipedia.' },
  { id: 'merida', name: 'Merida', author: 'Armando Hernandez Marroquin', license: 'GPL-2.0-or-later', licenseUrl: 'https://www.gnu.org/licenses/gpl-2.0.txt', price: 150, description: 'The tournament-book look of printed diagrams.' },
  { id: 'chessnut', name: 'Chessnut', author: 'Alexis Luengas', license: 'Apache-2.0', licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0', price: 150, description: 'Soft shading and rounded forms.' },
  { id: 'pirouetti', name: 'Pirouetti', author: 'pirouetti', license: 'AGPL-3.0-or-later', licenseUrl: 'https://www.gnu.org/licenses/agpl-3.0.txt', price: 150, description: 'Light, modern and a little playful.' },
  { id: 'spatial', name: 'Spatial', author: 'Maurizio Monge', license: 'MIT', licenseUrl: 'https://github.com/maurimo/chess-art/blob/main/LICENSE', price: 200, description: 'Lit like carved objects on a table.' },
  { id: 'celtic', name: 'Celtic', author: 'Maurizio Monge', license: 'MIT', licenseUrl: 'https://github.com/maurimo/chess-art/blob/main/LICENSE', price: 250, description: 'Knotwork and old-world shapes.' },
  { id: 'fantasy', name: 'Fantasy', author: 'Maurizio Monge', license: 'MIT', licenseUrl: 'https://github.com/maurimo/chess-art/blob/main/LICENSE', price: 400, description: 'A painted court: crowned kings, armoured knights.' },
  { id: 'papercut', name: 'Papercut', author: 'Nikolay Anzarov', license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', price: 250, description: 'Layered paper cut-outs.' },
  { id: 'totoy', name: 'Totoy', author: 'Kosal Sen', license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', price: 200, description: 'Friendly toy-like figures.' },
  { id: 'kiwen-suwi', name: 'Kiwen suwi', author: 'neverRare', license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', price: 200, description: 'Smooth stones with signs.' },
  { id: 'mpchess', name: 'MPChess', author: 'Maxime Chupin', license: 'GPL-3.0-or-later', licenseUrl: 'https://www.gnu.org/licenses/gpl-3.0.txt', price: 120, description: 'Crisp line art.' },
  { id: 'shapes', name: 'Shapes', author: 'flugsio', license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', price: 80, description: 'Pure geometry: circles, squares and triangles.' },
  { id: 'rhosgfx', name: 'RhosGFX', author: 'RhosGFX', license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', price: 100, description: 'Bold retro game sprites.' },
  { id: 'pixel', name: 'Pixel', author: 'therealqtpi', license: 'AGPL-3.0-or-later', licenseUrl: 'https://www.gnu.org/licenses/agpl-3.0.txt', price: 100, description: '8-bit pixels.' },
];

// Sets the site owner added with `node scripts/fetch-assets.mjs jsdelivr-pieces …` (checked against jsDelivr's hashes when fetched,
// and against assets/pieces/hashes.json at every build).
import extraSets from '../../assets/pieces/extra-sets.json';
for (const s of extraSets as (PieceSet & { source?: string })[]) if (!PIECE_SETS.some(p => p.id === s.id)) PIECE_SETS.push({ id: s.id, name: s.name, author: s.author, license: s.license, licenseUrl: s.licenseUrl, price: s.price, description: s.description });

export const pieceSetOf = (itemId: string) => itemId.startsWith('pieces-set-') ? PIECE_SETS.find(s => `pieces-set-${s.id}` === itemId) ?? null : null;
/** File names used by every set: w or b, then K Q R B N P. */
export const pieceFile = (set: string, piece: string) => `/pieces/${set}/${piece === piece.toUpperCase() ? 'w' : 'b'}${piece.toUpperCase()}.svg`;
