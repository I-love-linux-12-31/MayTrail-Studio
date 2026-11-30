// Резервная копия всех данных одним файлом (ФТ-14).
//
// Копия — отдельная база SQLite той же схемы, что и рабочая, с меткой
// application_id и таблицей backup_info. В неё входят маршруты, архив и
// настройки. Не входят данные этого компьютера: хэш пароля, сведения о
// последней копии, кэш подложек и кэш дорог OSM — кэши загружаются заново.
//
// Восстановление работает с временной копией выбранного файла: проверяет её,
// поднимает схему копии из прошлых версий миграциями и в одной транзакции
// заменяет маршруты, архив и настройки. Пароль, кэш подложек и данные OSM
// этого компьютера остаются. При ошибке транзакция откатывается целиком.

import Database from 'better-sqlite3'
import { app } from 'electron'
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BackupContents, BackupInfo, BackupRestoreResult } from '@shared/ipc'
import { openDatabase } from '../database'
import { bboxOf, parseLineString } from '../repository/helpers'
import { resetRouteHistory } from '../routeHistory'
import { SCHEMA_VERSION, runMigrations } from '../schema'

export const BACKUP_EXTENSION = 'mtb'

/** Метка файла копии в заголовке SQLite (PRAGMA application_id): «MTBK». */
export const BACKUP_APPLICATION_ID = 0x4d54424b

/** Версия способа хранения копии. Схема базы версионируется отдельно (user_version). */
const BACKUP_FORMAT = 1

/** Автоматических копий перед восстановлением хранится не больше этого числа. */
const SAFETY_COPIES_KEPT = 5
const SAFETY_PREFIX = 'maytrail-before-restore-'

/** Таблицы маршрутов и архива в порядке внешних ключей: родители раньше потомков. */
const DATA_TABLES = ['route', 'node', 'segment', 'segment_surface', 'variant', 'variant_segment'] as const

/**
 * Колонки настроек, которые относятся к этому компьютеру: копия их не
 * переносит, а в файле копии они сброшены к этим значениям.
 */
const LOCAL_SETTINGS: Readonly<Record<string, null | number>> = {
  password_hash: null,
  password_salt: null,
  password_disabled: 0,
  last_backup_at: null,
  last_backup_path: null,
  last_backup_bytes: null
}

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')

const NOT_A_BACKUP = 'Файл не является резервной копией MayTrail'
const DAMAGED = 'Файл копии повреждён'
const NEWER_VERSION = 'Копия сохранена более новой версией MayTrail — обновите приложение и повторите восстановление'

/** Ошибка, текст которой показывается пользователю как есть. */
export class BackupError extends Error {}

/** Имя файла по умолчанию: maytrail-2026-11-24.mtb (дата по местному времени). */
export function defaultBackupName(date = new Date()): string {
  return `maytrail-${localDate(date)}.${BACKUP_EXTENSION}`
}

/** Сколько маршрутов и архивных треков в рабочей базе. */
export function currentContents(): BackupContents {
  return countContents(openDatabase(), 'main')
}

/** Сохраняет маршруты, архив и настройки в файл target (существующий файл заменяется). */
export function createBackup(target: string): BackupInfo {
  const dir = mkdtempSync(join(tmpdir(), 'maytrail-backup-'))
  try {
    const file = join(dir, `backup.${BACKUP_EXTENSION}`)
    const out = new Database(file)
    try {
      runMigrations(out)
      out.pragma(`application_id = ${BACKUP_APPLICATION_ID}`)
      out.exec('CREATE TABLE backup_info (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    } finally {
      out.close()
    }

    const createdAt = sqliteNow()
    const appVersion = app.getVersion()
    // Одна читающая транзакция по рабочей базе — согласованный снимок всех таблиц.
    const contents = withAttached(file, 'backup', db => db.transaction(() => {
      db.exec('DELETE FROM backup.settings')
      for (const table of ['settings', ...DATA_TABLES]) copyRows(db, table, 'main', 'backup')
      db.exec('INSERT INTO backup.segment_rtree SELECT * FROM main.segment_rtree')
      db.exec(`UPDATE backup.settings SET ${Object.entries(LOCAL_SETTINGS).map(([c, v]) => `${c} = ${v ?? 'NULL'}`).join(', ')}`)
      const counts = countContents(db, 'main')
      const meta = db.prepare('INSERT INTO backup.backup_info (key, value) VALUES (?, ?)')
      const entries: [string, string | number][] = [
        ['format', BACKUP_FORMAT], ['app_version', appVersion], ['created_at', createdAt],
        ['routes', counts.routes], ['archive_routes', counts.archiveRoutes]
      ]
      for (const [key, value] of entries) meta.run(key, String(value))
      return counts
    })())

    const bytes = statSync(file).size
    writeReplacing(file, target)
    return { path: target, bytes, createdAt, appVersion, ...contents }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Проверяет файл копии и описывает его содержимое; рабочая база не меняется. */
export function inspectBackup(path: string): BackupInfo {
  const prepared = prepareBackup(path)
  prepared.dispose()
  return prepared.info
}

/**
 * Заменяет маршруты, архив и настройки данными копии. Перед заменой сохраняет
 * текущие данные в safetyDir; без этой копии восстановление не начинается.
 */
export function restoreBackup(path: string, safetyDir: string): BackupRestoreResult {
  const prepared = prepareBackup(path)
  try {
    let safetyCopy: string
    try {
      safetyCopy = saveSafetyCopy(safetyDir)
    } catch (error) {
      console.error('Копия текущих данных перед восстановлением не сохранилась:', error)
      throw new BackupError(`Не удалось сохранить текущие данные перед восстановлением (${describe(error)}). Восстановление отменено`)
    }
    try {
      withAttached(prepared.file, 'restored', db => db.transaction(() => replaceData(db))())
    } catch (error) {
      if (error instanceof BackupError) throw error
      console.error('Восстановление копии не удалось:', error)
      throw new BackupError(`${DAMAGED}: ${describe(error)}. Текущие данные не изменились`)
    }
    // Шаги отмены открытого редактора ссылаются на прежние строки.
    resetRouteHistory()
    return { restored: prepared.info, safetyCopy }
  } finally {
    prepared.dispose()
  }
}

// --- Проверка копии ----------------------------------------------------------

interface PreparedBackup {
  /** Проверенная временная копия, поднятая до текущей схемы. */
  file: string
  info: BackupInfo
  dispose: () => void
}

function prepareBackup(path: string): PreparedBackup {
  const header = readHeader(path)
  if (header.length < 100 || !header.subarray(0, 16).equals(SQLITE_MAGIC) ||
      header.readUInt32BE(68) !== BACKUP_APPLICATION_ID) {
    throw new BackupError(NOT_A_BACKUP)
  }
  const version = header.readUInt32BE(60)
  if (version < 1) throw new BackupError(NOT_A_BACKUP)
  if (version > SCHEMA_VERSION) throw new BackupError(NEWER_VERSION)

  const bytes = statSync(path).size
  const dir = mkdtempSync(join(tmpdir(), 'maytrail-restore-'))
  const dispose = () => rmSync(dir, { recursive: true, force: true })
  try {
    // Выбранный файл не трогаем: миграции и проверки — на временной копии.
    const file = join(dir, `restore.${BACKUP_EXTENSION}`)
    copyFileSync(path, file)
    const db = new Database(file)
    try {
      if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new BackupError(DAMAGED)
      const meta = readBackupMeta(db)
      runMigrations(db)
      if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
        throw new BackupError(`${DAMAGED}: нарушены связи маршрутов, участков и вариантов`)
      }
      if (db.prepare('SELECT count(*) FROM settings WHERE id = 1').pluck().get() !== 1) {
        throw new BackupError(`${DAMAGED}: нет настроек`)
      }
      const info: BackupInfo = { path, bytes, createdAt: meta.createdAt, appVersion: meta.appVersion, ...countContents(db, 'main') }
      return { file, info, dispose }
    } finally {
      db.close()
    }
  } catch (error) {
    dispose()
    if (error instanceof BackupError) throw error
    if (isSqliteError(error)) throw new BackupError(DAMAGED)
    throw error
  }
}

function readHeader(path: string): Buffer {
  let fd: number
  try {
    if (!statSync(path).isFile()) throw new BackupError(NOT_A_BACKUP)
    fd = openSync(path, 'r')
  } catch (error) {
    if (error instanceof BackupError) throw error
    throw new BackupError(`Не удалось открыть файл копии (${describe(error)})`)
  }
  try {
    const header = Buffer.alloc(100)
    const read = readSync(fd, header, 0, header.length, 0)
    return header.subarray(0, read)
  } finally {
    closeSync(fd)
  }
}

function readBackupMeta(db: Database.Database): { createdAt: string; appVersion: string } {
  const exists = db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'backup_info'").pluck().get()
  if (exists !== 1) throw new BackupError(NOT_A_BACKUP)
  const rows = db.prepare('SELECT key, value FROM backup_info').all() as { key: string; value: string }[]
  const meta = new Map(rows.map(row => [row.key, row.value]))
  const format = Number(meta.get('format'))
  if (!Number.isInteger(format) || format < 1) throw new BackupError(NOT_A_BACKUP)
  if (format > BACKUP_FORMAT) throw new BackupError(NEWER_VERSION)
  return { createdAt: meta.get('created_at') ?? '', appVersion: meta.get('app_version') ?? '' }
}

// --- Восстановление ----------------------------------------------------------

function replaceData(db: Database.Database): void {
  // Записи RTree внешние ключи не каскадируют — чистим и строим их сами.
  db.exec('DELETE FROM main.segment_rtree')
  for (const table of [...DATA_TABLES].reverse()) db.exec(`DELETE FROM main.${table}`)
  for (const table of DATA_TABLES) copyRows(db, table, 'restored', 'main')

  const insertBox = db.prepare('INSERT INTO main.segment_rtree (id, min_lng, max_lng, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)')
  const segments = db.prepare('SELECT id, geometry FROM main.segment').all() as { id: number; geometry: string }[]
  for (const { id, geometry } of segments) {
    const box = segmentBox(id, geometry)
    insertBox.run(id, box.minLng, box.maxLng, box.minLat, box.maxLat)
  }

  const columns = columnsOf(db, 'main', 'settings').filter(column => column !== 'id' && !(column in LOCAL_SETTINGS))
  const list = columns.join(', ')
  db.prepare(`UPDATE main.settings SET (${list}) = (SELECT ${list} FROM restored.settings WHERE id = 1) WHERE id = 1`).run()
}

function segmentBox(id: number, geometry: string) {
  try {
    const box = bboxOf(parseLineString(geometry))
    if ([box.minLng, box.maxLng, box.minLat, box.maxLat].every(Number.isFinite)) return box
  } catch {
    // Ниже — общая ошибка с номером участка.
  }
  throw new BackupError(`${DAMAGED}: неверная геометрия участка ${id}. Текущие данные не изменились`)
}

function saveSafetyCopy(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const stamp = `${SAFETY_PREFIX}${localDate(new Date())}-${localTime(new Date())}`
  let target = join(dir, `${stamp}.${BACKUP_EXTENSION}`)
  // Два восстановления за секунду не должны затереть первую автоматическую копию.
  for (let n = 2; existsFile(target); n++) target = join(dir, `${stamp}-${n}.${BACKUP_EXTENSION}`)
  createBackup(target)
  pruneSafetyCopies(dir)
  return target
}

function pruneSafetyCopies(dir: string): void {
  const copies = readdirSync(dir)
    .filter(name => name.startsWith(SAFETY_PREFIX) && name.endsWith(`.${BACKUP_EXTENSION}`))
    .map(name => ({ path: join(dir, name), time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)
  for (const { path } of copies.slice(SAFETY_COPIES_KEPT)) rmSync(path, { force: true })
}

// --- Общее -------------------------------------------------------------------

function withAttached<T>(file: string, schema: string, work: (db: Database.Database) => T): T {
  const db = openDatabase()
  db.prepare(`ATTACH DATABASE ? AS ${schema}`).run(file)
  try {
    return work(db)
  } finally {
    db.exec(`DETACH DATABASE ${schema}`)
  }
}

/** Переносит все строки таблицы; колонки — по рабочей схеме, у копии она та же. */
function copyRows(db: Database.Database, table: string, from: string, to: string): void {
  const list = columnsOf(db, 'main', table).join(', ')
  db.exec(`INSERT INTO ${to}.${table} (${list}) SELECT ${list} FROM ${from}.${table}`)
}

function columnsOf(db: Database.Database, schema: string, table: string): string[] {
  return db.prepare('SELECT name FROM pragma_table_info(?, ?) ORDER BY cid').pluck().all(table, schema) as string[]
}

function countContents(db: Database.Database, schema: string): BackupContents {
  const row = db.prepare(
    `SELECT coalesce(sum(is_archive = 0), 0) AS routes, coalesce(sum(is_archive <> 0), 0) AS archiveRoutes FROM ${schema}.route`
  ).get() as BackupContents
  return { routes: row.routes, archiveRoutes: row.archiveRoutes }
}

/** Записывает файл через временное имя: при сбое прежний файл с тем же именем цел. */
function writeReplacing(source: string, target: string): void {
  const part = `${target}.part`
  try {
    copyFileSync(source, part)
    renameSync(part, target)
  } catch (error) {
    rmSync(part, { force: true })
    throw new BackupError(`Не удалось записать файл копии (${describe(error)})`)
  }
}

function existsFile(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

function isSqliteError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SqliteError'
}

function describe(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && !isSqliteError(error)) {
    return error.code
  }
  return error instanceof Error ? error.message : String(error)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function localTime(date: Date): string {
  return `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** Время в формате datetime('now'): UTC без зоны. */
function sqliteNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}
