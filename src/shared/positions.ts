import { canonicalFen } from './schemas.ts';

/**
 * The identity of a position: piece placement, side to move, castling rights, and the en-passant
 * square only when an en-passant capture is actually legal. The move counters are not part of it,
 * so the same position reached on different move numbers is one position.
 */
export function positionKey(fen: string): string {
  return canonicalFen(fen).split(' ').slice(0, 4).join(' ');
}

/** One line of a dataset export. The checksum of a dataset is the SHA-256 of all its lines in order. */
export function exportLine(item: { seq: number; fen: string; key: string; note: string }): string {
  let note: unknown = null;
  if (item.note) { try { note = JSON.parse(item.note); } catch { note = item.note; } }
  return `${JSON.stringify({ seq: item.seq, fen: item.fen, key: item.key, note })}\n`;
}

export const MAX_IMPORT = 500;
export const MAX_DATASET = 2000;
