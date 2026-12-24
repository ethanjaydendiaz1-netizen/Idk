// Single source of truth for what the API accepts. Used by the server and for UI choices.
import { z } from 'zod';
import { parseFen, makeFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';

import { CATEGORIES, ENVIRONMENTS, KINDS } from './labels.ts';
import { MIN_PAIRS as SPRT_MIN_PAIRS } from './sprt.ts';
import { LIMIT_MAX } from '../engine/limits.ts';
import { MAX_PLIES } from './game.ts';
import { canonicalJson } from './canonical.ts';
import { DEFAULT_RESOURCES, RESOURCE_MAX } from './resources.ts';
import { HEX_COLOR, PLAY_STAKES, REWARD_KEY } from './rewards.ts';
export { canonicalJson, DEFAULT_RESOURCES, RESOURCE_MAX };
export { resourcePayload } from './resources.ts';
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

// Rejects control characters so no stored value can smuggle a newline into a UCI command or log line.
export const line = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/, 'must be a single line of text');
export const required = (max: number) => line(max).min(1, 'is required');
export const prose = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/, 'contains control characters');
const httpsUrl = z.string().max(300).url().regex(/^https:\/\//, 'must start with https://');

export const engineInput = z.strictObject({
  name: required(80),
  description: prose(1000).default(''),
  developer: line(120).default(''),
  category: z.enum(keys(CATEGORIES)),
  repositoryUrl: z.union([httpsUrl, z.literal('')]).default(''),
  license: required(80),
});

export const NATIVE_MAX_BYTES = 300_000_000;
/** The desktop worker runs one binary and passes it nothing else, so a native build is exactly that. */
export const isNativeFiles = (files: { role: string; sizeBytes: number }[]) =>
  files.filter(f => f.role === 'binary').length === 1 && files.every(f => f.role === 'binary' || f.role === 'license') && files.every(f => f.role !== 'binary' || f.sizeBytes <= NATIVE_MAX_BYTES);

export const buildFile = z.strictObject({
  path: required(160).regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/, 'must be a relative file path')
    .refine(p => !p.split('/').some(s => s === '..' || s === '.'), 'must not contain . or .. segments'),
  role: z.enum(['loader', 'binary', 'network', 'license']),
  sizeBytes: z.number().int().positive().max(2_000_000_000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, 'must be 64 lowercase hex characters'),
});

export const versionInput = z.strictObject({
  version: required(40),
  build: z.strictObject({
    label: required(60),
    environment: z.enum(keys(ENVIRONMENTS)),
    platforms: required(200),
    requirements: prose(500).default(''),
    provenance: required(500),
    status: z.enum(['planned', 'registered']),
    files: z.array(buildFile).max(8).default([]),
  }).refine(b => b.status === 'planned' || b.files.length > 0, { message: 'a registered build needs at least one file with its hash', path: ['files'] })
    .refine(b => new Set(b.files.map(f => f.path)).size === b.files.length, { message: 'file paths must be unique', path: ['files'] })
    .refine(b => b.environment !== 'native' || b.status === 'planned' || isNativeFiles(b.files), { message: `a native build is one self-contained binary (role "binary", at most ${NATIVE_MAX_BYTES / 1e6} MB), with licence files if you like, and nothing else`, path: ['files'] }),
});

/** Returns the canonical FEN, or throws with a reason. */
export function canonicalFen(input: string): string {
  const setup = parseFen(input.trim());
  if (setup.isErr) throw new Error('is not a valid FEN');
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) throw new Error('is not a legal position');
  return makeFen(pos.value.toSetup());
}
const fen = line(120).transform((v, ctx) => {
  try { return canonicalFen(v); }
  catch (e) { ctx.addIssue({ code: 'custom', message: (e as Error).message }); return z.NEVER; }
});

export const searchLimit = z.strictObject({
  type: z.enum(['nodes', 'depth', 'movetime']),
  value: z.number().int().positive(),
}).refine(l => l.value <= LIMIT_MAX[l.type], { message: 'is above the allowed maximum', path: ['value'] });

export const resourcesInput = z.strictObject({
  threads: z.number().int().min(1).max(RESOURCE_MAX.threads).default(DEFAULT_RESOURCES.threads),
  hashMb: z.number().int().min(DEFAULT_RESOURCES.hashMb).max(RESOURCE_MAX.hashMb).default(DEFAULT_RESOURCES.hashMb),
});
/** Stop a match early once the evidence settles "A is better by at least elo1" or "A is not better by more than elo0". */
export const sprtInput = z.strictObject({
  elo0: z.number().min(-200).max(200),
  elo1: z.number().min(-200).max(200),
  alpha: z.number().min(0.001).max(0.25).default(0.05),
  beta: z.number().min(0.001).max(0.25).default(0.05),
}).refine(v => v.elo0 < v.elo1, { message: 'elo0 must be below elo1', path: ['elo1'] });
export const experimentInput = z.strictObject({
  kind: z.enum(keys(KINDS)),
  name: required(120),
  description: prose(2000).default(''),
  researchQuestion: prose(500).default(''),
  engines: z.array(z.strictObject({ buildId: required(40), limit: searchLimit })).max(4).default([]),
  positions: z.array(fen).max(100).default([]),
  /** At most 500, or 2,000 for a match with a sequential test (checked below), which may stop long before that. */
  games: z.number().int().min(0).max(2000).default(0),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullable().default(null),
  multipv: z.number().int().min(1).max(5).default(1),
  /** How many different workers should each compute every job. */
  replicas: z.number().int().min(1).max(3).default(1),
  /** Analysis only: compare two engine entries position by position (the disagreement lab). */
  compare: z.boolean().default(false),
  /**
   * Match only: random legal moves played after each opening, fixed by the seed and the pair, so every pair is a different game.
   * Absent means none, and then the option is left out of the configuration hash.
   */
  randomPlies: z.number().int().min(1).max(8).optional(),
  /** Match only: a sequential test that may end the match before every game is played. */
  sprt: sprtInput.optional(),
  /**
   * Match with a sequential test only: when it accepts H1, a confirmation match is created and started automatically, with every
   * search limit multiplied by `factor` and a new seed (so new openings when random moves are on). If that also accepts H1, the
   * result is recorded as a breakthrough. Absent means a single match, as before.
   */
  confirm: z.strictObject({ factor: z.number().int().min(2).max(16) }).optional(),
  /** Who proposed the change being tested, shown with a breakthrough. Free text, not verified. */
  author: z.string().trim().min(1).max(80).regex(/^[^<>\u0000-\u001f]*$/, 'must not contain < > or control characters').optional(),
  /**
   * The largest share of this experiment's games one worker may take (0.05 to 1). Absent means no limit, as before. Below 1, the
   * games need several workers, so no single machine decides the result. Each worker may always take at least 8 games.
   */
  maxWorkerShare: z.number().min(0.05).max(1).optional(),
  /** Threads and hash memory for every search. Only desktop workers whose owner allows that much will take such jobs. */
  resources: resourcesInput.default({ threads: DEFAULT_RESOURCES.threads, hashMb: DEFAULT_RESOURCES.hashMb }),
});
export type ExperimentInput = z.infer<typeof experimentInput>;

/** What is still missing before an experiment counts as configured. Empty means configured. */
export function missingConfig(e: ExperimentInput): string[] {
  const out: string[] = [];
  const need = e.kind === 'match' ? 2 : 1;
  if (e.engines.length < need) out.push(need === 2 ? 'two engine builds' : 'an engine build');
  if (e.kind === 'analysis' && e.positions.length === 0) out.push('at least one position');
  if (e.kind !== 'analysis' && e.games === 0) out.push('a number of games');
  if (e.games > 500 && !(e.kind === 'match' && e.sprt)) out.push('at most 500 games, or a sequential test for up to 2,000');
  if (e.kind === 'match' && e.engines.length > 2) out.push('exactly two engine entries');
  if (e.compare) {
    if (e.kind !== 'analysis') out.push('the type position analysis, because only that can be compared');
    if (e.engines.length !== 2) out.push('exactly two engine entries');
    else if (canonicalJson(e.engines[0]) === canonicalJson(e.engines[1])) out.push('two engine entries that differ in build or limit');
    if (e.replicas !== 1) out.push('one run per job');
  }
  if (e.randomPlies !== undefined && e.kind !== 'match') out.push('the type engine match, because only matches use random opening moves');
  if (e.kind === 'match' && e.games % 2 !== 0) out.push('an even number of games, so colours balance');
  if (e.confirm && (e.kind !== 'match' || !e.sprt)) out.push('a match with a sequential test, because only that can be confirmed');
  if (e.sprt) {
    if (e.kind !== 'match') out.push('the type engine match, because only a match can be stopped by a sequential test');
    else if (e.games < 2 * SPRT_MIN_PAIRS) out.push(`at least ${2 * SPRT_MIN_PAIRS} games, because the test decides nothing before ${SPRT_MIN_PAIRS} pairs`);
  }
  return out;
}

/** What an administrator's browser reports after running a build's self-test. */
export const approvalInput = z.strictObject({
  idName: required(120),
  uciOptions: z.array(line(100)).max(100),
  capabilities: z.strictObject({
    multipv: z.boolean(), searchmoves: z.boolean(), wdl: z.boolean(),
    limits: z.array(z.enum(['nodes', 'depth', 'movetime'])).min(1).max(3),
    repeatable: z.enum(['exact', 'no', 'unknown']),
  }),
});

const token = z.string().min(1).max(60);
export const registerInput = z.strictObject({
  kind: z.enum(['browser', 'desktop']),
  buildsSupported: z.array(token).min(1).max(20),
  crossOriginIsolated: z.boolean(),
  threads: z.number().int().min(1).max(256),
  /**
   * Optional public name under which this worker's games are credited (leaderboard, breakthroughs). Not an account: anyone can
   * type any name, so it is shown as given, never as verified.
   */
  creditName: z.string().trim().min(2).max(32).regex(/^[\p{L}\p{N} ._-]+$/u, 'may contain only letters, digits, spaces, dots, dashes and underscores').optional(),
  /** Jobs this worker may hold at once, each with its own engine process. Most workers have one. */
  slots: z.number().int().min(1).max(8).default(1),
  /** The most threads and hash memory (MB) the owner lets one search use. Browser workers offer the defaults. */
  maxThreads: z.number().int().min(1).max(RESOURCE_MAX.threads).default(DEFAULT_RESOURCES.threads),
  maxHashMb: z.number().int().min(DEFAULT_RESOURCES.hashMb).max(RESOURCE_MAX.hashMb).default(DEFAULT_RESOURCES.hashMb),
  /** Optional reward key: accepted results earn points for it (see shared/rewards.ts). Only its hash is stored. */
  rewardKey: z.string().regex(/^ucrn_rk_[A-Za-z0-9_-]{43}$/, 'is not a reward key').optional(),
});
// Workers from before matches existed send no jobTypes, so they are only ever given analysis.
export const claimInput = z.strictObject({ buildsSupported: z.array(token).min(1).max(20), jobTypes: z.array(z.enum(['analysis', 'game', 'restricted'])).min(1).max(3).default(['analysis']) });
export const progressInput = z.strictObject({ jobId: token, leaseId: token, state: z.literal('running'), fraction: z.number().min(0).max(1).optional() });
export const releaseInput = z.strictObject({ jobId: token, leaseId: token, reason: z.enum(['stopped', 'engine_error', 'unsupported']), detail: line(300).optional() });
const uciLine = z.string().max(2000).regex(/^(info|bestmove) [^\u0000-\u001f\u007f]*$/, 'must be one UCI info or bestmove line');
export const analysisOutput = z.strictObject({
  bestMove: z.string().max(5).nullable(),
  completion: z.enum(['complete', 'timeout', 'stopped', 'error']),
  rawLines: z.array(uciLine).max(500),
});
/** A finished game: only the moves played after the opening. The server works out the result itself. */
export const gameOutput = z.strictObject({
  completion: z.literal('complete'),
  moves: z.array(z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/)).max(MAX_PLIES),
});
export const submitInput = z.strictObject({
  jobId: token, leaseId: token,
  payloadHash: z.string().length(64), outputHash: z.string().length(64),
  output: z.union([analysisOutput, gameOutput]),
  environment: z.strictObject({ userAgentFamily: line(60), threads: z.number().int().min(1).max(256), wallMs: z.number().int().min(0).max(3_600_000) }),
});

const datasetFields = {
  name: required(120),
  description: prose(2000).default(''),
  /** Free text that names the licence or terms the positions come with. There is no default: someone has to say. */
  license: required(100),
  /** Whether the positions may be handed to anyone who asks. Must be stated; there is no default. */
  redistributable: z.boolean(),
};
export const datasetInput = z.strictObject({ ...datasetFields, source: required(300) });
export const datasetFromExperimentInput = z.strictObject({
  ...datasetFields,
  minScore: z.number().min(0).max(100).default(0),
  limit: z.number().int().min(1).max(500).default(100),
});
/** Positions in one import request. */
export const MAX_IMPORT = 500;
export const importInput = z.strictObject({ fens: z.array(fen).min(1).max(MAX_IMPORT) });

export const RESOURCE_KINDS = { engine: 'Engine', network: 'Network or weights', dataset: 'Dataset', paper: 'Paper', tool: 'Tool', other: 'Other' } as const;

/** A link UCRN will send people to. Only https, no credentials, and a real hostname (no addresses, no local names). */
export function checkLocation(value: string): string {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error('is not a valid web address'); }
  if (u.protocol !== 'https:') throw new Error('must start with https://');
  if (u.username || u.password) throw new Error('must not contain a user name or password');
  if (!u.hostname.includes('.') || /^[\d.]+$/.test(u.hostname) || u.hostname.startsWith('[') || /\.(local|internal|localhost)$/.test(u.hostname)) throw new Error('must be a public website name');
  return u.href;
}

export const resourceInput = z.strictObject({
  kind: z.enum(keys(RESOURCE_KINDS)),
  name: required(120),
  description: prose(2000).default(''),
  creator: required(200),
  tags: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9 -]{0,29}$/, 'use letters, digits, spaces and hyphens, up to 30 characters')).max(8).default([]),
});

export const resourceVersionInput = z.strictObject({
  version: required(40),
  license: required(100),
  /** Where it comes from, as plain text. For something that may not be redistributed this is the only pointer UCRN keeps. */
  source: required(300),
  format: required(40),
  sizeBytes: z.number().int().min(0).max(2 ** 40).nullable().default(null),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex digits').nullable().default(null),
  compatibility: prose(300).default(''),
  /** Required unless the version is a UCRN dataset, which brings its own answer. */
  redistributable: z.boolean().optional(),
  location: z.string().trim().max(500).transform((v, ctx) => { try { return checkLocation(v); } catch (e) { ctx.addIssue({ code: 'custom', message: (e as Error).message }); return z.NEVER; } }).nullable().default(null),
  datasetId: z.string().regex(/^ds_[a-f0-9]+$/, 'is not a dataset id').nullable().default(null),
}).superRefine((v, ctx) => {
  if (v.datasetId) {
    if (v.redistributable !== undefined) ctx.addIssue({ code: 'custom', path: ['redistributable'], message: 'is taken from the dataset; leave it out' });
    if (v.location) ctx.addIssue({ code: 'custom', path: ['location'], message: 'cannot be given with a dataset' });
  } else if (v.redistributable === undefined) ctx.addIssue({ code: 'custom', path: ['redistributable'], message: 'must be stated: may this be given to anyone who asks?' });
  else if (v.location && !v.redistributable) ctx.addIssue({ code: 'custom', path: ['location'], message: 'is kept only for something that may be redistributed. For anything else, say where to get it in the source field' });
});

const rowId = z.string().regex(/^[a-z]+_[a-f0-9]+$/, 'is not an id');
const sha = z.string().trim().toLowerCase().regex(/^[0-9a-f]{40}$/, 'must be the full 40-character commit id');
const bench = z.number().int().min(1).max(1e12);
/** A public source repository on one of three hosts. Owner and name may not be only dots. */
export const SOURCE_REPO = /^https:\/\/(github\.com|gitlab\.com|codeberg\.org)\/(?!\.+\/)([A-Za-z0-9_.-]{1,100})\/(?!\.+$)([A-Za-z0-9_.-]{1,100})$/;
export const sourceRepo = z.string().trim().max(250).regex(SOURCE_REPO, 'must be the https address of a repository on GitHub, GitLab or Codeberg, like https://github.com/you/Stockfish');
/** Host and owner of a repository address that passed SOURCE_REPO; the owner in lower case, as hosts compare it. */
export function repoOwner(url: string): { host: string; owner: string; name: string } {
  const m = SOURCE_REPO.exec(url)!;
  return { host: m[1]!, owner: m[2]!.toLowerCase(), name: m[3]! };
}
const plainName = z.string().trim().min(1).max(80).regex(/^[^<>\u0000-\u001f]*$/, 'must not contain < > or control characters');
export const rewardKey = z.string().regex(/^ucrn_rk_[A-Za-z0-9_-]{43}$/, 'is not a reward key');
export const proposalInput = z.strictObject({
  engineId: rowId,
  title: required(120).min(3, 'needs at least 3 characters'),
  description: prose(2000).default(''),
  author: plainName.optional(),
  repoUrl: sourceRepo,
  commit: sha,
  /** The node count `bench` prints for this commit, as Stockfish commit messages give it ("Bench: 1234567"). Workers check it. */
  bench,
  /** Where the author's rewards go. Stored as a link to an anonymous account; never shown. */
  rewardKey: rewardKey.optional(),
});
export const mainlineInput = z.strictObject({
  engineId: rowId, repoUrl: sourceRepo, commit: sha, bench,
  /** The engine's own repository, which passing changes are sent to. */
  upstreamUrl: sourceRepo,
  note: prose(300).default(''),
});
export const proposalRejectInput = z.strictObject({ note: required(500) });
export const proposalAcceptInput = z.strictObject({ note: required(300) });
export const upstreamInput = z.strictObject({ url: z.string().trim().max(300) });
export const reviewerInput = z.strictObject({ name: required(60) });
export const ownerInput = z.strictObject({ host: z.enum(['github.com', 'gitlab.com', 'codeberg.org']), owner: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{1,100}$/) });
export const buyInput = z.strictObject({ itemId: z.string().max(60) });
export const equipInput = z.strictObject({
  board: z.string().max(60), pieces: z.string().max(60), finish: z.string().max(60).nullable().optional(), mods: z.array(z.string().max(60)).max(10),
  /** Left out: kept as it is. null: taken off. */
  title: z.string().max(60).nullable().optional(),
  /** A finish for one colour only. Left out: kept. null: that colour follows `finish`. */
  finishWhite: z.string().max(60).nullable().optional(), finishBlack: z.string().max(60).nullable().optional(),
  colors: z.strictObject({ light: z.string().regex(HEX_COLOR, 'is not a #rrggbb colour'), dark: z.string().regex(HEX_COLOR, 'is not a #rrggbb colour') }).nullable().optional(),
});
/**
 * How a patch is tested, set by the operator in the PATCH_POLICY variable (JSON); every field has a default. Time per move, not
 * nodes, so that a change that only makes the engine faster can win. Both stages must accept H1.
 */
export const patchPolicy = z.strictObject({
  movetimeMs: z.number().int().min(10).max(10_000).default(250),
  games: z.number().int().min(2).max(2000).default(2000),
  elo0: z.number().min(-50).max(50).default(0),
  elo1: z.number().min(-50).max(200).default(5),
  /** False-pass rate of each stage. 0.025 is half fishtest's 0.05: with two stages, a change with no gain passes about 1 time in 1,600. */
  alpha: z.number().min(0.001).max(0.2).default(0.025),
  beta: z.number().min(0.001).max(0.2).default(0.05),
  confirmFactor: z.number().int().min(2).max(16).default(4),
  /** No worker may play more than this share of a stage's games, so at least two machines (here: 1 / 0.34 → three) take part. */
  maxWorkerShare: z.number().min(0.05).max(1).default(0.34),
  /** At most this many proposals per fork owner may wait or be under test at once. */
  perOwnerOpen: z.number().int().min(1).max(50).default(3),
  /** Set true to refuse new submissions (for example during a flood); existing tests carry on. */
  paused: z.boolean().default(false),
  randomPlies: z.number().int().min(0).max(8).default(2),
  /** Starting positions; empty uses the built-in opening set. */
  positions: z.array(z.string().max(120)).max(100).default([]),
}).refine(p => p.elo1 > p.elo0, { message: 'elo1 must be above elo0' });
export type PatchPolicy = z.infer<typeof patchPolicy>;

// ---- online play ----

const VARIANT_IDS = ['standard', 'chess960', 'kingofthehill', 'threecheck', 'atomic', 'antichess', 'horde', 'racingkings', 'crazyhouse', 'fog'] as const;
const playerName = z.string().trim().min(1).max(32).regex(/^[\p{L}\p{N} ._-]+$/u, 'may use letters, digits, spaces, dots, dashes and underscores');
export const playCreateInput = z.strictObject({
  variant: z.enum(VARIANT_IDS),
  color: z.enum(['white', 'black', 'random']).default('random'),
  /** Minutes on each clock; 0 means no clock. */
  minutes: z.number().min(0).max(60).default(5),
  incrementSeconds: z.number().int().min(0).max(60).default(3),
  name: playerName.optional(),
  /** Shown in the lobby; otherwise only people with the link can join. */
  listed: z.boolean().default(true),
  /** Chess960 only: the starting position number; random when absent. */
  position960: z.number().int().min(0).max(959).optional(),
  /** Rated game: points each player stakes; the winner takes both. Needs a reward key and a clock. */
  stake: z.union([z.literal(0), ...PLAY_STAKES.map(n => z.literal(n))]).default(0),
  /** With a reward key, also shows the title you wear. */
  rewardKey: z.string().regex(REWARD_KEY, 'is not a reward key').optional(),
  /** Rated: both ratings change when the game ends. A stake makes a game rated. */
  rated: z.boolean().default(false),
  /** Rated games: refuse an opponent whose rating differs from yours by more than this. */
  maxRatingGap: z.number().int().min(50).max(1000).optional(),
}).refine(v => (v.stake === 0 && !v.rated) || (v.rewardKey !== undefined && v.minutes > 0), { message: 'A rated game needs your reward key and a clock.', path: ['rated'] });
export const playJoinInput = z.strictObject({ name: playerName.optional(), rewardKey: z.string().regex(REWARD_KEY, 'is not a reward key').optional() });
/** Find a fair opponent: join the open game that matches with the closest rating, or open one. */
export const playQuickInput = z.strictObject({
  variant: z.enum(VARIANT_IDS).default('standard'),
  minutes: z.number().min(0.5).max(60).default(5),
  incrementSeconds: z.number().int().min(0).max(60).default(3),
  stake: z.union([z.literal(0), ...PLAY_STAKES.map(n => z.literal(n))]).default(0),
  name: playerName.optional(),
  rewardKey: z.string().regex(REWARD_KEY, 'is not a reward key'),
});
/** What the player's own page saw while they thought about this move (fair play). Claims by the page: never proof. */
export const moveSignalInput = z.strictObject({
  blurMs: z.number().int().min(0).max(86_400_000).optional(), blurs: z.number().int().min(0).max(10_000).optional(),
  foreign: z.number().int().min(0).max(10_000).optional(), untrusted: z.boolean().optional(), automation: z.boolean().optional(), engineTab: z.boolean().optional(),
  tamper: z.number().int().min(0).max(20).optional(),
});
export const playReportInput = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const playMoveInput = z.strictObject({ uci: z.string().regex(/^([a-h][1-8][a-h][1-8][qrbnk]?|[PNBRQ]@[a-h][1-8])$/, 'is not a move'), ply: z.number().int().min(0).max(1000), client: moveSignalInput.optional() });
const uciMove = z.string().regex(/^([a-h][1-8][a-h][1-8][qrbnk]?|[PNBRQ]@[a-h][1-8])$/);
const sideReportInput = z.strictObject({
  moves: z.number().int().min(0).max(1000), analysed: z.number().int().min(0).max(1000), matches: z.number().int().min(0).max(1000),
  hard: z.number().int().min(0).max(1000), hardMatches: z.number().int().min(0).max(1000), cplSum: z.number().min(0).max(1e7),
  accuracy: z.number().min(0).max(100).nullable(), timeCv: z.number().min(0).max(100).nullable(), timeCorr: z.number().min(-1).max(1).nullable(),
  blurred: z.number().int().min(0).max(1000), blurredMatches: z.number().int().min(0).max(1000),
  flags: z.strictObject({ untrusted: z.number().int().min(0), automation: z.number().int().min(0), engineTab: z.number().int().min(0), foreign: z.number().int().min(0), noClient: z.number().int().min(0), tamper: z.number().int().min(0).optional() }),
  perMove: z.array(z.tuple([z.number().int().min(0).max(1000), uciMove, uciMove.nullable(), z.number().min(0).max(1e4), z.union([z.literal(0), z.literal(1)]), z.number().int().min(0).nullable(),
    // Reports made before these were kept have six items.
    z.number().int().min(-1000).max(1000).optional(), z.number().int().min(0).max(1000).nullable().optional(), z.number().int().min(0).max(500).optional()])).max(500),
});
/** The owner's analysis run: one report per player per game (administrator only). */
export const fairplayReportsInput = z.strictObject({
  engine: z.string().min(1).max(400),
  items: z.array(z.strictObject({ gameId: z.string().regex(/^pg_[a-f0-9]+$/), white: sideReportInput.nullable(), black: sideReportInput.nullable() })).min(1).max(50),
});
export const fairplayDecisionInput = z.strictObject({ decision: z.enum(['clear', 'close']), note: z.string().max(1000).optional() });
export const playDrawInput = z.strictObject({ action: z.enum(['offer', 'accept', 'decline']) });
