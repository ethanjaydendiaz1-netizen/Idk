#!/usr/bin/env bash
# Benchmark an agent version from a frozen snapshot.
#   bench/snapshot.sh <git-ref> <label> [n] [arenas] [opponents]
# The snapshot takes src/bots/agent/ from <git-ref> and everything else
# (simulator, baseline bots, harness) from HEAD, so versions differ only in
# agent code. Results go to bench/results/<label>/.
set -e
REF=$1; LABEL=$2; N=${3:-30}; ARENAS=${4:-small,medium,large,pu}; OPPS=${5:-legacy aggressive defensive random stationary}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SNAP=${TMPDIR:-/tmp}/tank-snap-$LABEL
rm -rf "$SNAP"; mkdir -p "$SNAP"
git -C "$ROOT" archive HEAD | tar -x -C "$SNAP"
rm -rf "$SNAP/src/bots/agent"; mkdir -p "$SNAP/src/bots/agent"
git -C "$ROOT" archive "$REF" src/bots/agent | tar -x -C "$SNAP"
mkdir -p "$ROOT/bench/results/$LABEL"
cd "$SNAP"
for OPP in $OPPS; do
  node bench/run.js --a agent --b "$OPP" --n "$N" --arenas "$ARENAS" --out "$ROOT/bench/results/$LABEL/$OPP.json"
done
