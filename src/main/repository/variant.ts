import type { Variant, VariantSegment, VariantStatus } from '@shared/model'
import { variantSteps } from '@shared/variantPath'
import { openDatabase } from '../database'

// Доступ к вариантам маршрута и их упорядоченным спискам участков.
// Схема: route 1—* variant, variant *—* segment (через variant_segment).

// --- Variant ----------------------------------------------------------------

interface VariantRow {
  id: number
  route_id: number
  name: string | null
  status: string
  created_at: string
  updated_at: string
}

function mapVariant(row: VariantRow): Variant {
  return {
    id: row.id,
    routeId: row.route_id,
    name: row.name,
    status: row.status as VariantStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface VariantInput {
  routeId: number
  name?: string | null
  status?: VariantStatus
}

export interface VariantPatch {
  name?: string | null
  status?: VariantStatus
}

export function listVariantsByRoute(routeId: number): Variant[] {
  const rows = openDatabase()
    .prepare('SELECT * FROM variant WHERE route_id = ? ORDER BY id')
    .all(routeId) as VariantRow[]
  return rows.map(mapVariant)
}

export function getVariant(id: number): Variant | undefined {
  const row = openDatabase().prepare('SELECT * FROM variant WHERE id = ?').get(id) as VariantRow | undefined
  return row ? mapVariant(row) : undefined
}

export function createVariant(input: VariantInput): Variant {
  const result = openDatabase()
    .prepare('INSERT INTO variant (route_id, name, status) VALUES (?, ?, ?)')
    .run(input.routeId, input.name ?? null, input.status ?? 'draft')
  return getVariant(Number(result.lastInsertRowid))!
}

export function updateVariant(id: number, patch: VariantPatch): Variant | undefined {
  const fields: string[] = []
  const values: (string | null)[] = []
  if (patch.name !== undefined) {
    fields.push('name = ?')
    values.push(patch.name)
  }
  if (patch.status !== undefined) {
    fields.push('status = ?')
    values.push(patch.status)
  }
  if (fields.length === 0) return getVariant(id)
  fields.push("updated_at = datetime('now')")
  openDatabase().prepare(`UPDATE variant SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
  return getVariant(id)
}

export function deleteVariant(id: number): void {
  openDatabase().prepare('DELETE FROM variant WHERE id = ?').run(id)
}

/**
 * Утверждает вариант (ФТ-05). Предыдущий утверждённый вариант маршрута переводится
 * в черновик, чтобы не нарушить уникальный индекс «один утверждённый на маршрут».
 */
export function approveVariant(routeId: number, variantId: number): Variant | undefined {
  const db = openDatabase()
  db.transaction(() => {
    db.prepare(
      `UPDATE variant SET status = 'draft', updated_at = datetime('now') WHERE route_id = ? AND status = 'approved'`
    ).run(routeId)
    db.prepare(
      `UPDATE variant SET status = 'approved', updated_at = datetime('now') WHERE id = ? AND route_id = ?`
    ).run(variantId, routeId)
  })()
  return getVariant(variantId)
}

// --- VariantSegment ---------------------------------------------------------

/** У прежних записей направление восстанавливается по соседям. Для одиночного
 * участка и кольца сохраняем направление обхода отдельно для каждого варианта. */
export function listVariantSegments(variantId: number): VariantSegment[] {
  const rows = openDatabase().prepare(`
    SELECT s.id, s.start_node_id AS startNodeId, s.end_node_id AS endNodeId, vs.position, vs.reversed
    FROM variant_segment vs JOIN segment s ON s.id = vs.segment_id
    WHERE vs.variant_id = ? ORDER BY vs.position
  `).all(variantId) as { id: number; startNodeId: number; endNodeId: number; position: number; reversed: number }[]
  const steps = variantSteps(rows, rows.filter(row => row.reversed).map(row => row.id))
  return rows.map((row, i) => ({ variantId, segmentId: row.id, position: row.position, reversed: steps[i].reverse }))
}

export function reversedSegmentIds(links: readonly VariantSegment[]): number[] {
  return links.filter(link => link.reversed).map(link => link.segmentId)
}

/** Заменяет упорядоченный список участков варианта (ФТ-04). Позиции — от 0. */
export function setVariantSegments(variantId: number, segmentIds: number[], reversedIds: readonly number[] = []): void {
  const db = openDatabase()
  const reversed = new Set(reversedIds)
  db.transaction(() => {
    db.prepare('DELETE FROM variant_segment WHERE variant_id = ?').run(variantId)
    const insert = db.prepare('INSERT INTO variant_segment (variant_id, segment_id, position, reversed) VALUES (?, ?, ?, ?)')
    segmentIds.forEach((id, position) => insert.run(variantId, id, position, Number(reversed.has(id))))
  })()
}
