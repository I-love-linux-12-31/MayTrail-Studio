import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      target: 'node16.17',
      outDir: 'node_modules/.cache/maytrail-tests',
      rolldownOptions: {
        input: 'tests/routes.test.ts',
        external: ['better-sqlite3'],
        output: { entryFileNames: 'routes.test.cjs' }
      }
    }
  }
})
