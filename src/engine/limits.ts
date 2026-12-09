// Shared with the server schema, without pulling the validation library into the browser.
export type SearchLimit = { type: 'nodes' | 'depth' | 'movetime'; value: number };
export const LIMIT_MAX = { nodes: 100_000_000, depth: 60, movetime: 60_000 } as const;
export const searchLimitValid = (l: SearchLimit) => l.type in LIMIT_MAX && Number.isInteger(l.value) && l.value > 0 && l.value <= LIMIT_MAX[l.type];
