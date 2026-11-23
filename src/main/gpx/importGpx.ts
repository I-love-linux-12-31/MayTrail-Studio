import type Database from 'better-sqlite3'
import type { GpxDestination, GpxFileReport, GpxImportReport, GpxRouteReport } from '@shared/ipc'
import type { GpxEntity, GpxParseResult } from './parseGpx'
import { openDatabase } from '../database'
import { createNode, createRoute, createSegment, createVariant, polylineLengthM, setVariantSegments } from '../repository'
import { GpxParseError, parseGpx } from './parseGpx'

// Импорт разобранного GPX в базу (ФТ-09). Каждый <trk> и <rte> файла становится
// отдельным маршрутом в выбранном списке. Геометрия переносится целиком, без прореживания и
// удаления дубликатов — критерий приёмки К3 («загружено без потери точек»).
//
// Отчёт импорта перечисляет, что загружено, что пропущено и почему. Как и
// остальные потребители репозитория (см. docs/DB_SCHEMA.md, §6), импорт пишет
// в единственное соединение из database.ts.

export interface GpxSourceFile {
  fileName: string
  /** Содержимое файла; null — прочитать не удалось. */
  content: string | null
  /** Причина неудачного чтения (код ошибки), попадает в отчёт. */
  readError?: string
}

const MIN_YEAR = 1900
const MAX_YEAR = 2100

export function importGpxFiles(
  files: readonly GpxSourceFile[], year: number, destination: GpxDestination = 'archive'
): GpxImportReport {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`Год импорта должен быть целым числом от ${MIN_YEAR} до ${MAX_YEAR}, получено: ${year}`)
  }
  const db = openDatabase()
  const report: GpxImportReport = { files: [], importedRoutes: 0, skippedRoutes: 0 }
  // Имена уникальны в пределах одной операции импорта, чтобы записи архива
  // различались в списке; повторы за пределами операции не проверяем.
  const usedNames = new Set<string>()
  for (const file of files) {
    const fileReport = importFile(db, file, year, destination, usedNames)
    report.files.push(fileReport)
    report.importedRoutes += fileReport.routes.filter(route => route.imported).length
    report.skippedRoutes += fileReport.routes.filter(route => !route.imported).length
  }
  return report
}

function importFile(
  db: Database.Database,
  file: GpxSourceFile,
  year: number,
  destination: GpxDestination,
  usedNames: Set<string>
): GpxFileReport {
  const fileReport: GpxFileReport = { fileName: file.fileName, year, destination, error: null, routes: [], waypointCount: 0 }
  if (file.content === null) {
    fileReport.error = file.readError ? `не удалось прочитать файл (${file.readError})` : 'не удалось прочитать файл'
    return fileReport
  }

  let parsed: GpxParseResult
  try {
    parsed = parseGpx(file.content)
  } catch (error) {
    fileReport.error = error instanceof GpxParseError ? error.message : 'файл не удалось разобрать как GPX'
    return fileReport
  }
  fileReport.waypointCount = parsed.waypointCount
  if (parsed.entities.length === 0) {
    fileReport.error = 'в файле нет треков и маршрутов'
    return fileReport
  }

  try {
    // Файл пишется одной транзакцией: частично загруженный архив недопустим.
    // Вложенные вызовы create* транзакций репозитория становятся savepoint-ами.
    db.transaction(() => {
      for (const entity of parsed.entities) {
        fileReport.routes.push(importEntity(entity, year, file.fileName, destination, usedNames))
      }
    })()
  } catch (error) {
    // Отчёт собран внутри откаченной транзакции — записи о маршрутах недействительны.
    fileReport.routes = []
    fileReport.error = `импорт в базу не выполнен: ${describeError(error)}`
  }
  return fileReport
}

function importEntity(
  entity: GpxEntity,
  year: number,
  fileName: string,
  destination: GpxDestination,
  usedNames: Set<string>
): GpxRouteReport {
  const draft: GpxRouteReport = {
    kind: entity.kind,
    routeId: null,
    name: resolveName(entity, fileName),
    year,
    pointCount: entity.segments.reduce((sum, points) => sum + points.length, 0),
    lengthM: null,
    imported: false,
    error: null
  }
  const parts = entity.segments.filter(points => points.length)
  if (!parts.length) return { ...draft, error: 'не содержит точек' }
  if (parts.some(points => points.length < 2)) return { ...draft, error: 'часть трека содержит единственную точку — линию построить невозможно' }

  const name = uniqueName(draft.name, usedNames)
  const route = createRoute({ name, year, isArchive: destination === 'archive' })
  const variant = createVariant({ routeId: route.id })
  let lengthM = 0
  const ids = parts.map(points => {
    const [startLng, startLat] = points[0]
    const [endLng, endLat] = points[points.length - 1]
    const start = createNode(route.id, startLat, startLng)
    const end = createNode(route.id, endLat, endLng)
    const length = polylineLengthM(points)
    lengthM += length
    return createSegment({ routeId: route.id, startNodeId: start.id, endNodeId: end.id,
      geometry: { type: 'LineString', coordinates: points }, lengthM: length }).id
  })
  setVariantSegments(variant.id, ids)
  return { ...draft, name, routeId: route.id, imported: true, lengthM }
}

function resolveName(entity: GpxEntity, fileName: string): string {
  if (entity.name !== null && entity.name !== '') return entity.name
  return baseName(fileName)
}

/** Имя файла без каталога и расширения — запасное имя маршрута. */
function baseName(fileName: string): string {
  const withDirectory = fileName.split(/[\\/]/).pop() ?? fileName
  const withoutExtension = withDirectory.replace(/\.gpx$/i, '')
  return withoutExtension !== '' ? withoutExtension : withDirectory
}

function uniqueName(candidate: string, usedNames: Set<string>): string {
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate)
    return candidate
  }
  for (let attempt = 2; ; attempt++) {
    const next = `${candidate} (${attempt})`
    if (!usedNames.has(next)) {
      usedNames.add(next)
      return next
    }
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
