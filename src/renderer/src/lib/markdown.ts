// Разбор небольшого подмножества Markdown для встроенного руководства пользователя
// (docs/USER_GUIDE.md): заголовки, абзацы, нумерованные и маркированные списки,
// цитаты-примечания, таблицы, блоки кода; в строке — **жирный**, `код` и ссылки https://.
// Сторонняя библиотека не нужна: текст свой и формат фиксирован.

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string; id: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; header: string[]; rows: string[][] }

export type MarkdownInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: MarkdownInline[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; text: string }

const HEADING = /^(#{1,6})\s+(.*)$/
const FENCE = /^```/
const ORDERED = /^(\d+)\.\s+(.*)$/
const BULLET = /^[-*]\s+(.*)$/
const QUOTE = /^>\s?(.*)$/
const TABLE = /^\|/
const TABLE_DIVIDER = /^\|?\s*:?-{3,}/

function startsBlock(line: string): boolean {
  return HEADING.test(line) || FENCE.test(line) || ORDERED.test(line) || BULLET.test(line) || QUOTE.test(line) || TABLE.test(line)
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.split(/\r?\n/)
  const blocks: MarkdownBlock[] = []
  let headings = 0
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      i++
      continue
    }
    if (FENCE.test(line)) {
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++])
      i++
      blocks.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim(), id: `md-${++headings}` })
      i++
      continue
    }
    if (TABLE.test(line)) {
      const rows: string[][] = []
      while (i < lines.length && TABLE.test(lines[i])) {
        if (!TABLE_DIVIDER.test(lines[i])) rows.push(tableCells(lines[i]))
        i++
      }
      blocks.push({ kind: 'table', header: rows[0] ?? [], rows: rows.slice(1) })
      continue
    }
    if (QUOTE.test(line)) {
      const parts: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) parts.push(QUOTE.exec(lines[i++])![1])
      blocks.push({ kind: 'quote', text: parts.join(' ').trim() })
      continue
    }
    const ordered = ORDERED.exec(line)
    if (ordered !== null || BULLET.test(line)) {
      const pattern = ordered !== null ? ORDERED : BULLET
      const items: string[] = []
      while (i < lines.length && pattern.test(lines[i])) {
        const match = pattern.exec(lines[i])!
        items.push(match[match.length - 1])
        i++
        // Строки продолжения пункта — с отступом.
        while (i < lines.length && /^\s+\S/.test(lines[i])) items[items.length - 1] += ` ${lines[i++].trim()}`
      }
      blocks.push({ kind: 'list', ordered: ordered !== null, start: ordered !== null ? Number(ordered[1]) : 1, items })
      continue
    }
    const parts: string[] = []
    while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines[i])) parts.push(lines[i++].trim())
    blocks.push({ kind: 'paragraph', text: parts.join(' ') })
  }
  return blocks
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(https:\/\/[^\s<>«»]+)/g

export function parseInline(text: string): MarkdownInline[] {
  const result: MarkdownInline[] = []
  let last = 0
  function pushText(value: string): void {
    if (value === '') return
    const previous = result[result.length - 1]
    if (previous?.kind === 'text') previous.text += value
    else result.push({ kind: 'text', text: value })
  }
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0
    pushText(text.slice(last, index))
    last = index + match[0].length
    if (match[1] !== undefined) {
      result.push({ kind: 'code', text: match[1] })
    } else if (match[2] !== undefined) {
      result.push({ kind: 'strong', children: parseInline(match[2]) })
    } else {
      // Знаки препинания в конце адреса относятся к предложению.
      const href = match[3].replace(/[.,;:!?)]+$/, '')
      result.push({ kind: 'link', href, text: href })
      pushText(match[3].slice(href.length))
    }
  }
  pushText(text.slice(last))
  return result
}
