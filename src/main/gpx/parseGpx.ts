import type { Position } from '@shared/model'

// Разбор файлов GPX для импорта архива (ФТ-09): треки <trk> и маршруты <rte>,
// в том числе несколько сущностей в одном файле — каждая станет отдельной
// записью архива.
//
// XML разбирается лёгким сканером, а не полноценным парсером: внешних
// зависимостей у проекта нет, а структура GPX проста. Сканер намеренно
// не раскрывает DTD-сущности (защита от «billion laughs») и пропускает всё,
// что не относится к геометрии, имени и дате трека.
//
// Валидация строгая: файл с битой точкой не импортируется вовсе. Критерий
// приёмки К3 — «загружено без потери точек» — исключает частичный импорт
// с тихо отброшенными точками.

/** Сущность GPX, становящаяся при импорте отдельным архивным маршрутом. */
export interface GpxEntity {
  /** 'track' — элемент <trk>, 'route' — элемент <rte>. */
  kind: 'track' | 'route'
  /** Имя из <name>; null, если не задано (импорт подставит имя файла). */
  name: string | null
  segments: Position[][]
  year: number | null
}

export interface GpxParseResult {
  metadataYear: number | null
  entities: GpxEntity[]
  /** Путевые точки <wpt> (КП, старт/финиш) — считаются, но не импортируются. */
  waypointCount: number
}

/** Ошибка разбора GPX с сообщением для отчёта импорта. */
export class GpxParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GpxParseError'
  }
}

type TagAttrs = Record<string, string>

type Token =
  | { kind: 'open'; name: string; attrs: TagAttrs }
  | { kind: 'close'; name: string }
  | { kind: 'text'; text: string }

// Самозакрытый тег превращается в пару «открылся/закрылся», чтобы конечный
// автомат ниже не различал две формы записи.
function tokenize(xml: string): Token[] {
  const tokens: Token[] = []
  let pos = 0
  while (pos < xml.length) {
    if (xml[pos] !== '<') {
      const next = xml.indexOf('<', pos)
      const end = next === -1 ? xml.length : next
      tokens.push({ kind: 'text', text: decodeEntities(xml.slice(pos, end)) })
      pos = end
      continue
    }
    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4)
      if (end === -1) throw new GpxParseError('незакрытый комментарий XML')
      pos = end + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos + 9)
      if (end === -1) throw new GpxParseError('незакрытая секция CDATA')
      tokens.push({ kind: 'text', text: xml.slice(pos + 9, end) })
      pos = end + 3
      continue
    }
    if (xml.startsWith('</', pos)) {
      const end = xml.indexOf('>', pos + 2)
      if (end === -1) throw new GpxParseError('незакрытый тег XML')
      tokens.push({ kind: 'close', name: localName(xml.slice(pos + 2, end).trim()) })
      pos = end + 1
      continue
    }
    if (xml.startsWith('<!', pos) || xml.startsWith('<?', pos)) {
      // Объявление XML, DOCTYPE или инструкция обработки. Внутреннее подмножество
      // DTD […] пропускаем целиком: пользовательские сущности не раскрываем.
      let end = pos
      let bracketDepth = 0
      while (end < xml.length) {
        const ch = xml[end]
        if (ch === '[') bracketDepth++
        if (ch === ']' && bracketDepth > 0) bracketDepth--
        if (ch === '>' && bracketDepth === 0) break
        end++
      }
      if (end >= xml.length) throw new GpxParseError('незакрытое объявление XML')
      pos = end + 1
      continue
    }
    const end = findTagEnd(xml, pos)
    const tag = parseOpenTag(xml.slice(pos + 1, end))
    tokens.push({ kind: 'open', name: localName(tag.name), attrs: tag.attrs })
    if (tag.selfClosing) tokens.push({ kind: 'close', name: localName(tag.name) })
    pos = end + 1
  }
  return tokens
}

/** Конец открывающего тега — «>» вне кавычек значения атрибута. */
function findTagEnd(xml: string, start: number): number {
  let quote: string | null = null
  for (let i = start + 1; i < xml.length; i++) {
    const ch = xml[i]
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  throw new GpxParseError('незакрытый тег XML')
}

const TAG_NAME_RE = /^\s*([A-Za-z_][\w.:-]*)/
const ATTR_RE = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

function parseOpenTag(body: string): { name: string; attrs: TagAttrs; selfClosing: boolean } {
  let rest = body
  let selfClosing = false
  const trimmed = rest.trimEnd()
  if (trimmed.endsWith('/')) {
    selfClosing = true
    rest = trimmed.slice(0, -1)
  }
  const nameMatch = TAG_NAME_RE.exec(rest)
  if (!nameMatch) throw new GpxParseError('некорректный тег XML')
  const attrs: TagAttrs = {}
  ATTR_RE.lastIndex = 0
  for (let match = ATTR_RE.exec(rest); match !== null; match = ATTR_RE.exec(rest)) {
    attrs[match[1]] = decodeEntities(match[2] ?? match[3])
  }
  return { name: nameMatch[1], attrs, selfClosing }
}

/** Имя элемента без префикса пространства имён (trkpt из gpxx:trkpt). */
function localName(qualified: string): string {
  const colon = qualified.indexOf(':')
  return colon === -1 ? qualified : qualified.slice(colon + 1)
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g, (entity, code: string) => {
    if (code.startsWith('#')) {
      const parsed =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 0x10ffff) {
        return String.fromCodePoint(parsed)
      }
      return entity
    }
    return NAMED_ENTITIES[code] ?? entity
  })
}

function parsePoint(attrs: TagAttrs, pointNumber: number): Position {
  const lat = toFinite(attrs.lat)
  const lng = toFinite(attrs.lon)
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new GpxParseError(`некорректные координаты в точке №${pointNumber}`)
  }
  return [lng, lat]
}

function toFinite(value: string | undefined): number | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function stripBom(xml: string): string {
  return xml.startsWith('\uFEFF') ? xml.slice(1) : xml
}

/**
 * Разбирает содержимое GPX-файла. Бросает GpxParseError с сообщением для
 * отчёта импорта, если файл пуст, повреждён или не является GPX.
 */
export function parseGpx(xml: string): GpxParseResult {
  const result: GpxParseResult = { entities: [], waypointCount: 0, metadataYear: null }
  const stack: string[] = []
  let sawRoot = false
  let entity: GpxEntity | null = null
  let pointNumber = 0
  let text = ''
  for (const token of tokenize(stripBom(xml))) {
    if (token.kind === 'text') {
      if (stack.at(-1) === 'name' || stack.at(-1) === 'time') text += token.text
      else if (!stack.length && token.text.trim()) throw new GpxParseError('текст вне корневого элемента')
      continue
    }
    if (token.kind === 'open') {
      const parent = stack.at(-1)
      stack.push(token.name)
      const depth = stack.length
      if (depth === 1) {
        if (sawRoot || token.name !== 'gpx') throw new GpxParseError('ожидался один корневой элемент <gpx>')
        sawRoot = true
      } else if (depth === 2 && (token.name === 'trk' || token.name === 'rte')) {
        entity = { kind: token.name === 'trk' ? 'track' : 'route', name: null, segments: [], year: null }
        pointNumber = 0
      } else if (entity && parent === 'trk' && depth === 3 && token.name === 'trkseg') {
        entity.segments.push([])
      } else if (entity && ((parent === 'trkseg' && depth === 4 && token.name === 'trkpt') ||
                 (parent === 'rte' && depth === 3 && token.name === 'rtept'))) {
        if (!entity.segments.length) entity.segments.push([])
        entity.segments[entity.segments.length - 1].push(parsePoint(token.attrs, ++pointNumber))
      } else if (depth === 2 && token.name === 'wpt') {
        result.waypointCount++
      }
      text = ''
      continue
    }

    if (stack.pop() !== token.name) throw new GpxParseError(`неожиданный закрывающий тег </${token.name}>`)
    const parent = stack.at(-1)
    if (entity && token.name === 'name' && stack.length === 2) entity.name ??= text.trim() || null
    if (token.name === 'time') {
      const match = /^(19\d{2}|20\d{2}|2100)-\d{2}-\d{2}(?:T|$)/.exec(text.trim())
      if (match && Number.isFinite(Date.parse(text.trim()))) {
        if (entity && (parent === 'trkpt' || parent === 'rtept')) entity.year ??= Number(match[1])
        else if (parent === 'metadata' || parent === 'gpx') result.metadataYear ??= Number(match[1])
      }
    }
    if (entity && stack.length === 1 && (token.name === 'trk' || token.name === 'rte')) {
      result.entities.push(entity)
      entity = null
    }
    text = ''
  }
  if (!sawRoot || stack.length) throw new GpxParseError(sawRoot ? 'файл оборван: есть незакрытые элементы XML' : 'файл пуст или не содержит GPX')
  return result
}
