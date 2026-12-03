// Резервная копия (ФТ-14): копия, загруженная на другом компьютере,
// восстанавливает все маршруты, архив и настройки.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { app } from 'electron'
import { BACKUP_APPLICATION_ID, createBackup, currentContents, inspectBackup, restoreBackup } from '../src/main/backup/backup'
import { closeDatabase, openDatabase } from '../src/main/database'
import { createPassword, getAuthStatus, resetSessionForTests, skipPassword } from '../src/main/auth/session'
import { getSettings, updateSettings } from '../src/main/repository/settings'
import { createNode, createRoute, createSegment, createSurface, findSegmentsInBounds } from '../src/main/repository/route'
import { approveVariant, createVariant, setVariantSegments } from '../src/main/repository/variant'
import { replaceOsmWays } from '../src/main/repository/osm'
import { putTile } from '../src/main/repository/tile'
import { openRouteEditor, recordRouteEdit } from '../src/main/routeHistory'
import { runMigrations } from '../src/main/schema'
import type { Node } from '../src/shared/model'

const DATA_TABLES = ['route', 'node', 'segment', 'segment_surface', 'variant', 'variant_segment']
const LOCAL_SETTINGS = ['password_hash', 'password_salt', 'password_disabled', 'last_backup_at', 'last_backup_path', 'last_backup_bytes']

let scratch = ''

/** Отдельный каталог данных — как отдельный компьютер. */
function useComputer(name: string): string {
  closeDatabase()
  resetSessionForTests()
  const userData = join(scratch, name)
  mkdirSync(userData)
  app.setPath('userData', userData)
  return userData
}

function segment(start: Node, end: Node) {
  return createSegment({
    routeId: start.routeId,
    startNodeId: start.id,
    endNodeId: end.id,
    geometry: { type: 'LineString', coordinates: [[start.lng, start.lat], [(start.lng + end.lng) / 2, start.lat + 0.001], [end.lng, end.lat]] },
    lengthM: 1000
  })
}

/** Рабочий маршрут с двумя вариантами (утверждённый и черновик, общий участок в обратную сторону) и архивный трек. */
function fillData(): void {
  const route = createRoute({ name: 'Майская прогулка 2027', year: 2027, doNotSnap: true })
  const a = createNode(route.id, 56.84, 60.59)
  const b = createNode(route.id, 56.84, 60.61)
  const c = createNode(route.id, 56.85, 60.62)
  const d = createNode(route.id, 56.83, 60.62)
  const shared = segment(a, b)
  const north = segment(b, c)
  const south = segment(b, d)
  createSurface({ segmentId: shared.id, fromM: 0, toM: 400, surface: 'asphalt', source: 'manual' })
  createSurface({ segmentId: shared.id, fromM: 400, toM: 1000, surface: 'trail', source: 'osm' })
  const approved = createVariant({ routeId: route.id, name: 'Север' })
  const draft = createVariant({ routeId: route.id, name: 'Юг' })
  setVariantSegments(approved.id, [shared.id, north.id])
  setVariantSegments(draft.id, [south.id, shared.id], [shared.id])
  approveVariant(route.id, approved.id)

  const archive = createRoute({ name: 'Через Шарташ', year: 1984, isArchive: true })
  const x = createNode(archive.id, 56.86, 60.65)
  const y = createNode(archive.id, 56.87, 60.67)
  segment(x, y)
}

function dump(db = openDatabase()) {
  const tables = Object.fromEntries(DATA_TABLES.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
  const settings = db.prepare('SELECT * FROM settings').get() as Record<string, unknown>
  for (const column of LOCAL_SETTINGS) delete settings[column]
  return { tables, settings }
}

function countRows(sql: string, db = openDatabase()): number {
  return db.prepare(sql).pluck().get() as number
}

async function testRoundTripToAnotherComputer(): Promise<void> {
  // Компьютер организатора: пароль, маршруты, настройки, кэши.
  useComputer('first')
  assert.deepEqual(await createPassword('пароль-первого'), { ok: true })
  fillData()
  updateSettings({ speedTrail: 3.2, snapToleranceM: 40, districtMinLat: 56.5, tileCacheLimitMb: 1024, backupReminderDays: 14, suggestResnap: false })
  replaceOsmWays([{ osmId: 'way/1', geometry: { type: 'LineString', coordinates: [[60.6, 56.84], [60.61, 56.84]] }, tags: { highway: 'path' }, surface: 'trail' }])
  putTile('osm', 12, 2780, 1190, 'png', 2048)
  const original = dump()
  const file = join(scratch, 'Копии', 'maytrail-2026-11-24.mtb')
  mkdirSync(join(scratch, 'Копии'))

  const info = createBackup(file)
  assert.deepEqual({ routes: info.routes, archiveRoutes: info.archiveRoutes }, { routes: 1, archiveRoutes: 1 })
  assert.equal(info.bytes, statSync(file).size)
  assert.ok(!existsSync(`${file}.part`), 'Временный файл не остаётся рядом с копией')

  const backup = new Database(file, { readonly: true })
  try {
    assert.equal(backup.pragma('application_id', { simple: true }), BACKUP_APPLICATION_ID)
    assert.equal(countRows('SELECT count(*) FROM settings WHERE password_hash IS NOT NULL OR password_salt IS NOT NULL', backup), 0, 'Хэш пароля в копию не попадает')
    assert.equal(countRows('SELECT count(*) FROM settings WHERE password_disabled <> 0', backup), 0, 'Режим входа в копию не попадает')
    assert.equal(countRows('SELECT count(*) FROM tile', backup), 0, 'Кэш подложек в копию не входит')
    assert.equal(countRows('SELECT count(*) FROM osm_way', backup), 0, 'Кэш дорог OSM в копию не входит')
    assert.deepEqual(dump(backup).tables, original.tables, 'В копии все маршруты, узлы, участки, покрытие и варианты')
  } finally {
    backup.close()
  }

  // Другой компьютер: свой пароль, свой маршрут, свои кэши.
  const second = useComputer('second')
  assert.deepEqual(await createPassword('пароль-второго'), { ok: true })
  createRoute({ name: 'Черновик второго компьютера', year: 2026 })
  putTile('google_sat', 14, 11000, 4800, 'jpg', 4096)
  replaceOsmWays([{ osmId: 'way/2', geometry: { type: 'LineString', coordinates: [[61, 57], [61.01, 57]] }, tags: {}, surface: 'unknown' }])
  const password = getSettings().passwordHash
  const before = dump()
  // Открытый редактор: его история после восстановления недействительна.
  const local = createRoute({ name: 'Открыт в редакторе', year: 2026 })
  openRouteEditor(local.id)

  assert.deepEqual(inspectBackup(file).createdAt, info.createdAt, 'Проверка копии не меняет данные')
  assert.deepEqual(currentContents(), { routes: 2, archiveRoutes: 0 })

  const result = restoreBackup(file, join(second, 'backups'))
  const restored = dump()
  assert.deepEqual(restored.tables, original.tables, 'Маршруты и архив совпадают с исходными')
  assert.deepEqual(restored.settings, original.settings, 'Настройки совпадают с исходными')
  assert.equal(getSettings().passwordHash, password, 'Пароль этого компьютера сохраняется')
  assert.equal(countRows('SELECT count(*) FROM tile'), 1, 'Кэш подложек этого компьютера сохраняется')
  assert.equal(countRows("SELECT count(*) FROM osm_way WHERE osm_id = 'way/2'"), 1, 'Данные OSM этого компьютера сохраняются')
  assert.equal(findSegmentsInBounds({ minLng: 60.58, maxLng: 60.63, minLat: 56.82, maxLat: 56.86 }).length, 3, 'Пространственный индекс участков построен заново')
  assert.equal(countRows('SELECT count(*) FROM segment_rtree'), countRows('SELECT count(*) FROM segment'))
  assert.throws(() => recordRouteEdit(local.id, () => undefined), /Откройте маршрут заново/, 'История редактора сброшена')

  // Автоматическая копия хранит прежние данные второго компьютера.
  assert.ok(existsSync(result.safetyCopy))
  assert.equal(inspectBackup(result.safetyCopy).routes, 2)
  restoreBackup(result.safetyCopy, join(second, 'backups'))
  const back = dump()
  assert.deepEqual(back.tables.route.filter((row: any) => row.name !== 'Открыт в редакторе'), before.tables.route, 'Из автоматической копии возвращаются прежние данные')
  assert.deepEqual(back.settings, before.settings)

  // Автоматических копий хранится не больше пяти, имена не повторяются.
  for (let i = 0; i < 6; i++) restoreBackup(file, join(second, 'backups'))
  assert.equal(readdirSync(join(second, 'backups')).length, 5)
}

async function testRejectsForeignAndDamagedFiles(): Promise<void> {
  const dir = useComputer('rejects')
  fillData()
  const before = dump()
  const safety = join(dir, 'backups')
  const reject = (path: string, message: RegExp, note: string) => {
    assert.throws(() => restoreBackup(path, safety), message, note)
    assert.deepEqual(dump(), before, `${note}: данные не изменились`)
  }

  const text = join(scratch, 'notes.mtb')
  writeFileSync(text, 'это не копия')
  reject(text, /не является резервной копией/, 'Текстовый файл')
  reject(join(scratch, 'нет-такого.mtb'), /Не удалось открыть файл копии/, 'Несуществующий файл')
  closeDatabase()
  reject(join(dir, 'maytrail.sqlite'), /не является резервной копией/, 'Рабочая база без метки копии')

  const newer = join(scratch, 'newer.mtb')
  createBackup(newer)
  const edit = new Database(newer)
  edit.pragma('user_version = 999')
  edit.close()
  reject(newer, /более новой версией/, 'Копия более новой схемы')

  const truncated = join(scratch, 'truncated.mtb')
  createBackup(truncated)
  truncateSync(truncated, 4096)
  reject(truncated, /повреждён/, 'Обрезанный файл')

  const broken = join(scratch, 'broken-links.mtb')
  createBackup(broken)
  const links = new Database(broken)
  links.pragma('foreign_keys = OFF')
  links.exec('DELETE FROM node WHERE id = (SELECT min(id) FROM node)')
  links.close()
  reject(broken, /нарушены связи/, 'Копия с оборванными связями')
  assert.ok(!existsSync(safety), 'Отклонённая копия не создаёт автоматическую копию')
}

async function testFailedRestoreKeepsData(): Promise<void> {
  const dir = useComputer('rollback')
  fillData()
  const file = join(scratch, 'bad-geometry.mtb')
  createBackup(file)
  const edit = new Database(file)
  edit.exec("UPDATE segment SET geometry = 'не json' WHERE id = (SELECT max(id) FROM segment)")
  edit.close()

  createRoute({ name: 'Добавлен после копии', year: 2027 })
  const before = dump()
  assert.throws(() => restoreBackup(file, join(dir, 'backups')), /неверная геометрия участка .*Текущие данные не изменились/)
  assert.deepEqual(dump(), before, 'Ошибка посреди замены откатывает транзакцию целиком')
  // Копия не осталась подключённой: следующее восстановление проходит.
  const good = join(scratch, 'good.mtb')
  createBackup(good)
  restoreBackup(good, join(dir, 'backups'))
  assert.deepEqual(dump(), before)
}

async function testOldSchemaBackup(): Promise<void> {
  const dir = useComputer('old-schema')
  // Копия из первой версии схемы: без reversed, osm_way_id, напоминаний о копии.
  const file = join(scratch, 'v1.mtb')
  const old = new Database(file)
  runMigrations(old, 1)
  old.pragma(`application_id = ${BACKUP_APPLICATION_ID}`)
  old.exec(`
    CREATE TABLE backup_info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO backup_info VALUES ('format', '1'), ('app_version', '0.0.9'), ('created_at', '2026-05-01 10:00:00');
    UPDATE settings SET speed_asphalt = 6, tile_cache_limit_mb = 512;
    INSERT INTO route (id, name, year) VALUES (7, 'Старый маршрут', 2025);
    INSERT INTO node (id, route_id, lat, lng) VALUES (1, 7, 56.8, 60.6), (2, 7, 56.81, 60.61);
    INSERT INTO segment (id, route_id, start_node_id, end_node_id, geometry)
      VALUES (3, 7, 1, 2, '{"type":"LineString","coordinates":[[60.6,56.8],[60.61,56.81]]}');
    INSERT INTO variant (id, route_id, name, status) VALUES (4, 7, 'A', 'approved');
    INSERT INTO variant_segment (variant_id, segment_id, position) VALUES (4, 3, 0);
  `)
  old.close()

  assert.deepEqual(inspectBackup(file), { path: file, bytes: statSync(file).size, createdAt: '2026-05-01 10:00:00', appVersion: '0.0.9', routes: 1, archiveRoutes: 0 })
  restoreBackup(file, join(dir, 'backups'))
  const db = openDatabase()
  assert.deepEqual(db.prepare('SELECT variant_id, segment_id, position, reversed FROM variant_segment').all(), [{ variant_id: 4, segment_id: 3, position: 0, reversed: 0 }])
  const settings = getSettings()
  assert.equal(settings.speedAsphalt, 6)
  assert.equal(settings.tileCacheLimitMb, 2048, 'Миграции копии применяются так же, как к рабочей базе')
  assert.equal(settings.backupReminderDays, 7, 'Новые настройки получают значения по умолчанию')
  assert.equal(countRows('SELECT count(*) FROM segment_rtree'), 1)
}

/** Пароль необязателен: режим входа (с паролем или без) остаётся от компьютера, где копию восстановили. */
async function testPasswordModeStaysLocal(): Promise<void> {
  // Копия с компьютера без пароля.
  useComputer('open')
  assert.deepEqual(await skipPassword(), { ok: true })
  fillData()
  const fromOpen = join(scratch, 'open.mtb')
  createBackup(fromOpen)

  // Восстановление на компьютере с паролем: пароль по-прежнему нужен.
  const locked = useComputer('locked')
  assert.deepEqual(await createPassword('пароль-с-паролем'), { ok: true })
  restoreBackup(fromOpen, join(locked, 'backups'))
  assert.equal(currentContents().routes, 1)
  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), { hasPassword: true, setupRequired: false, unlocked: false }, 'Компьютер с паролем остаётся с паролем')

  // Копия с компьютера с паролем на компьютере без пароля: вход по-прежнему не нужен.
  const fromLocked = join(scratch, 'locked.mtb')
  createBackup(fromLocked)
  const open = useComputer('open-second')
  assert.deepEqual(await skipPassword(), { ok: true })
  restoreBackup(fromLocked, join(open, 'backups'))
  resetSessionForTests()
  assert.deepEqual(getAuthStatus(), { hasPassword: false, setupRequired: false, unlocked: true }, 'Компьютер без пароля остаётся без пароля')
}

async function run(): Promise<void> {
  const tests = { testRoundTripToAnotherComputer, testRejectsForeignAndDamagedFiles, testFailedRestoreKeepsData, testOldSchemaBackup, testPasswordModeStaysLocal }
  for (const [name, test] of Object.entries(tests)) {
    scratch = mkdtempSync(join(tmpdir(), 'maytrail-backup-test-'))
    try {
      await test()
      console.log(`OK: ${name}`)
    } finally {
      closeDatabase()
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

run().then(
  () => app.exit(0),
  (error: unknown) => {
    console.error(error)
    app.exit(1)
  }
)
