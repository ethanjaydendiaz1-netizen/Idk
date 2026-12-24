// Drives one UCI engine over a line transport. The transport is a Web Worker in the browser and a fake in tests.
import { parseBestmove, parseOption, positionFrom, replay, type UciOption } from '../shared/uci.ts';
import { searchLimitValid, type SearchLimit } from './limits.ts';
import { GameState } from '../shared/game.ts';
import { makeFen } from 'chessops/fen';

export interface Transport {
  post(command: string): void;
  listen(onLine: (line: string) => void, onFail: (reason: string) => void): void;
  terminate(): void;
}
export interface SearchRequest {
  fen: string; limit: SearchLimit; multipv?: number; searchMoves?: string[];
  /** Moves played from fen, so the engine knows the history (for example repetitions). */
  moves?: string[];
  /** Keep what the engine learned in earlier searches. Used within one game; call newGame() first. */
  keepState?: boolean;
}
export type Completion = 'complete' | 'stopped' | 'timeout' | 'error';
export interface RawSearch { bestMove: string | null; completion: Completion; rawLines: string[]; wallMs: number; error?: string }

const MAX_RAW_LINES = 500;
/** The most lines an engine can be asked for: one for every legal move in any position. Jobs and the pages allow fewer. */
const MAX_LINES = 218;
const STOP_GRACE_MS = 2000;

export class EngineDead extends Error {}

export class UciEngine {
  idName = '';
  options: UciOption[] = [];
  dead = '';
  private onLine: (line: string) => void = () => {};
  private onFail: (reason: string) => void = () => {};
  private busy = false;
  /** Options already sent, so a job that asks for the same thing again costs nothing. */
  private applied = new Map<string, number>();

  constructor(private t: Transport) {
    t.listen(line => this.onLine(line), reason => { this.kill(reason); this.onFail(reason); });
  }

  private kill(reason: string) {
    if (this.dead) return;
    this.dead = reason;
    this.t.terminate();
  }

  private send(command: string) {
    // Last line of defence against command injection: one call is always exactly one command.
    if (/[\r\n]/.test(command)) throw new Error('A UCI command cannot contain a line break.');
    if (this.dead) throw new EngineDead(this.dead);
    this.t.post(command);
  }

  private waitFor(command: string, done: RegExp, timeoutMs: number, each: (line: string) => void = () => {}): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (error?: Error) => { clearTimeout(timer); this.onLine = this.onFail = () => {}; error ? reject(error) : resolve(); };
      const timer = setTimeout(() => { this.kill(`The engine did not answer "${command}".`); end(new EngineDead(this.dead)); }, timeoutMs);
      this.onLine = line => { each(line); if (done.test(line)) end(); };
      this.onFail = reason => end(new EngineDead(reason));
      try { this.send(command); } catch (e) { end(e as Error); }
    });
  }

  async init(timeoutMs = 15_000): Promise<void> {
    await this.waitFor('uci', /^uciok/, timeoutMs, line => {
      if (line.startsWith('id name ')) this.idName = line.slice(8).trim();
      const o = parseOption(line);
      if (o) this.options.push(o);
    });
    await this.waitFor('isready', /^readyok/, timeoutMs);
  }

  /** Handshake, then the build's fixed options. */
  async start(options: [string, number][] = [], skipMissing = false): Promise<void> {
    await this.init();
    if (skipMissing) options = options.filter(([name]) => this.options.some(o => o.name === name));
    if (!options.length) return;
    for (const [name, value] of options) { this.setOption(name, value); this.applied.set(name, value); }
    await this.waitFor('isready', /^readyok/, 15_000);
  }

  /**
   * Sets the numeric options a job asks for (Threads, Hash). Refuses what this build cannot honour, rather than
   * quietly searching with something else and letting the result be read as if it had used what was asked.
   */
  async configure(wanted: [name: string, value: number, normal: number][]): Promise<void> {
    const changes: [string, number][] = [];
    for (const [name, value, normal] of wanted) {
      const o = this.options.find(x => x.name === name);
      if (!o) {
        if (value !== normal) throw new Error(`This build has no ${name} option, so it cannot search with ${name} ${value}.`);
        continue;
      }
      if (o.type !== 'spin') throw new Error(`${name} is not a number option in this build.`);
      if (o.max !== undefined && value > o.max) throw new Error(`${name} ${value} is above this build's maximum of ${o.max}.`);
      if (o.min !== undefined && value < o.min) throw new Error(`${name} ${value} is below this build's minimum of ${o.min}.`);
      if (this.applied.get(name) !== value) changes.push([name, value]);
    }
    if (!changes.length) return;
    await this.ready();
    for (const [name, value] of changes) { this.setOption(name, value); this.applied.set(name, value); }
    await this.waitFor('isready', /^readyok/, 60_000); // a large hash takes a moment to allocate
  }

  setOption(name: string, value: string | number | boolean) {
    if (!this.options.some(o => o.name === name)) throw new Error(`This build has no option named ${name}.`);
    this.send(`setoption name ${name} value ${value}`);
  }

  /**
   * Waits until the engine has put its last search away. An engine can print "bestmove" just before its search thread goes idle:
   * pawnocchio loses a new game or a search that arrives in between, and never returns from a change of its thread count.
   */
  private ready = () => this.waitFor('isready', /^readyok/, 10_000);

  /** Clears the engine's memory of earlier searches. */
  async newGame(): Promise<void> {
    await this.ready();
    this.send('ucinewgame');
    await this.ready();
  }

  /** Always resolves with a completion status once the search has begun. Engine state is reset first. */
  async analyse(req: SearchRequest, o: { signal?: AbortSignal; wallTimeoutMs?: number; onInfo?: (lines: string[]) => void } = {}): Promise<RawSearch> {
    if (this.busy) throw new Error('This engine is already searching.');
    if (!searchLimitValid(req.limit)) throw new Error('The search limit is out of range.');
    const multipv = req.multipv ?? 1;
    if (!Number.isInteger(multipv) || multipv < 1 || multipv > MAX_LINES) throw new Error(`Lines must be between 1 and ${MAX_LINES}.`);
    const keep = Math.max(MAX_RAW_LINES, multipv * 8);
    const fen = makeFen(positionFrom(req.fen).toSetup()); // parsed and re-serialised, never passed through
    for (const m of req.searchMoves ?? []) if (!replay(fen, [m]).complete) throw new Error(`${m} is not a legal move here.`);
    const history = req.moves ?? [];
    if (history.length) {
      const game = new GameState(fen, Infinity);
      // Only moves in canonical form are sent on, so nothing else can reach the engine.
      for (const m of history) if (game.play(m) !== m) throw new Error(`${m} is not a legal move in this game.`);
    }

    this.busy = true;
    const rawLines: string[] = [];
    const started = Date.now();
    try {
      await this.ready();
      if (this.options.some(x => x.name === 'MultiPV')) this.setOption('MultiPV', multipv);
      if (this.options.some(x => x.name === 'UCI_ShowWDL')) this.setOption('UCI_ShowWDL', true);
      if (!req.keepState) { this.send('ucinewgame'); await this.ready(); }
      this.send(`position fen ${fen}${history.length ? ` moves ${history.join(' ')}` : ''}`);
      if (o.signal?.aborted) return { bestMove: null, completion: 'stopped', rawLines, wallMs: 0 };

      return await new Promise<RawSearch>(resolve => {
        let completion: Completion = 'complete';
        let grace: ReturnType<typeof setTimeout> | undefined;
        const finish = (bestMove: string | null, error?: string) => {
          clearTimeout(wall); clearTimeout(grace);
          o.signal?.removeEventListener('abort', abort);
          this.onLine = this.onFail = () => {};
          resolve({ bestMove, completion: error && completion === 'complete' ? 'error' : completion, rawLines, wallMs: Date.now() - started, error });
        };
        const interrupt = (why: Completion) => {
          if (grace) return;
          completion = why;
          grace = setTimeout(() => { this.kill('The engine ignored "stop" and was shut down.'); finish(null, this.dead); }, STOP_GRACE_MS);
          try { this.send('stop'); } catch (e) { finish(null, (e as Error).message); }
        };
        const abort = () => interrupt('stopped');
        const wall = setTimeout(() => interrupt('timeout'), o.wallTimeoutMs ?? 60_000);
        o.signal?.addEventListener('abort', abort);
        this.onFail = reason => finish(null, reason);
        this.onLine = line => {
          if (line.startsWith('info ')) {
            rawLines.push(line);
            if (rawLines.length > keep) rawLines.shift(); // keep the latest, which hold the final scores
            o.onInfo?.(rawLines);
          }
          const best = parseBestmove(line);
          if (best) { rawLines.push(line); finish(best.bestMove); }
        };
        const searchMoves = req.searchMoves?.length ? ` searchmoves ${req.searchMoves.join(' ')}` : '';
        try { this.send(`go ${req.limit.type} ${req.limit.value}${searchMoves}`); } catch (e) { finish(null, (e as Error).message); }
      });
    } finally { this.busy = false; }
  }

  dispose() { this.kill('The engine was closed.'); }
}
