import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      target: 'node16.17',
      outDir: 'node_modules/.cache/maytrail-tests',
      rolldownOptions: {
        input: {
          routes: 'tests/routes.test.ts',
          auth: 'tests/auth.test.ts',
          backup: 'tests/backup.test.ts'
        },
        external: ['better-sqlite3'],
        output: { entryFileNames: '[name].test.cjs' }
      }
    }
  }
})
