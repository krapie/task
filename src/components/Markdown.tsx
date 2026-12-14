// Minimal Markdown for agent answers: paragraphs, headings, nested lists, GFM
// tables, fenced code, inline code/bold/italic and http(s) links. Output is
// React elements only (no innerHTML), because answers can quote untrusted
// data such as log lines or stored URLs.
import { Fragment, type ReactNode } from 'react'

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const [tok] = m
    const key = m.index
    if (m[1]) out.push(<code key={key}>{tok.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={key}>{inline(tok.slice(2, -2))}</strong>)
    else if (m[3]) out.push(<em key={key}>{inline(tok.slice(1, -1))}</em>)
    else if (m[4]) {
      const label = tok.slice(1, tok.indexOf(']('))
      out.push(
        <a key={key} className="kp-link" href={m[5]} target="_blank" rel="noreferrer noopener">
          {label}
        </a>,
      )
    }
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())

const LIST_ITEM = /^(\s*)([-*]|\d+\.)\s+/
const indentOf = (space: string) => space.replace(/\t/g, '    ').length

interface ListItem { text: string; lists: List[] }
interface List { indent: number; ordered: boolean; start: number; items: ListItem[] }

// Reads the list that starts at lines[from]. An item indented two or more past its list opens a sub-list under the item
// above. A blank line ends the list unless an indented item follows; a numbered list keeps its own numbers either way.
function readList(lines: string[], from: number): { lists: List[]; next: number } {
  const lists: List[] = []
  const stack: List[] = [] // the open levels, outermost first
  let i = from
  while (i < lines.length) {
    const line = lines[i]
    const m = LIST_ITEM.exec(line)
    if (m) {
      const indent = indentOf(m[1])
      const ordered = /\d/.test(m[2])
      while (stack.length > 1 && indent < stack[stack.length - 2].indent + 2) stack.pop()
      let list = stack[stack.length - 1]
      const deeper = !!list && indent >= list.indent + 2
      // A new level, or the other kind of marker at the same one, is a list of its own.
      if (!list || deeper || list.ordered !== ordered) {
        if (list && !deeper) stack.pop()
        const parent = stack[stack.length - 1]
        list = { indent, ordered, start: ordered ? parseInt(m[2], 10) : 1, items: [] }
        ;(parent ? parent.items[parent.items.length - 1].lists : lists).push(list)
        stack.push(list)
      }
      list.items.push({ text: line.slice(m[0].length), lists: [] })
      i++
    } else if (stack.length && /^\s{2,}\S/.test(line)) {
      // An indented line continues the item right above it (wrapped text), so the text keeps its order.
      const { items } = stack[stack.length - 1]
      items[items.length - 1].text += ' ' + line.trim()
      i++
    } else if (!line.trim()) {
      let j = i
      while (j < lines.length && !lines[j].trim()) j++
      const after = LIST_ITEM.exec(lines[j] ?? '')
      if (!after || indentOf(after[1]) < stack[0].indent + 2) break
      i = j
    } else break
  }
  return { lists, next: i }
}

const TASK = /^\[( |x|X)\]\s+/

function renderList(list: List, key: number): ReactNode {
  const Tag = list.ordered ? 'ol' : 'ul'
  return (
    <Tag key={key} className={list.items.some((it) => TASK.test(it.text)) ? 'md-list md-tasks' : 'md-list'} start={list.ordered ? list.start : undefined}>
      {list.items.map((it, j) => {
        const t = TASK.exec(it.text)
        const sub = it.lists.map(renderList)
        if (!t) {
          return (
            <li key={j}>
              {inline(it.text)}
              {sub}
            </li>
          )
        }
        const done = t[1] !== ' '
        return (
          <li key={j} className={done ? 'md-task md-task-done' : 'md-task'}>
            <input type="checkbox" checked={done} disabled aria-label={done ? 'done' : 'to do'} />
            <span>{inline(it.text.slice(t[0].length))}</span>
            {sub}
          </li>
        )
      })}
    </Tag>
  )
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const key = blocks.length

    if (!line.trim()) {
      i++
      continue
    }

    const fence = /^```(\w*)/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++])
      i++
      blocks.push(
        <pre key={key} className="md-code">
          <code>{body.join('\n')}</code>
        </pre>,
      )
      continue
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      blocks.push(
        <p key={key} className="md-heading">
          {inline(heading[2])}
        </p>,
      )
      i++
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      blocks.push(
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j}>{inline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, j) => (
                    <td key={j}>{inline(r[j] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    if (LIST_ITEM.test(line)) {
      const { lists, next } = readList(lines, i)
      i = next
      for (const l of lists) blocks.push(renderList(l, blocks.length))
      continue
    }

    const para: string[] = [lines[i++]] // always consume one line, whatever it looks like
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```|^#{1,4}\s/.test(lines[i]) &&
      !LIST_ITEM.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      para.push(lines[i++])
    }
    blocks.push(
      <p key={key}>
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    )
  }
  return <div className="md">{blocks}</div>
}
