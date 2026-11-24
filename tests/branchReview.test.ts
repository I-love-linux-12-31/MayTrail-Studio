import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { closeDatabase } from '../src/main/database'
import * as review from './branchReview'

async function run(): Promise<void> {
  let failed = 0
  for (const [name, test] of Object.entries(review)) {
    const userData = mkdtempSync(join(tmpdir(), 'maytrail-review-'))
    try {
      app.setPath('userData', userData)
      await test()
      console.log(`OK   ${name}`)
    } catch (error) {
      failed++
      console.log(`FAIL ${name}\n`, error)
    } finally {
      closeDatabase()
      rmSync(userData, { recursive: true, force: true })
    }
  }
  app.exit(failed ? 1 : 0)
}
void run()
