// 3D piece sets for the Play page's 3D board. Each one is a glTF binary (.glb) that the site owner downloaded and added with
// `node scripts/add-model.mjs`, which checks the file and its licence and records its SHA-256; build.mjs checks it again and serves it
// from this site's own origin. Sold in the shop as a board mod, `mod-3dset-<id>`.
import manifest from '../../assets/models/manifest.json';

export const PIECE_CODES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'] as const;
export type PieceCode = (typeof PIECE_CODES)[number];
export interface ModelSet {
  id: string; name: string; author: string; license: string; licenseUrl: string; source: string; price: number;
  file: string; sha256: string; bytes: number;
  /** For each piece, the name of the node in the file that draws it. A missing black piece is drawn from the white one, darkened. */
  pieces: Partial<Record<PieceCode, string>>;
  /** Degrees to turn every piece about the vertical axis, so knights face the right way (black pieces get another 180°). */
  turn?: number;
  /** Height of the king in board squares (default 1.5). */
  kingHeight?: number;
}
export const MODEL_SETS = manifest as ModelSet[];
export const modelSetOf = (mods: string[]) => { const id = mods.find(m => m.startsWith('mod-3dset-'))?.slice('mod-3dset-'.length); return MODEL_SETS.find(s => s.id === id) ?? null; };
