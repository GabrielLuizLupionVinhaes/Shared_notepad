import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Highlight from '@tiptap/extension-highlight'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { NOTE_FIELD, countTasks, noteText, writeBlocks } from './content'
import { readStrokes, strokesOf } from './drawing'
import { sampleDocs } from './mock-data'

// O mesmo conjunto de nós do editor (sem as extensões de colaboração).
const schema = getSchema([StarterKit.configure({ undoRedo: false, link: false, trailingNode: false }), TaskList, TaskItem.configure({ nested: true }), Highlight])

function toProseMirror(doc: Y.Doc) {
  const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(NOTE_FIELD), schema)
  node.check() // lança erro se não respeitar o esquema do editor
  return node.toJSON()
}

describe('conteúdo das notas', () => {
  it('vira um documento válido para o editor', () => {
    const doc = new Y.Doc()
    writeBlocks(doc, [
      { type: 'h', level: 2, text: 'Mercado' },
      { type: 'tasks', items: [['Arroz', true], ['Feijão', false]] },
      { type: 'p', content: ['Pegar ', { text: 'azeite', bold: true }, ' e ', { text: 'café', highlight: true }] },
      { type: 'bullets', items: ['um', 'dois'] },
      { type: 'numbers', items: ['primeiro'] },
      { type: 'quote', text: 'citação' },
      { type: 'p' },
    ])
    const json = toProseMirror(doc)
    const types = json.content.map((n: { type: string }) => n.type)
    expect(types).toEqual(['heading', 'taskList', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'paragraph'])
    expect(json.content[0].attrs.level).toBe(2)
    const items = json.content[1].content
    expect(items[0].attrs.checked).toBe(true)
    expect(items[1].attrs.checked).toBe(false)
    const marks = json.content[2].content.map((t: { marks?: Array<{ type: string }> }) => t.marks?.map((m) => m.type) ?? [])
    expect(marks).toEqual([[], ['bold'], [], ['highlight']])
  })

  it('extrai texto e conta tarefas', () => {
    const doc = new Y.Doc()
    writeBlocks(doc, [
      { type: 'p', content: 'Olá' },
      { type: 'tasks', items: [['a', true], ['b', false], ['c', true]] },
    ])
    expect(noteText(doc)).toBe('Olá\na\nb\nc')
    expect(countTasks(doc)).toEqual([2, 3])
  })

  it('todo o conteúdo de exemplo é válido', () => {
    const docs = sampleDocs(Date.now(), { includeLocal: true })
    let notes = 0
    let drawings = 0
    for (const [id, doc] of docs) {
      if (!id.includes('note:')) continue
      notes++
      const strokes = strokesOf(doc)
      if (strokes.length > 0) {
        // Nota de desenho: não tem texto; cada traço tem que ser legível.
        drawings++
        expect(readStrokes(doc).length, id).toBe(strokes.length)
        continue
      }
      expect(() => toProseMirror(doc), id).not.toThrow()
    }
    expect(notes).toBeGreaterThan(5)
    expect(drawings).toBeGreaterThan(0)
  })
})
