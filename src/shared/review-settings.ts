// Settings for game review, the evaluation bar and the coach: which engine, how many threads, how much hash, how long
// to search each position and how many lines. Review always searches at full strength: a weakened engine (Skill Level,
// UCI_Elo) would misjudge the moves it is meant to judge, so "strength" here is the search limit.
//
// The limits below are what this page lets you ask for. Deep review (a perk) raises them. They are a convenience gate in
// your own browser, not a security boundary: the review runs on your device and changes nothing on the server.

export type ReviewLimitType = 'nodes' | 'depth' | 'movetime';
export interface ReviewSettings {
  /** 'auto' (the best approved Stockfish build, else the student engine), 'student', or an approved build id. */
  engine: string;
  threads: number;
  hashMb: number;
  limit: { type: ReviewLimitType; value: number };
  /** Engine lines per position. Two or more let review find "great" moves (only one good move). */
  lines: number;
}

export const REVIEW_DEFAULTS: ReviewSettings = { engine: 'auto', threads: 1, hashMb: 32, limit: { type: 'nodes', value: 150_000 }, lines: 2 };

/** What the settings offer: 1 to 8 threads, and hash in steps from 16 MB to 512 MB. */
export const THREAD_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const HASH_CHOICES = [16, 32, 64, 128, 256, 512] as const;

export interface ReviewCaps { threads: number; hashMb: number; nodes: number; depth: number; movetime: number; lines: number }
/** Without Deep review, and with it. */
export const REVIEW_CAPS: Record<'standard' | 'deep', ReviewCaps> = {
  standard: { threads: 2, hashMb: 64, nodes: 1_000_000, depth: 20, movetime: 2_000, lines: 2 },
  deep: { threads: 8, hashMb: 512, nodes: 20_000_000, depth: 40, movetime: 20_000, lines: 5 },
};

export interface EngineFacts {
  /** Can it use more than one thread here (a threaded build on a cross-origin isolated page)? */
  threaded: boolean;
  /** Logical processors this device reports (navigator.hardwareConcurrency). */
  cores: number;
  /** The student engine has no hash or threads option and gives one line. */
  student: boolean;
}

const int = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.min(hi, Math.max(lo, n));
};

/** Brings any stored or typed settings inside what this engine, this device and the caps allow. */
export function clampSettings(s: Partial<ReviewSettings> | null | undefined, caps: ReviewCaps, e: EngineFacts): ReviewSettings {
  const d = REVIEW_DEFAULTS;
  const type: ReviewLimitType = s?.limit && ['nodes', 'depth', 'movetime'].includes(s.limit.type) ? s.limit.type : d.limit.type;
  const max = type === 'nodes' ? caps.nodes : type === 'depth' ? caps.depth : caps.movetime;
  const min = type === 'nodes' ? 1_000 : type === 'depth' ? 1 : 50;
  const fallback = type === d.limit.type ? d.limit.value : type === 'depth' ? 14 : 500;
  // Not limited by this device's cores: more threads than cores is allowed, it just rarely helps.
  const maxThreads = e.student || !e.threaded ? 1 : caps.threads;
  return {
    engine: typeof s?.engine === 'string' && s.engine.length <= 64 ? s.engine : d.engine,
    threads: int(s?.threads, 1, maxThreads, d.threads),
    // The largest step at or below what was asked, within the cap.
    hashMb: e.student ? d.hashMb : HASH_CHOICES.reduce((best, h) => (h <= Math.min(caps.hashMb, int(s?.hashMb, 16, 1 << 20, d.hashMb)) ? h : best), 16 as number),
    limit: { type, value: int(s?.limit?.value, min, max, fallback) },
    lines: e.student ? 1 : int(s?.lines, 1, caps.lines, d.lines),
  };
}

/** How long one position may take before it counts as stuck, in ms. */
export function wallTimeout(s: ReviewSettings): number {
  if (s.limit.type === 'movetime') return s.limit.value * 3 + 10_000;
  return 300_000;
}

export const settingsKey = (s: ReviewSettings) => `${s.engine}|t${s.threads}|h${s.hashMb}|${s.limit.type}${s.limit.value}|l${s.lines}`;

export function describeSettings(s: ReviewSettings, student: boolean): string {
  const limit = s.limit.type === 'nodes' ? `${s.limit.value.toLocaleString('en')} nodes` : s.limit.type === 'depth' ? `depth ${s.limit.value}` : `${(s.limit.value / 1000).toLocaleString('en')} s`;
  return student ? `${limit} a position, 1 line` : `${limit} a position, ${s.lines} line${s.lines === 1 ? '' : 's'}, ${s.threads} thread${s.threads === 1 ? '' : 's'}, ${s.hashMb} MB hash`;
}
