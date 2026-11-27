import { open, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import type { RouteExportFormat, VariantExportRequest } from '@shared/ipc'
import type { LineString, Route } from '@shared/model'
import { exportFileName, variantLetter } from '@shared/exportNames'
import { variantLines } from '@shared/variantPath'
import { buildGpx } from './gpx/exportGpx'
import { buildKml } from './kml/exportKml'
import { createKmz } from './kml/kmz'
import { getRouteDetails } from './routeOverview'

export function exportContent(format: RouteExportFormat, route: Route, title: string | null, lines: LineString[]): string | Buffer {
  if (format === 'gpx') return buildGpx(route, title, lines)
  const kml = buildKml(route, title, lines)
  return format === 'kmz' ? createKmz(kml) : kml
}

export async function exportVariants(input: unknown): Promise<string[]> {
  if (!input || typeof input !== 'object') throw new Error('Некорректный запрос экспорта')
  const { routeId, folder, variantIds, formats } = input as VariantExportRequest
  if (!Number.isSafeInteger(routeId) || !Array.isArray(variantIds) || !variantIds.length ||
      !variantIds.every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('Выберите варианты для экспорта')
  if (!Array.isArray(formats) || !formats.length || !formats.every(f => ['gpx', 'kml', 'kmz'].includes(f))) {
    throw new Error('Выберите формат экспорта')
  }
  if (typeof folder !== 'string' || !isAbsolute(folder)) throw new Error('Выберите папку или укажите её полный путь')

  const { route, variants, segments } = getRouteDetails(routeId)
  const byId = new Map(segments.map(s => [s.id, s]))
  const jobs = [...new Set(variantIds)].flatMap(id => {
    const index = variants.findIndex(v => v.id === id)
    if (index < 0) throw new Error('Выбранный вариант отсутствует в маршруте')
    const variant = variants[index]
    const letter = variantLetter(index)
    const title = variant.name || `Вариант ${letter}`
    const lines = variantLines(variant.segmentIds.map(key => byId.get(key)!), variant.reversedSegmentIds)
    if (!lines.length) throw new Error(`Вариант ${letter} не содержит линии для экспорта`)
    return [...new Set(formats)].map(format => ({
      path: join(folder, exportFileName(route, letter, title, format)), title, lines, format
    }))
  })

  const created: string[] = []
  let currentPath = folder
  try {
    for (const job of jobs) {
      currentPath = job.path
      const content = exportContent(job.format, route, job.title, job.lines)
      const file = await open(job.path, 'wx')
      created.push(job.path)
      try {
        await file.writeFile(content)
      } finally {
        await file.close()
      }
    }
    return created
  } catch (error) {
    const cleanup = await Promise.allSettled(created.map(path => unlink(path)))
    const failed = created.filter((_, i) => cleanup[i].status === 'rejected')
    const code = (error as NodeJS.ErrnoException).code
    const message = code === 'EEXIST' ? `Файл «${basename(currentPath)}» уже существует. Выберите другую папку.`
      : `Не удалось сохранить «${basename(currentPath)}» в папке «${folder}». ${(error as Error).message}`
    throw new Error(failed.length ? `${message} Не удалось удалить: ${failed.join(', ')}` : message)
  }
}
