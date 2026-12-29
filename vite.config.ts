import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  server: { port: 5173, strictPort: false },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      // Only pure asset builders may be removed wholesale. Keep shader installation,
      // worker entry points and CSS side effects, and cache Three separately.
      treeshake: {
        moduleSideEffects: [
          { test: /src\/render\/(exhaustTrim|heliDetail|propGeometry|foliage)\.ts$/, sideEffects: false },
        ],
      },
      output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules\/three\// }] } },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60000,
  },
});
