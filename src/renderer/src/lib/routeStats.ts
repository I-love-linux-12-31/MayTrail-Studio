import { variantLines, variantSteps } from '@shared/variantPath'
import type { AppSettings, RouteDetails, SegmentDetails, VariantDetails } from '@shared/ipc'
import { SURFACES, type LineString, type Surface } from '@shared/model'
import { variantLetter } from './format'

// Расчёты для показа варианта (ФТ-07, ФТ-08): длины участков, протяжённость по
// типам покрытия, время от старта до каждого узла. Время = сумма «длина /
// скорость» по фрагментам покрытия; непокрытая часть участка — «неизвестно».

export const SURFACE_TITLE: Record<Surface, string> = {
  asphalt: 'Асфальт',
  ground: 'Грунт',
  trail: 'Тропа',
  unknown: 'Неизвестно'
}

export const SURFACE_SHORT: Record<Surface, string> = {
  asphalt: 'асфальт',
  ground: 'грунт',
  trail: 'тропа',
  unknown: 'неизв.'
}

export type Speeds = Record<Surface, number>

/** Скорости из настроек; до их загрузки — значения по умолчанию из схемы базы. */
export function speedsOf(settings: AppSettings | null): Speeds {
  return {
    asphalt: settings?.speedAsphalt ?? 5,
    ground: settings?.speedGround ?? 4.5,
    trail: settings?.speedTrail ?? 4,
    unknown: settings?.speedUnknown ?? 4
  }
}

export type SurfaceMeters = Record<Surface, number>

function emptyMeters(): SurfaceMeters {
  return { asphalt: 0, ground: 0, trail: 0, unknown: 0 }
}

export interface SegmentStats {
  segment: SegmentDetails
  /** Номер участка в варианте, с 1. */
  number: number
  fromLabel: string
  toLabel: string
  lengthM: number
  hours: number
  meters: SurfaceMeters
  /** Самое протяжённое покрытие участка — для подписи в списке. */
  mainSurface: Surface
  mixedSurface: boolean
  surfaceSource: string
  reversed: boolean
}

export interface NodeTime {
  prefixLength: number
  nodeId: number
  label: string
  shortLabel: string
  distanceM: number
  hours: number
}

export interface VariantStats {
  variant: VariantDetails
  letter: string
  title: string
  segments: SegmentStats[]
  lengthM: number
  hours: number
  meters: SurfaceMeters
  /** Узлы по ходу варианта: старт, промежуточные узлы, финиш. */
  nodes: NodeTime[]
  /** Длина участков с «не привязывать» — идут вне троп сознательно. */
  offTrailM: number
  outdatedCount: number
}

/** Протяжённость участка по типам покрытия; непокрытое — «неизвестно». */
export function surfaceMeters(segment: SegmentDetails): SurfaceMeters {
  const meters = emptyMeters()
  let covered = 0
  for (const fragment of segment.surfaces) {
    const from = Math.max(0, Math.min(fragment.fromM, segment.lengthM))
    const to = Math.max(from, Math.min(fragment.toM, segment.lengthM))
    meters[fragment.surface] += to - from
    covered += to - from
  }
  meters.unknown += Math.max(0, segment.lengthM - covered)
  return meters
}

function surfaceSourceLabel(segment: SegmentDetails): string {
  const sources = new Set(segment.surfaces.map(f => f.source))
  if (sources.size > 1) return 'OSM и вручную'
  if (sources.has('manual')) return 'вручную'
  return sources.has('osm') ? 'из OSM' : 'нет данных'
}

export function hoursFor(meters: SurfaceMeters, speeds: Speeds): number {
  return SURFACES.reduce((sum, surface) => sum + meters[surface] / 1000 / speeds[surface], 0)
}

export function mainSurfaceOf(meters: SurfaceMeters): Surface {
  return SURFACES.reduce((best, surface) => (meters[surface] > meters[best] ? surface : best), 'unknown' as Surface)
}

/** Статистика варианта index (буква по порядку: A, B, C…). */
export function computeVariantStats(
  details: RouteDetails,
  variant: VariantDetails,
  index: number,
  speeds: Speeds
): VariantStats {
  const segmentsById = new Map(details.segments.map(segment => [segment.id, segment]))
  const ordered = variant.segmentIds
    .map(id => segmentsById.get(id))
    .filter((segment): segment is SegmentDetails => segment !== undefined)

  // Узлы по ходу варианта: участок может быть пройден в обратную сторону.
  const steps = variantSteps(ordered, variant.reversedSegmentIds)
  const nodeCount = steps.length + steps.filter(step => step.beginsPart).length
  const meters = emptyMeters()
  const nodes: NodeTime[] = []
  let distanceM = 0
  let hours = 0
  function visit(nodeId: number, prefixLength: number): void {
    nodes.push({ nodeId, prefixLength, ...labelForNode(nodes.length, nodeCount), distanceM, hours })
  }

  const segments = ordered.map((segment, position): SegmentStats => {
    const step = steps[position]
    if (step.beginsPart) visit(step.start, position)
    const fromLabel = nodes[nodes.length - 1].shortLabel
    const segmentMeters = surfaceMeters(segment)
    const segmentHours = hoursFor(segmentMeters, speeds)
    for (const surface of SURFACES) meters[surface] += segmentMeters[surface]
    distanceM += segment.lengthM
    hours += segmentHours
    visit(step.end, position + 1)
    return {
      segment,
      number: position + 1,
      fromLabel,
      toLabel: nodes[nodes.length - 1].shortLabel,
      lengthM: segment.lengthM,
      hours: segmentHours,
      meters: segmentMeters,
      mainSurface: mainSurfaceOf(segmentMeters),
      mixedSurface: SURFACES.filter(type => segmentMeters[type] > 0).length > 1,
      surfaceSource: surfaceSourceLabel(segment),
      reversed: step.reverse
    }
  })

  const letter = variantLetter(index)
  return {
    variant,
    letter,
    title: variant.name ?? `Вариант ${letter}`,
    segments,
    lengthM: distanceM,
    hours,
    meters,
    nodes,
    offTrailM: ordered.filter(segment => details.route.doNotSnap || segment.doNotSnap).reduce((sum, segment) => sum + segment.lengthM, 0),
    outdatedCount: ordered.filter(segment => segment.state === 'snap_outdated').length
  }
}

function labelForNode(position: number, count: number): { label: string; shortLabel: string } {
  if (position === 0) return { label: 'Старт', shortLabel: 'Старт' }
  if (position === count - 1) return { label: 'Финиш', shortLabel: 'Финиш' }
  return { label: `Узел ${position}`, shortLabel: `У${position}` }
}

// --- Цвета вариантов на карте (макет E4) --------------------------------------

export const LINE_COLORS = [
  { id: 'black', title: 'Чёрный', css: 'var(--line-black)' },
  { id: 'blue', title: 'Синий', css: 'var(--line-blue)' },
  { id: 'green', title: 'Зелёный', css: 'var(--line-green)' },
  { id: 'purple', title: 'Фиолетовый', css: 'var(--line-purple)' }
] as const

export type LineColorId = (typeof LINE_COLORS)[number]['id']

/** Цвет по умолчанию: A — чёрный, B — синий, C — зелёный, D — фиолетовый, дальше по кругу. */
export function defaultLineColor(index: number): LineColorId {
  return LINE_COLORS[index % LINE_COLORS.length].id
}

export function lineColorCss(id: LineColorId): string {
  return LINE_COLORS.find(color => color.id === id)?.css ?? 'var(--line-black)'
}

/**
 * Leaflet рисует линии атрибутами SVG, где var() не работает: значение
 * CSS-переменной берётся из текущей темы.
 */
export function resolveCssColor(css: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(css)
  if (match === null) return css
  return getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim() || '#141414'
}

/**
 * Линия варианта целиком: участки по порядку, участок, пройденный в обратную
 * сторону, разворачивается; стыковая точка добавляется один раз.
 */
export function variantGeometry(stats: VariantStats): LineString[] {
  return variantLines(stats.segments.map(s => s.segment), stats.variant.reversedSegmentIds)
}
