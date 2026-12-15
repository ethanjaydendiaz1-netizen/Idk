// Runs a UCI engine compiled to WebAssembly (WASI preview 1) without threads, one search at a time, where shared memory is not
// available (a page that is not cross-origin isolated); otherwise wasi-proc.ts runs it as a process. A session keeps the
// position and options, and for each "go" starts the engine afresh with exactly those commands, then "quit". The engine gets
// no files, no environment and no clock other than the real one.

export class WasiExit { constructor(readonly code: number) {} }

const ENOSYS = 52, EBADF = 8, ENOENT = 44, ESPIPE = 70;

/** Imports for one run: stdin is the given text, stdout and stderr go to the callbacks. */
export function wasiImports(input: string, onOut: (text: string) => void, onErr: (text: string) => void) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const stdin = enc.encode(input);
  let pos = 0;
  let memory: WebAssembly.Memory | null = null;
  const view = () => new DataView(memory!.buffer), bytes = () => new Uint8Array(memory!.buffer);
  const none = () => ENOSYS;
  const fns: Record<string, (...a: number[]) => number> = {
    args_sizes_get: (count, size) => { view().setUint32(count, 1, true); view().setUint32(size, 7, true); return 0; },
    args_get: (argv, buf) => { bytes().set(enc.encode('engine\0'), buf); view().setUint32(argv, buf, true); return 0; },
    environ_sizes_get: (count, size) => { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0; },
    environ_get: () => 0,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    proc_exit: code => { throw new WasiExit(code); },
    random_get: (p, n) => { crypto.getRandomValues(bytes().subarray(p, p + n)); return 0; },
    clock_res_get: (_id, p) => { view().setBigUint64(p, 1000n, true); return 0; },
    clock_time_get: (id, _precision, p) => {
      const ns = id === 0 ? BigInt(Date.now()) * 1_000_000n : BigInt(Math.round(performance.now() * 1e6));
      view().setBigUint64(p, ns, true);
      return 0;
    },
    // Nothing here ever waits: clocks are due at once and stdin is always readable (it returns text or end of file).
    poll_oneoff: (inPtr, outPtr, n, countPtr) => {
      const d = view();
      for (let i = 0; i < n; i++) {
        const s = inPtr + i * 48, e = outPtr + i * 32;
        d.setBigUint64(e, d.getBigUint64(s, true), true);
        d.setUint16(e + 8, 0, true);
        d.setUint8(e + 10, d.getUint8(s + 8));
        d.setBigUint64(e + 16, BigInt(stdin.length - pos), true);
        d.setUint16(e + 24, 0, true);
      }
      d.setUint32(countPtr, n, true);
      return 0;
    },
    fd_fdstat_get: (fd, p) => {
      if (fd > 2) return EBADF;
      const d = view();
      d.setUint8(p, 2); d.setUint16(p + 2, 0, true); d.setBigUint64(p + 8, 0xffffffffn, true); d.setBigUint64(p + 16, 0xffffffffn, true);
      return 0;
    },
    fd_write: (fd, iovs, n, writtenPtr) => {
      if (fd !== 1 && fd !== 2) return EBADF;
      const d = view();
      let total = 0;
      for (let i = 0; i < n; i++) {
        const p = d.getUint32(iovs + i * 8, true), len = d.getUint32(iovs + i * 8 + 4, true);
        (fd === 1 ? onOut : onErr)(dec.decode(bytes().slice(p, p + len)));
        total += len;
      }
      d.setUint32(writtenPtr, total, true);
      return 0;
    },
    fd_read: (fd, iovs, n, readPtr) => {
      if (fd !== 0) return EBADF;
      const d = view();
      let total = 0;
      for (let i = 0; i < n && pos < stdin.length; i++) {
        const p = d.getUint32(iovs + i * 8, true), len = d.getUint32(iovs + i * 8 + 4, true);
        const take = Math.min(len, stdin.length - pos);
        bytes().set(stdin.subarray(pos, pos + take), p);
        pos += take; total += take;
      }
      d.setUint32(readPtr, total, true);
      return 0;
    },
    fd_seek: () => ESPIPE, fd_close: () => 0, fd_sync: () => 0, sched_yield: () => 0,
    path_open: () => ENOENT, path_filestat_get: () => ENOENT,
  };
  for (const name of ['fd_pwrite', 'fd_pread', 'fd_filestat_get', 'fd_filestat_set_times', 'fd_filestat_set_size', 'fd_readdir', 'path_create_directory',
    'path_link', 'path_readlink', 'path_symlink', 'path_rename', 'path_remove_directory', 'path_unlink_file']) fns[name] = none;
  return {
    imports: { wasi_snapshot_preview1: fns } as WebAssembly.Imports,
    bind(instance: WebAssembly.Instance) { memory = instance.exports.memory as WebAssembly.Memory; },
  };
}

/** Runs the engine once on this input and returns the exit code; output arrives line by line. */
export function runOnce(module: WebAssembly.Module, input: string, onLine: (line: string) => void): number {
  let partial = '';
  const out = (text: string) => {
    partial += text;
    const lines = partial.split('\n');
    partial = lines.pop()!;
    for (const l of lines) onLine(l.replace(/\r$/, ''));
  };
  const w = wasiImports(input, out, () => {});
  const instance = new WebAssembly.Instance(module, w.imports);
  w.bind(instance);
  let code = 0;
  try { (instance.exports._start as () => void)(); }
  catch (e) { if (e instanceof WasiExit) code = e.code; else throw e; }
  if (partial) onLine(partial);
  return code;
}

/** An interactive UCI engine made from one that can only run a batch of commands. */
export class UciSession {
  private handshake: string[] | null = null;
  private options = new Map<string, string>();
  private position = 'position startpos';

  constructor(private module: WebAssembly.Module, private emit: (line: string) => void) {}

  command(raw: string) {
    const line = raw.trim();
    const word = line.split(/\s+/, 1)[0];
    if (word === 'uci') {
      if (!this.handshake) { const lines: string[] = []; runOnce(this.module, 'uci\nquit\n', l => lines.push(l)); this.handshake = lines; }
      for (const l of this.handshake) this.emit(l);
    } else if (word === 'isready') this.emit('readyok');
    else if (word === 'setoption') {
      const m = /^setoption\s+name\s+(.+?)(?:\s+value\s+.*)?$/.exec(line);
      if (m) this.options.set(m[1]!.toLowerCase(), line);
    } else if (word === 'position') this.position = line;
    else if (word === 'ucinewgame') this.position = 'position startpos';
    else if (word === 'go') {
      if (/\binfinite\b/.test(line)) { this.emit('info string this engine cannot search without a limit'); this.emit('bestmove 0000'); return; }
      const input = [...this.options.values(), 'isready', this.position, line, 'quit', ''].join('\n');
      let best = false;
      runOnce(this.module, input, l => { if (l === 'readyok') return; if (l.startsWith('bestmove')) best = true; this.emit(l); });
      if (!best) this.emit('bestmove 0000');
    }
    // "stop" cannot reach a search in progress, and "quit" is handled by the worker.
  }
}
