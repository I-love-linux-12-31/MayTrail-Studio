// История одного открытого редактора. В памяти остаются только изменившиеся строки.
// Порядок таблиц учитывает внешние ключи при восстановлении участков и вариантов.
import { createHash } from 'node:crypto'
import type { EditorDetails } from '@shared/ipc'
import { openDatabase } from './database'
import { bboxOf, getRoute, listVariantsByRoute, listVariantSegments, reversedSegmentIds, parseLineString } from './repository'
import { saveVariantParts, partsAfterDeletion } from './routeTopology'
import { getRouteDetails } from './routeOverview'

const tables = {
  node: 'route_id = ?',
  variant: 'route_id = ?',
  segment: 'route_id = ?',
  segment_surface: 'segment_id IN (SELECT id FROM segment WHERE route_id = ?)',
  variant_segment: 'variant_id IN (SELECT id FROM variant WHERE route_id = ?)'
}
type Table = keyof typeof tables
type Row = Record<string, string | number | null>
type Snapshot = Map<Table, Map<string, Row>>
interface Change { table: Table; before?: Row; after?: Row }
interface Step { id: number; changes: Change[]; before: string; after: string }

const limit = 20
let route: number | null = null
let serial = 0
let undo: Step[] = []
let redo: Step[] = []

function capture(routeId: number) {
  const snapshot: Snapshot = new Map()
  const hash = createHash('sha256')
  for (const table of Object.keys(tables) as Table[]) {
    const keys = table === 'variant_segment' ? 'variant_id, segment_id' : 'id'
    const rows = openDatabase().prepare(`SELECT * FROM ${table} WHERE ${tables[table]} ORDER BY ${keys}`).all(routeId) as Row[]
    hash.update(JSON.stringify(rows))
    snapshot.set(table, new Map(rows.map(row => [
      table === 'variant_segment' ? `${row.variant_id}/${row.segment_id}` : String(row.id), row
    ])))
  }
  return { snapshot, hash: hash.digest('hex') }
}

function differences(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = []
  for (const [table, old] of before) {
    const next = after.get(table)!
    for (const key of new Set([...old.keys(), ...next.keys()])) {
      const a = old.get(key)
      const b = next.get(key)
      if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ table, before: a, after: b })
    }
  }
  return changes
}

function editorDetails(routeId: number): EditorDetails {
  return { ...getRouteDetails(routeId), history: { undo: undo.at(-1)?.id ?? null, redo: redo.at(-1)?.id ?? null } }
}

export function openRouteEditor(routeId: number): EditorDetails {
  undo = []
  redo = []
  route = routeId
  if (!getRoute(routeId)?.isArchive) {
    const repairs = listVariantsByRoute(routeId).filter(v => v.status === 'draft').map(variant => {
      const links = listVariantSegments(variant.id)
      const parts = partsAfterDeletion(links)
      return { variant, parts, reversedIds: reversedSegmentIds(links), changed: parts.length > 1 || parts[0]?.[0] !== links[0]?.segmentId }
    }).filter(item => item.changed)
    if (repairs.length) return recordRouteEdit(routeId, () => {
      for (const { variant, parts, reversedIds } of repairs) saveVariantParts(variant, parts, reversedIds)
    })
  }
  return editorDetails(routeId)
}

/** Забывает историю открытого редактора: после восстановления копии её шаги ссылаются на чужие строки. */
export function resetRouteHistory(): void {
  route = null
  undo = []
  redo = []
}

function requireEditor(routeId: number): void {
  if (routeId !== route) throw new Error('Откройте маршрут заново')
}

export function recordRouteEdit(routeId: number, write: () => void): EditorDetails {
  requireEditor(routeId)
  const db = openDatabase()
  const step = db.transaction(() => {
    const before = capture(routeId)
    write()
    const after = capture(routeId)
    if (before.hash === after.hash) return null
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return { id: ++serial, before: before.hash, after: after.hash, changes: differences(before.snapshot, after.snapshot) }
  })()
  if (step) {
    if (undo.length && undo[undo.length - 1].after !== step.before) undo = []
    undo.push(step)
    if (undo.length > limit) undo.shift()
    redo = []
  }
  return editorDetails(routeId)
}

// Удаляем зависимые строки первыми, а восстанавливаем их после родителей.
// Изменение существующей строки не должно вызвать ON DELETE CASCADE.
function apply(changes: Change[], reverse: boolean): void {
  const db = openDatabase()
  const edits = changes.map(({ table, before, after }) => ({
    table, old: reverse ? after : before, next: reverse ? before : after
  }))
  for (const { table, old } of edits) {
    if (!old) continue
    // Освобождаем уникальное место утверждённого варианта до восстановления любого другого.
    if (table === 'variant' && old.status === 'approved') {
      db.prepare("UPDATE variant SET status = 'draft' WHERE id = ?").run(old.id)
    }
    if (table === 'segment') db.prepare('DELETE FROM segment_rtree WHERE id = ?').run(old.id)
    if (table === 'variant_segment') {
      db.prepare('DELETE FROM variant_segment WHERE variant_id = ? AND segment_id = ?').run(old.variant_id, old.segment_id)
    }
  }
  for (const { table, old, next } of edits) {
    if (!next) continue
    const columns = Object.keys(next)
    if (old && table !== 'variant_segment') {
      const fields = columns.filter(key => key !== 'id').map(key => `${key} = @${key}`)
      db.prepare(`UPDATE ${table} SET ${fields.join(', ')} WHERE id = @id`).run(next)
    } else {
      db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(key => '@' + key).join(', ')})`).run(next)
    }
    if (table === 'segment') {
      const box = bboxOf(parseLineString(String(next.geometry)))
      db.prepare('INSERT INTO segment_rtree VALUES (?, ?, ?, ?, ?)').run(next.id, box.minLng, box.maxLng, box.minLat, box.maxLat)
    }
  }
  // Сначала перенаправляем ссылки живых участков, затем удаляем лишние узлы.
  for (const { table, old, next } of [...edits].reverse()) {
    if (old && !next && table !== 'variant_segment') {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(old.id)
    }
  }
}

export function replayRouteEdit(routeId: number, direction: unknown, id: unknown): EditorDetails {
  requireEditor(routeId)
  if (direction !== 'undo' && direction !== 'redo') throw new Error('Неизвестное действие истории')
  const reverse = direction === 'undo'
  const source = reverse ? undo : redo
  const step = source.at(-1)
  if (!step || step.id !== id) throw new Error('Действие уже недоступно')
  const db = openDatabase()
  db.transaction(() => {
    if (capture(routeId).hash !== (reverse ? step.after : step.before)) throw new Error('Маршрут изменился. Откройте его заново')
    apply(step.changes, reverse)
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
  })()
  source.pop()
  const destination = reverse ? redo : undo
  destination.push(step)
  return editorDetails(routeId)
}
