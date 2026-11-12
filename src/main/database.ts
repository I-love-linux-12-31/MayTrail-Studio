import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'node:path'
import { runMigrations } from './schema'

let db: Database.Database | undefined

/** Открывает (или создаёт) файл базы в каталоге данных пользователя. */
export function openDatabase(): Database.Database {
  if (db) return db

  db = new Database(join(app.getPath('userData'), 'maytrail.sqlite'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}

export function getSqliteVersion(): string {
  const row = openDatabase().prepare('SELECT sqlite_version() AS version').get() as { version: string }
  return row.version
}

export function closeDatabase(): void {
  db?.close()
  db = undefined
}
