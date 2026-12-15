// Runs a UCI engine compiled to WebAssembly (WASI preview 1) as a long-lived process: it starts once, reads its commands from
// stdin as they arrive and can be told to stop. An engine built with wasi-threads gets real threads: each is a Web Worker
// running another instance of the same module on one shared memory. Every thread can call only the functions below: stdin,
// stdout, clocks, random numbers and starting threads. There are no files, no environment, no network and no page.
//
// Needs SharedArrayBuffer (a cross-origin isolated page, or Node), because stdin is shared memory the engine waits on.

/** The most engine threads alive at once besides the main one. More fail to start, as on a machine out of resources. */
export const MAX_ENGINE_THREADS = 32;
/** Bytes of commands waiting for the engine to read them. A UCI command is far smaller. */
const STDIN_BYTES = 1 << 16;

const ENOSYS = 52, EBADF = 8, ENOENT = 44, ESPIPE = 70, EINVAL = 28;

export interface MemoryImport { module: string; name: string; initial: number; maximum: number | null; shared: boolean }

/** The memory a module expects from outside, read from its import section (the JavaScript API does not tell its size). */
export function memoryImport(bytes: Uint8Array): MemoryImport | null {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) return null;
  let p = 8;
  const u = () => { let r = 0, s = 0, b: number; do { b = bytes[p++]!; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; };
  const name = () => { const n = u(); const t = new TextDecoder().decode(bytes.subarray(p, p + n)); p += n; return t; };
  const limits = () => { const flags = bytes[p++]!; const initial = u(); const maximum = flags & 1 ? u() : null; return { flags, initial, maximum }; };
  while (p < bytes.length) {
    const id = bytes[p++]!, size = u(), end = p + size;
    if (id === 2) {
      for (let i = 0, n = u(); i < n; i++) {
        const module = name(), field = name(), kind = bytes[p++]!;
        if (kind === 0) u();
        else if (kind === 1) { p++; limits(); }
        else if (kind === 2) { const l = limits(); return { module, name: field, initial: l.initial, maximum: l.maximum, shared: (l.flags & 2) !== 0 }; }
        else if (kind === 3) p += 2;
        else if (kind === 4) { p++; u(); }
        else return null;
      }
      return null;
    }
    // Only custom (0) and type (1) sections may come before imports.
    if (id > 2) return null;
    p = end;
  }
  return null;
}

/** Whether a module is built with wasi-threads: it imports wasi.thread-spawn. */
export const usesThreads = (module: WebAssembly.Module) => WebAssembly.Module.imports(module).some(i => i.module === 'wasi' && i.name === 'thread-spawn');

/**
 * Stdin as a ring buffer in shared memory. Header (Int32): 0 bytes written in all, 1 bytes read in all, 2 closed.
 * The page writes; an engine thread reads, and waits on the written count when there is nothing to read.
 */
export class Stdin {
  readonly head: Int32Array;
  readonly data: Uint8Array;
  constructor(readonly sab: SharedArrayBuffer = new SharedArrayBuffer(16 + STDIN_BYTES)) {
    this.head = new Int32Array(sab, 0, 4);
    this.data = new Uint8Array(sab, 16);
  }
  available() { return Atomics.load(this.head, 0) - Atomics.load(this.head, 1); }
  closed() { return Atomics.load(this.head, 2) === 1; }
  write(text: string) {
    const bytes = new TextEncoder().encode(text);
    const w = Atomics.load(this.head, 0);
    if (bytes.length > this.data.length - (w - Atomics.load(this.head, 1))) throw new Error('The engine is not reading its commands.');
    for (let i = 0; i < bytes.length; i++) this.data[(w + i) % this.data.length] = bytes[i]!;
    Atomics.store(this.head, 0, w + bytes.length);
    Atomics.notify(this.head, 0);
  }
  close() { Atomics.store(this.head, 2, 1); Atomics.notify(this.head, 0); }
  /** Waits until there is something to read, stdin is closed, or ms pass (forever if null). */
  wait(ms: number | null) {
    const w = Atomics.load(this.head, 0);
    if (w !== Atomics.load(this.head, 1) || this.closed()) return;
    Atomics.wait(this.head, 0, w, ms ?? undefined);
  }
  /** Copies up to max bytes into dst; 0 only at end of input. Waits for input first. */
  read(dst: Uint8Array, max: number) {
    while (this.available() === 0 && !this.closed()) this.wait(null);
    const r = Atomics.load(this.head, 1), n = Math.min(max, this.available());
    for (let i = 0; i < n; i++) dst[i] = this.data[(r + i) % this.data.length]!;
    Atomics.store(this.head, 1, r + n);
    return n;
  }
}

export class WasiExit { constructor(readonly code: number) {} }

/** What a thread tells the host. */
export type ThreadMessage =
  | { t: 'out'; fd: number; text: string }
  | { t: 'spawn'; tid: number; arg: number }
  | { t: 'exit'; code: number }
  | { t: 'done' }
  | { t: 'fail'; reason: string };

/** What the host gives a thread to start it. */
export interface ThreadStart {
  module: WebAssembly.Module;
  /** The shared memory of a threaded engine; null when the engine makes its own or imports one that is not shared. */
  memory: WebAssembly.Memory | null;
  memoryImport: MemoryImport | null;
  stdin: SharedArrayBuffer;
  /** Int32: 0 the last thread id given out, 1 threads alive. */
  control: SharedArrayBuffer;
  role: 'main' | 'thread';
  tid: number;
  arg: number;
}

/** Runs one engine thread to its end. Called inside a worker; post sends messages to the host. */
export function runThread(start: ThreadStart, post: (m: ThreadMessage) => void) {
  const stdin = new Stdin(start.stdin);
  const control = new Int32Array(start.control);
  const enc = new TextEncoder(), dec = new TextDecoder();
  let memory = start.memory;
  const view = () => new DataView(memory!.buffer), bytes = () => new Uint8Array(memory!.buffer);
  // One clock for every thread: each worker has its own performance.now() origin.
  const monotonicNs = () => BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6));
  const none = () => ENOSYS;
  const fns: Record<string, (...a: number[]) => number> = {
    args_sizes_get: (count, size) => { view().setUint32(count, 1, true); view().setUint32(size, 7, true); return 0; },
    args_get: (argv, buf) => { bytes().set(enc.encode('engine\0'), buf); view().setUint32(argv, buf, true); return 0; },
    environ_sizes_get: (count, size) => { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0; },
    environ_get: () => 0,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    proc_exit: code => { throw new WasiExit(code); },
    random_get: (p, n) => {
      // getRandomValues refuses shared memory and more than 64 KiB at once.
      const tmp = new Uint8Array(Math.min(n, 65536));
      for (let done = 0; done < n; done += tmp.length) { const part = tmp.subarray(0, Math.min(tmp.length, n - done)); crypto.getRandomValues(part); bytes().set(part, p + done); }
      return 0;
    },
    clock_res_get: (_id, p) => { view().setBigUint64(p, 1000n, true); return 0; },
    clock_time_get: (id, _precision, p) => {
      view().setBigUint64(p, id === 0 ? BigInt(Date.now()) * 1_000_000n : monotonicNs(), true);
      return 0;
    },
    // Waits for stdin or a clock, as the engine asks. Writing to stdout or stderr is always possible.
    poll_oneoff: (inPtr, outPtr, n, countPtr) => {
      if (n === 0) return EINVAL;
      for (;;) {
        const d = view(), now = monotonicNs();
        let events = 0, wait: number | null = null, watchesStdin = false;
        const event = (s: number, type: number, nbytes: bigint, flags: number, error = 0) => {
          const e = outPtr + events++ * 32;
          d.setBigUint64(e, d.getBigUint64(s, true), true);
          d.setUint16(e + 8, error, true); d.setUint8(e + 10, type);
          d.setBigUint64(e + 16, nbytes, true); d.setUint16(e + 24, flags, true);
        };
        for (let i = 0; i < n; i++) {
          const s = inPtr + i * 48, tag = d.getUint8(s + 8);
          if (tag === 0) {
            const id = d.getUint32(s + 16, true), timeout = d.getBigUint64(s + 24, true), abs = (d.getUint16(s + 40, true) & 1) !== 0;
            const due = abs ? timeout - (id === 0 ? BigInt(Date.now()) * 1_000_000n : now) : timeout;
            if (due <= 0n) event(s, 0, 0n, 0);
            else wait = Math.min(wait ?? Infinity, Number(due) / 1e6);
          } else {
            const fd = d.getUint32(s + 16, true);
            if (tag === 1 && fd === 0) {
              watchesStdin = true;
              const ready = stdin.available();
              if (ready > 0 || stdin.closed()) event(s, 1, BigInt(ready), stdin.closed() ? 1 : 0);
            } else if (tag === 2 && (fd === 1 || fd === 2)) event(s, 2, 0xffffn, 0);
            else event(s, tag, 0n, 0, EBADF);
          }
        }
        if (events > 0) { d.setUint32(countPtr, events, true); return 0; }
        if (wait === null && !watchesStdin) return EINVAL;
        if (watchesStdin) stdin.wait(wait);
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait!);
      }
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
      let total = 0, text = '';
      for (let i = 0; i < n; i++) {
        const p = d.getUint32(iovs + i * 8, true), len = d.getUint32(iovs + i * 8 + 4, true);
        text += dec.decode(bytes().slice(p, p + len));
        total += len;
      }
      if (text) post({ t: 'out', fd, text });
      d.setUint32(writtenPtr, total, true);
      return 0;
    },
    fd_read: (fd, iovs, n, readPtr) => {
      if (fd !== 0) return EBADF;
      const d = view();
      let total = 0;
      for (let i = 0; i < n; i++) {
        const p = d.getUint32(iovs + i * 8, true), len = d.getUint32(iovs + i * 8 + 4, true);
        if (len === 0) continue;
        // Wait only for the first bytes; then hand over what is there.
        if (total > 0 && stdin.available() === 0) break;
        const tmp = new Uint8Array(len);
        const got = stdin.read(tmp, len);
        bytes().set(tmp.subarray(0, got), p);
        total += got;
        if (got < len) break;
      }
      d.setUint32(readPtr, total, true);
      return 0;
    },
    fd_seek: () => ESPIPE, fd_close: () => 0, fd_sync: () => 0, sched_yield: () => 0,
    path_open: () => ENOENT, path_filestat_get: () => ENOENT,
  };
  for (const name of ['fd_pwrite', 'fd_pread', 'fd_filestat_get', 'fd_filestat_set_times', 'fd_filestat_set_size', 'fd_readdir', 'path_create_directory',
    'path_link', 'path_readlink', 'path_symlink', 'path_rename', 'path_remove_directory', 'path_unlink_file']) fns[name] = none;

  const imports: WebAssembly.Imports = {
    wasi_snapshot_preview1: fns,
    wasi: {
      'thread-spawn': (arg: number) => {
        if (Atomics.add(control, 1, 1) >= MAX_ENGINE_THREADS) { Atomics.sub(control, 1, 1); return -6; }
        const tid = Atomics.add(control, 0, 1) + 1;
        post({ t: 'spawn', tid, arg });
        return tid;
      },
    },
  };
  const mi = start.memoryImport;
  if (mi) {
    memory ??= new WebAssembly.Memory({ initial: mi.initial, maximum: mi.maximum ?? undefined });
    imports[mi.module] = { ...(imports[mi.module] ?? {}), [mi.name]: memory };
  }

  try {
    const instance = new WebAssembly.Instance(start.module, imports);
    memory ??= instance.exports.memory as WebAssembly.Memory;
    if (start.role === 'main') {
      (instance.exports._start as () => void)();
      post({ t: 'exit', code: 0 });
    } else {
      (instance.exports.wasi_thread_start as (tid: number, arg: number) => void)(start.tid, start.arg);
      Atomics.sub(control, 1, 1);
      post({ t: 'done' });
    }
  } catch (e) {
    if (e instanceof WasiExit) post({ t: 'exit', code: e.code });
    else post({ t: 'fail', reason: e instanceof Error ? e.message : String(e) });
  }
}

/** The part of a Worker the host uses, so Node's worker_threads can stand in for tests. */
export interface ThreadWorker {
  postMessage(m: ThreadStart): void;
  onMessage(fn: (m: ThreadMessage) => void): void;
  onError(fn: (reason: string) => void): void;
  terminate(): void;
}

/**
 * One running engine: a main thread and the threads it starts. Lines from stdout arrive on onLine. The engine ends when its
 * main thread returns, any thread calls proc_exit or fails, or terminate is called; onEnd then says why, once.
 */
export class WasiProcess {
  private stdin = new Stdin();
  private control = new SharedArrayBuffer(8);
  private workers = new Map<number, ThreadWorker>();
  private partial = '';
  private ended = false;
  readonly threaded: boolean;
  private memory: WebAssembly.Memory | null = null;
  private memoryImport: MemoryImport | null;

  constructor(private module: WebAssembly.Module, bytes: Uint8Array, private makeWorker: () => ThreadWorker,
    private onLine: (line: string) => void, private onEnd: (reason: string, code: number | null) => void) {
    this.threaded = usesThreads(module);
    this.memoryImport = memoryImport(bytes);
    if (this.memoryImport) {
      const m = this.memoryImport;
      if (this.threaded && !m.shared) throw new Error('This engine starts threads but its memory is not shared.');
      if (m.shared && m.maximum === null) throw new Error('This engine’s shared memory has no maximum size.');
      if (m.shared) this.memory = new WebAssembly.Memory({ initial: m.initial, maximum: m.maximum!, shared: true } as WebAssembly.MemoryDescriptor);
    } else if (this.threaded) throw new Error('This engine starts threads but does not import its memory, so threads cannot share it.');
  }

  /** Starts the main thread. Output before this would have nowhere to go. */
  start() { if (!this.ended && this.workers.size === 0) this.startThread('main', 0, 0); }

  private startThread(role: 'main' | 'thread', tid: number, arg: number) {
    const w = this.makeWorker();
    this.workers.set(tid, w);
    w.onMessage(m => this.receive(tid, m));
    w.onError(reason => this.end(`The engine crashed: ${reason}`, null));
    w.postMessage({ module: this.module, memory: this.memory, memoryImport: this.memoryImport,
      stdin: this.stdin.sab, control: this.control, role, tid, arg });
  }

  private receive(tid: number, m: ThreadMessage) {
    if (this.ended) return;
    if (m.t === 'out') {
      if (m.fd !== 1) return;
      this.partial += m.text;
      const lines = this.partial.split('\n');
      this.partial = lines.pop()!;
      for (const l of lines) this.onLine(l.replace(/\r$/, ''));
    } else if (m.t === 'spawn') this.startThread('thread', m.tid, m.arg);
    else if (m.t === 'done') { this.workers.get(tid)?.terminate(); this.workers.delete(tid); }
    else if (m.t === 'exit') this.end(m.code === 0 ? 'The engine quit.' : `The engine quit with code ${m.code}.`, m.code);
    else this.end(`The engine crashed: ${m.reason} (thread ${tid})`, null);
  }

  /** Sends one command line to the engine. */
  send(line: string) { if (!this.ended) this.stdin.write(line.endsWith('\n') ? line : line + '\n'); }

  private end(reason: string, code: number | null) {
    if (this.ended) return;
    this.ended = true;
    if (this.partial) { this.onLine(this.partial); this.partial = ''; }
    this.terminate();
    this.onEnd(reason, code);
  }

  /** Stops every thread at once. */
  terminate() {
    this.ended = true;
    this.stdin.close();
    for (const w of this.workers.values()) w.terminate();
    this.workers.clear();
  }

  get threadCount() { return this.workers.size; }
}
