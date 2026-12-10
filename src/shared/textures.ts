// Boards made from Poly Haven textures (CC0), added by the site owner with `node scripts/fetch-assets.mjs polyhaven-board <id>`.
// The files live in assets/textures, are checked against their SHA-256 at build time and served from this site's own origin.
import manifest from '../../assets/textures/manifest.json';

export interface TextureBoard { id: string; name: string; authors: string[]; license: string; source: string; price: number; sha256: string; bytes: number }
export const TEXTURE_BOARDS = manifest as TextureBoard[];
export const textureOf = (itemId: string) => itemId.startsWith('board-tex-') ? TEXTURE_BOARDS.find(t => `board-tex-${t.id}` === itemId) ?? null : null;
export const textureFile = (id: string) => `/textures/${id}.jpg`;
