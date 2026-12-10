import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // Four workers leave a machine room for what else it runs. Heavy tests say how long they may
    // take on one that is busy.
    maxWorkers: 4,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The vendored scorer is checked against the original's output, not line by line; the
      // workers and page entries run only in a browser, where e2e covers them; the command line
      // runs as a child process in its tests, out of this process's sight.
      exclude: ['src/score/vendor/**', 'src/workers/*.worker.ts', 'src/ui/main-*.ts', 'src/cli/**'],
      reporter: ['text-summary', 'html'],
    },
  },
});
