import type Database from 'better-sqlite3'
import type { GpxFileReport, GpxImportReport, GpxRouteReport } from '@shared/ipc'
import type { GpxEntity, GpxParseResult } from './parseGpx'
import type { LineString, Position } from '@shared/model'
import { openDatabase } from '../database'
import { createNode, createRoute, createSegment, createVariant, setVariantSegments } from '../repository'
import { GpxParseError, parseGpx } from './parseGpx'

// Импорт разобранного GPX в базу (ФТ-09). Каждый <trk> и <rte> файла становится
// отдельным архивным маршрутом: «файл с несколькими маршрутами даёт несколько
// записей архива» (ТЗ 5.2). Геометрия переносится целиком, без прореживания и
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

/**
 * Импортирует файлы как архивные маршруты года year. Год один на всю операцию —
 * «назначается при импорте, его можно исправить» (ФТ-09); разброс годов между
 * файлами пользователь разбивает на несколько импортов.
 */
export function importGpxFiles(files: readonly GpxSourceFile[], year: number): GpxImportReport {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`Год импорта должен быть целым числом от ${MIN_YEAR} до ${MAX_YEAR}, получено: ${year}`)
  }
  const db = openDatabase()
  const report: GpxImportReport = { files: [], importedRoutes: 0, skippedRoutes: 0 }
  // Имена уникальны в пределах одной операции импорта, чтобы записи архива
  // различались в списке; повторы за пределами операции не проверяем.
  const usedNames = new Set<string>()
  for (const file of files) {
    const fileReport = importFile(db, file, year, usedNames)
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
  usedNames: Set<string>
): GpxFileReport {
  const fileReport: GpxFileReport = { fileName: file.fileName, error: null, routes: [], waypointCount: 0 }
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
        fileReport.routes.push(importEntity(entity, year, file.fileName, usedNames))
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
  usedNames: Set<string>
): GpxRouteReport {
  const draft: GpxRouteReport = {
    kind: entity.kind,
    routeId: null,
    name: resolveName(entity, fileName),
    year,
    pointCount: entity.points.length,
    lengthM: null,
    imported: false,
    error: null,
    geometry: null
  }
  if (entity.points.length === 0) return { ...draft, error: 'не содержит точек' }
  if (entity.points.length === 1) {
    return { ...draft, error: 'содержит единственную точку — линию построить невозможно' }
  }

  const name = uniqueName(draft.name, usedNames)
  const geometry: LineString = { type: 'LineString', coordinates: entity.points }
  const start = entity.points[0]
  const end = entity.points[entity.points.length - 1]
  const route = createRoute({ name, year, isArchive: true })
  const startNode = createNode(route.id, start[1], start[0])
  const endNode = createNode(route.id, end[1], end[0])
  const segment = createSegment({
    routeId: route.id,
    startNodeId: startNode.id,
    endNodeId: endNode.id,
    geometry,
    // Кэш длины для отчёта и показа; точный геодезический расчёт статистики (ФТ-07,
    // сходимость с QGIS) делается отдельной функцией при расчётах.
    lengthM: polylineLengthM(entity.points)
  })
  const variant = createVariant({ routeId: route.id })
  setVariantSegments(variant.id, [segment.id])
  return { ...draft, name, routeId: route.id, imported: true, lengthM: segment.lengthM, geometry }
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

const EARTH_RADIUS_M = 6371008.8 // средний радиус Земли (IUGG)

/** Длина ломаной в метрах по формуле гаверсинусов (координаты [lng, lat]). */
export function polylineLengthM(points: readonly Position[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += haversineM(points[i - 1], points[i])
  }
  return total
}

function haversineM([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const a = sinLat * sinLat + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLng * sinLng
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)))
}
