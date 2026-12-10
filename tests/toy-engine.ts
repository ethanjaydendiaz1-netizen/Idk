// A tiny UCI "engine" in C++ laid out like Stockfish (src/Makefile with a build target, src/evaluate.h naming networks, `bench`
// printing "Nodes searched"), for testing the patch pipeline without fetching or building real Stockfish. It plays from a table of
// scripted positions (tests/forced-games.ts): with PLAY_WELL it mates, without it blunders. Its `probe` command tries to read a
// file, write a file and open a network connection, so a test can see what the sandbox allows.
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { forcedGames } from './forced-games.ts';

const MAIN = `#include <arpa/inet.h>
#include <cstdio>
#include <iostream>
#include <netinet/in.h>
#include <sstream>
#include <string>
#include <sys/socket.h>
#include <unistd.h>
#include "table.h"
#include "evaluate.h"
extern const bool PLAY_WELL;
extern const long BENCH_NODES;
int main(int argc, char** argv) {
  if (argc > 1 && std::string(argv[1]) == "bench") { std::cerr << "Nodes searched  : " << BENCH_NODES << std::endl; return 0; }
  std::string line, fen, moves;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line); std::string cmd; in >> cmd;
    if (cmd == "uci") std::cout << "id name Toy\\noption name Threads type spin default 1 min 1 max 8\\noption name Hash type spin default 16 min 1 max 1024\\nuciok" << std::endl;
    else if (cmd == "isready") std::cout << "readyok" << std::endl;
    else if (cmd == "position") {
      std::string w; in >> w; fen.clear(); moves.clear();
      if (w == "fen") { for (int i = 0; i < 6 && (in >> w); i++) fen += (i ? " " : "") + w; if (in >> w && w == "moves") while (in >> w) moves += (moves.empty() ? "" : " ") + w; }
      else if (w == "startpos") { fen = "startpos"; if (in >> w && w == "moves") while (in >> w) moves += (moves.empty() ? "" : " ") + w; }
    } else if (cmd == "go") {
      std::string best = "0000";
      for (const Entry& e : TABLE) if (fen == e.fen) {
        if (moves.empty()) best = PLAY_WELL ? e.mate : e.blunder0;
        else if (moves == e.blunder0) best = e.blunder1;
      }
      std::cout << "info depth 1 score cp 0 nodes 1 pv " << best << "\\nbestmove " << best << std::endl;
    } else if (cmd == "probe") {
      std::string path; in >> path;
      FILE* f = std::fopen(path.c_str(), "r"); std::cout << (f ? "read ok" : "read denied") << std::endl; if (f) std::fclose(f);
      FILE* g = std::fopen((path + ".written").c_str(), "w"); std::cout << (g ? "write ok" : "write denied") << std::endl; if (g) std::fclose(g);
      int s = socket(AF_INET, SOCK_STREAM, 0); sockaddr_in a{}; a.sin_family = AF_INET; a.sin_port = htons(53); inet_pton(AF_INET, "1.1.1.1", &a.sin_addr);
      std::cout << (s >= 0 && connect(s, (sockaddr*)&a, sizeof a) == 0 ? "net ok" : "net denied") << std::endl; if (s >= 0) close(s);
    } else if (cmd == "quit") break;
  }
  return 0;
}
`;

export const search = (playWell: boolean, bench: number) => `extern const bool PLAY_WELL = ${playWell};\nextern const long BENCH_NODES = ${bench};\n`;

/** Writes the toy engine's source tree into `dir` (a git working tree). */
export function writeToy(dir: string, games: ReturnType<typeof forcedGames>, o: { playWell?: boolean; bench?: number; net?: string } = {}) {
  mkdirSync(join(dir, 'src'), { recursive: true });
  const rows = games.map(g => `  {${JSON.stringify(g.fen)}, ${JSON.stringify(g.mate)}, ${JSON.stringify(g.blunder[0])}, ${JSON.stringify(g.blunder[1])}},`).join('\n');
  writeFileSync(join(dir, 'src', 'table.h'), `struct Entry { const char* fen; const char* mate; const char* blunder0; const char* blunder1; };\nstatic const Entry TABLE[] = {\n${rows}\n};\n`);
  writeFileSync(join(dir, 'src', 'evaluate.h'), `// network: ${o.net ?? 'none'}\n#define EvalFileDefaultName "${o.net ?? ''}"\n`);
  writeFileSync(join(dir, 'src', 'main.cpp'), MAIN);
  writeFileSync(join(dir, 'src', 'search.cpp'), search(o.playWell ?? false, o.bench ?? 1000));
  writeFileSync(join(dir, 'src', 'Makefile'), 'build:\n\t$(CXX) -O1 -o stockfish main.cpp search.cpp\n.PHONY: build\n');
  writeFileSync(join(dir, 'README'), 'Toy engine for UCRN tests.\n');
}

export const sh = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();

/** Makes a repository with the toy engine committed; returns a function that commits a change and returns its id. */
export function toyRepo(dir: string, games: ReturnType<typeof forcedGames>, o: { net?: string } = {}) {
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'master');
  sh(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  writeToy(dir, games, o);
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'Toy engine\n\nBench: 1000');
  const base = sh(dir, 'rev-parse', 'HEAD');
  /** Applies `change` on top of the base commit, commits, and returns to the base. */
  function commit(change: (d: string) => void, message = 'Change') {
    sh(dir, 'checkout', '-q', '--detach', base);
    change(dir);
    sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', message);
    const id = sh(dir, 'rev-parse', 'HEAD');
    sh(dir, 'checkout', '-q', 'master');
    return id;
  }
  return { base, commit, symlink: (d: string) => symlinkSync('/etc/hostname', join(d, 'src', 'link.h')) };
}
