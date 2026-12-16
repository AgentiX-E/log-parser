import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/index.ts',
        'src/**/*.d.ts',
        'src/**/adapters/LogInputAdapter.ts',
        'src/**/tokenizers/ITokenizer.ts',
        'src/**/embedding/IEmbeddingProvider.ts',
        'src/**/llm/ILLMProvider.ts',
        'src/**/persistence/IPersistenceProvider.ts',
        // Declaration-only modules: they emit no statements, so V8 reports 0% for
        // them and they would drag every average down without measuring anything.
        'src/aggregation/types.ts',
        'src/benchmark/types.ts',
      ],
      // Every dimension is gated at 95. The numbers below are the current
      // measured floor, not an aspiration: a change that lowers any of them
      // cannot merge.
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
});
