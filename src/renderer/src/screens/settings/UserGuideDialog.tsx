import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Callout, ExternalLink, Modal } from '../../components/ui'
import { parseInline, parseMarkdown, type MarkdownBlock, type MarkdownInline } from '../../lib/markdown'
// Руководство пользователя хранится в docs/USER_GUIDE.md и встраивается в сборку:
// оно открывается без интернета и всегда соответствует версии программы.
import USER_GUIDE from '../../../../../docs/USER_GUIDE.md?raw'

interface UserGuide {
  edition: string
  blocks: MarkdownBlock[]
}

/** Заголовок первого уровня заменяет заголовок окна, первый абзац после него — строка редакции. */
function splitGuide(source: string): UserGuide {
  const blocks = parseMarkdown(source)
  let edition = ''
  const heading = blocks[0]
  if (heading?.kind === 'heading' && heading.level === 1) {
    blocks.shift()
    const first = blocks[0]
    if (first?.kind === 'paragraph') {
      edition = first.text
      blocks.shift()
    }
  }
  return { edition, blocks }
}

function Inline({ nodes }: { nodes: MarkdownInline[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.kind) {
          case 'text':
            return node.text
          case 'strong':
            return <strong key={index}><Inline nodes={node.children} /></strong>
          case 'code':
            return <code key={index} className="user-guide__inline-code">{node.text}</code>
          case 'link':
            return <ExternalLink key={index} href={node.href}>{node.text}</ExternalLink>
        }
      })}
    </>
  )
}

function text(value: string): ReactNode {
  return <Inline nodes={parseInline(value)} />
}

function Block({ block }: { block: MarkdownBlock }) {
  switch (block.kind) {
    case 'heading': {
      const Tag = block.level <= 2 ? 'h3' : 'h4'
      return <Tag id={block.id} className={`user-guide__h${Math.min(block.level, 3)}`}>{text(block.text)}</Tag>
    }
    case 'paragraph':
      return <p className="user-guide__p">{text(block.text)}</p>
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{text(item)}</li>)
      return block.ordered
        ? <ol className="user-guide__list" start={block.start}>{items}</ol>
        : <ul className="user-guide__list">{items}</ul>
    }
    case 'quote':
      return (
        <div className="user-guide__callout">
          <Callout kind={block.text.startsWith('**Осторожно') ? 'warning' : 'info'}>{text(block.text)}</Callout>
        </div>
      )
    case 'code':
      return <pre className="user-guide__code">{block.text}</pre>
    case 'table':
      return (
        <table className="user-guide__table">
          <thead>
            <tr>{block.header.map((cell, index) => <th key={index}>{text(cell)}</th>)}</tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, index) => <td key={index}>{text(cell)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )
  }
}

/** Встроенное руководство пользователя: оглавление по разделам слева, текст справа. */
export function UserGuideDialog({ onClose }: { onClose: () => void }) {
  const guide = useMemo(() => splitGuide(USER_GUIDE), [])
  const sections = useMemo(
    () => guide.blocks.filter(
      (block): block is Extract<MarkdownBlock, { kind: 'heading' }> => block.kind === 'heading' && block.level === 2
    ),
    [guide]
  )
  const contentRef = useRef<HTMLElement>(null)
  const [current, setCurrent] = useState<string | null>(sections[0]?.id ?? null)

  // Оглавление отмечает раздел, заголовок которого последним прошёл верх окна.
  useEffect(() => {
    const content = contentRef.current
    const scroller = content?.closest<HTMLElement>('.modal__body')
    if (!content || !scroller) return
    function onScroll(): void {
      const top = scroller!.getBoundingClientRect().top + 24
      let visible = sections[0]?.id ?? null
      for (const section of sections) {
        const element = content!.querySelector<HTMLElement>(`#${section.id}`)
        if (element !== null && element.getBoundingClientRect().top <= top) visible = section.id
      }
      setCurrent(visible)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [sections])

  function goTo(id: string): void {
    contentRef.current?.querySelector<HTMLElement>(`#${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  return (
    <Modal
      title="Руководство пользователя"
      description={guide.edition || undefined}
      width={960}
      onClose={onClose}
      footer={
        <Button variant="primary" data-initial-focus onClick={onClose}>
          Закрыть
        </Button>
      }
    >
      <div className="user-guide">
        <nav className="user-guide__toc" aria-label="Разделы руководства">
          {sections.map(section => (
            <button
              key={section.id}
              type="button"
              className={`user-guide__toc-item${current === section.id ? ' user-guide__toc-item--active' : ''}`}
              onClick={() => goTo(section.id)}
            >
              {section.text}
            </button>
          ))}
        </nav>
        <article ref={contentRef} className="user-guide__content">
          {guide.blocks.map((block, index) => <Block key={index} block={block} />)}
        </article>
      </div>
    </Modal>
  )
}
