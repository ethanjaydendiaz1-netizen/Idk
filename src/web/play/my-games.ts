// The online games this browser has a seat in, and whose turn it is in each.
import { useEffect, useState } from 'react';
import type { VariantId } from '../../shared/variants.ts';
import { api } from '../lib.tsx';
import { finishedGame, openSeats, overGames, tokenOf } from './seats.ts';

/** How many games to ask the server about at once. */
const ASK = 10;

export interface MyGame { id: string; variant: VariantId; status: 'open' | 'active'; opponent: string | null; yourTurn: boolean; rated: boolean }
interface View { status: string; variant: VariantId; you: 'white' | 'black' | null; turn: string; rated: boolean; white: { name: string | null }; black: { name: string | null } }

/** Your games that are waiting or being played, the ones waiting for your move first. */
export function useMyGames(): MyGame[] {
  const [games, set] = useState<MyGame[]>([]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const out: MyGame[] = [];
      await Promise.all(openSeats(Object.keys(localStorage), overGames()).slice(-ASK).map(async id => {
        try {
          const g = await api<View>(`/play/games/${id}`, { headers: { authorization: `Bearer ${tokenOf(id)}` } });
          if (g.status === 'open' || g.status === 'active') out.push({ id, variant: g.variant, status: g.status, rated: g.rated, yourTurn: g.status === 'active' && g.turn === g.you, opponent: g.you ? g[g.you === 'white' ? 'black' : 'white'].name : null });
          else finishedGame(id);
        } catch (e) { if ((e as { status?: number }).status === 404) finishedGame(id); }
      }));
      if (live) set(out.sort((a, b) => Number(b.yourTurn) - Number(a.yourTurn) || Number(b.status === 'active') - Number(a.status === 'active') || a.id.localeCompare(b.id)));
    };
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15_000);
    return () => { live = false; clearInterval(t); };
  }, []);
  return games;
}
