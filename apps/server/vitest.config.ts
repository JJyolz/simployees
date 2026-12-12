import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // generous ceilings: they only matter on failure, and keep a loaded machine from timing out slow-but-correct tests
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    // node:sqlite prints an ExperimentalWarning on Node 24; silence it in workers
    execArgv: ['--disable-warning=ExperimentalWarning'],
  },
});
