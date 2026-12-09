// Display names, kept apart from schemas.ts so the browser does not download the validator.
export const CATEGORIES = {
  alpha_beta: 'Alpha-beta', nnue: 'NNUE', mcts: 'MCTS', nn_guided: 'Neural-guided search',
  human_prediction: 'Human-move prediction', hybrid: 'Hybrid', experimental: 'Experimental', unknown: 'Other or unknown',
} as const;
export const KINDS = { analysis: 'Position analysis', match: 'Engine match', selfplay: 'Self-play' } as const;
export const ENVIRONMENTS = { browser_wasm: 'Browser (WebAssembly)', native: 'Native', gpu: 'GPU' } as const;
