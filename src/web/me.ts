// The account behind this browser's reward key, read once and shared by every part of the page that shows it.
import { useEffect, useSyncExternalStore } from 'react';
import { rewardKey, useCosmetics } from './cosmetics.ts';
import { api } from './lib.tsx';
import type { Me } from './rewards.tsx';

const FRESH_MS = 30_000;
let state: { key: string | null; me: Me | null; at: number } = { key: null, me: null, at: 0 };
let asking: { key: string; reply: Promise<void> } | null = null;
const listeners = new Set<() => void>();
const set = (s: typeof state) => { state = s; for (const l of listeners) l(); };

/** Keeps an account the server just sent (after a purchase, for example), so no other part of the page shows an old one. */
export const keepMe = (me: Me) => set({ key: rewardKey(), me, at: Date.now() });

function refresh(key: string): Promise<void> {
  if (asking?.key === key) return asking.reply;
  const reply = api<Me>('/rewards/me', { method: 'POST', body: '{}', headers: { authorization: `Bearer ${key}` } })
    .then(me => { if (rewardKey() === key) set({ key, me, at: Date.now() }); }, () => { if (rewardKey() === key && state.key !== key) set({ key, me: null, at: 0 }); })
    .finally(() => { asking = null; });
  asking = { key, reply };
  return reply;
}

/** The account of this browser's key, or null without a key or until the server answers. */
export function useMe(): Me | null {
  const { key } = useCosmetics();
  const s = useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => state);
  useEffect(() => { if (key && (state.key !== key || Date.now() - state.at > FRESH_MS)) void refresh(key); }, [key]);
  return key && s.key === key ? s.me : null;
}
