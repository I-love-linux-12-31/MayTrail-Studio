import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      target: 'node16.17',
      outDir: 'node_modules/.cache/maytrail-review',
      rolldownOptions: {
        input: {
          review: 'tests/branchReview.test.ts'
        },
        external: ['better-sqlite3'],
        output: { entryFileNames: '[name].test.cjs' }
      }
    }
  }
})
