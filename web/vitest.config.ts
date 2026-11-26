import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Everything under test is the pure logic layer (lib/) with no DOM access, so the node
    // environment is enough. The only browser API needed is localStorage for history.ts, and
    // that test supplies its own in-memory stub.
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
