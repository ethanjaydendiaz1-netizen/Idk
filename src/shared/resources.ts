// What one search may use. Kept apart from schemas.ts so the browser contributor does not download the validator.
/** What every worker offers, so a job asking for nothing more runs anywhere. */
export const DEFAULT_RESOURCES = { threads: 1, hashMb: 16 } as const;
export const RESOURCE_MAX = { threads: 8, hashMb: 1024 } as const;
/** The part of the resources that goes into a job's input: nothing when they are the defaults, so older jobs keep their hashes. */
export const resourcePayload = (r: { threads: number; hashMb: number } | undefined) => ({
  ...(r && r.threads !== DEFAULT_RESOURCES.threads ? { threads: r.threads } : {}),
  ...(r && r.hashMb !== DEFAULT_RESOURCES.hashMb ? { hashMb: r.hashMb } : {}),
});
