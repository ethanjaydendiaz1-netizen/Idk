// The seat key of each online game you play. It is the only proof that you are the player: it stays in this browser and is sent
// only to this site, with your moves.
const SEAT = 'ucrn-play-seat:', DONE = 'ucrn-play-done';
/** How many finished games to remember as finished. */
const KEEP_DONE = 500;

export const seatKey = (id: string) => `${SEAT}${id}`;
export const tokenOf = (id: string) => localStorage.getItem(seatKey(id));

export const overGames = (): string[] => { try { const v = JSON.parse(localStorage.getItem(DONE) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
/** Remembers that a game is over, so it is not asked about again. Its seat key stays: a review or report still needs it. */
export function finishedGame(id: string): void {
  const list = overGames();
  if (!list.includes(id)) localStorage.setItem(DONE, JSON.stringify([...list, id].slice(-KEEP_DONE)));
}

/** The seats in games not known to be over. */
export function openSeats(keys: string[], over: string[]): string[] {
  const finished = new Set(over);
  return keys.filter(k => k.startsWith(SEAT)).map(k => k.slice(SEAT.length)).filter(id => /^pg_[a-f0-9]+$/.test(id) && !finished.has(id));
}
