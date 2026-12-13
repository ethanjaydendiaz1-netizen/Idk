import { defineConfig } from 'vitest/config';

// Server tests each start a local Worker named "ucrn"; local scheduled events are addressed by that name, so two test files
// running at once can receive each other's events. Files therefore run one at a time, however vitest is started.
export default defineConfig({ test: { fileParallelism: false } });
