#!/usr/bin/env bash
# Full benchmark suite: agent (or $AGENT) vs every baseline, several arenas.
# Usage: bench/suite.sh <label> [n] [arenas]
set -e
LABEL=${1:-run}; N=${2:-25}; ARENAS=${3:-small,medium,large}; AGENT=${AGENT:-agent}
cd "$(dirname "$0")/.."
for OPP in legacy aggressive defensive random stationary; do
  node bench/run.js --a "$AGENT" --b "$OPP" --n "$N" --arenas "$ARENAS" --out "bench/results/$LABEL/$OPP.json" --quiet
done
