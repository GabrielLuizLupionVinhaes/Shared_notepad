// Conteúdo de notas no formato que o editor (TipTap + Yjs) usa:
// um XmlFragment "default" com os nós do ProseMirror.

import * as Y from 'yjs'

export type Inline =
  | string
  | { text: string; bold?: boolean; italic?: boolean; strike?: boolean; highlight?: boolean }

export type Block =
  | { type: 'p'; content?: Inline[] | string }
  | { type: 'h'; level: 1 | 2 | 3; text: string }
  | { type: 'tasks'; items: Array<[string, boolean]> }
  | { type: 'bullets'; items: string[] }
  | { type: 'numbers'; items: string[] }
  | { type: 'quote'; text: string }

export const NOTE_FIELD = 'default'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyAttrs = { [key: string]: any }

function el(name: string, attrs: AnyAttrs = {}, children: Array<Y.XmlElement | Y.XmlText> = []) {
  const e = new Y.XmlElement<AnyAttrs>(name)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (children.length) e.insert(0, children)
  return e
}

function text(content: Inline[] | string | undefined): Y.XmlText[] {
  const parts = typeof content === 'string' ? [content] : (content ?? [])
  if (parts.length === 0 || parts.every((p) => (typeof p === 'string' ? p : p.text) === '')) return []
  const t = new Y.XmlText()
  // Inserido de trás para frente, sempre no início: assim um trecho sem
  // formatação não herda o negrito do trecho anterior.
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (typeof part === 'string') {
      if (part) t.insert(0, part, {})
      continue
    }
    const attrs: AnyAttrs = {}
    if (part.bold) attrs.bold = {}
    if (part.italic) attrs.italic = {}
    if (part.strike) attrs.strike = {}
    if (part.highlight) attrs.highlight = {}
    if (part.text) t.insert(0, part.text, attrs)
  }
  return [t]
}

const para = (content?: Inline[] | string) => el('paragraph', {}, text(content))

function blockToXml(b: Block): Y.XmlElement {
  switch (b.type) {
    case 'p':
      return para(b.content)
    case 'h':
      return el('heading', { level: b.level }, text(b.text))
    case 'tasks':
      return el(
        'taskList',
        {},
        b.items.map(([t, checked]) => el('taskItem', { checked }, [para(t)])),
      )
    case 'bullets':
      return el('bulletList', {}, b.items.map((t) => el('listItem', {}, [para(t)])))
    case 'numbers':
      return el('orderedList', { start: 1 }, b.items.map((t) => el('listItem', {}, [para(t)])))
    case 'quote':
      return el('blockquote', {}, [para(b.text)])
  }
}

/** Escreve os blocos no fim do fragmento da nota. */
export function writeBlocks(doc: Y.Doc, blocks: Block[], origin?: unknown) {
  const frag = doc.getXmlFragment(NOTE_FIELD)
  doc.transact(() => {
    frag.insert(frag.length, blocks.map(blockToXml))
  }, origin)
}

const BLOCK_NODES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'blockquote',
  'codeBlock',
  'horizontalRule',
])

/** Texto puro da nota (uma linha por bloco). */
export function noteText(doc: Y.Doc): string {
  const out: string[] = []
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText) => {
    if (node instanceof Y.XmlText) {
      out.push(node.toDelta().map((d: { insert?: unknown }) => (typeof d.insert === 'string' ? d.insert : '')).join(''))
      return
    }
    node.toArray().forEach((child) => {
      if (child instanceof Y.XmlElement || child instanceof Y.XmlText) walk(child)
    })
    if (node instanceof Y.XmlElement && BLOCK_NODES.has(node.nodeName)) out.push('\n')
  }
  walk(doc.getXmlFragment(NOTE_FIELD))
  return out
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

/** Tarefas da nota: [feitas, total]. */
export function countTasks(doc: Y.Doc): [number, number] {
  let done = 0
  let total = 0
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    node.toArray().forEach((child) => {
      if (!(child instanceof Y.XmlElement)) return
      if (child.nodeName === 'taskItem') {
        total++
        const c = child.getAttribute('checked') as unknown
        if (c === true || c === 'true') done++
      }
      walk(child)
    })
  }
  walk(doc.getXmlFragment(NOTE_FIELD))
  return [done, total]
}
