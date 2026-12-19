import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  canSee,
  copyNoteEntry,
  createNote,
  fold,
  initNotebook,
  isSharedNotebook,
  makePreview,
  noteDocId,
  notebookDocId,
  parseNoteDocId,
  parseNotebookDocId,
  readNotebookMeta,
  readNotes,
  removeNoteEntry,
  setNoteFields,
  sortNotes,
  touchNote,
  updateNotebook,
} from './model'

const lucas = { id: 'p-lucas', name: 'Lucas' }
const ana = { id: 'p-ana', name: 'Ana' }

function notebook(sharedWith: 'all' | string[] | null = 'all') {
  const doc = new Y.Doc()
  initNotebook(doc, { name: '  Casa ', color: 'green', sharedWith, by: lucas })
  return doc
}

describe('ids', () => {
  it('monta e lê ids de blocos e notas', () => {
    expect(notebookDocId('a1', false)).toBe('nb:a1')
    expect(notebookDocId('a1', true)).toBe('lnb:a1')
    expect(noteDocId('a1', 'n2', false)).toBe('note:a1:n2')
    expect(noteDocId('a1', 'n2', true)).toBe('lnote:a1:n2')
    expect(parseNotebookDocId('lnb:a1')).toEqual({ id: 'a1', local: true })
    expect(parseNoteDocId('note:a1:n2')).toEqual({ notebookId: 'a1', noteId: 'n2', local: false })
    expect(parseNotebookDocId('note:a1:n2')).toBeNull()
    expect(parseNoteDocId('nb:a1')).toBeNull()
    expect(parseNotebookDocId('nb:com espaço')).toBeNull()
  })
})

describe('blocos', () => {
  it('lê o que foi gravado', () => {
    const doc = notebook()
    const meta = readNotebookMeta('nb:x', doc)
    expect(meta).toMatchObject({ id: 'x', local: false, name: 'Casa', color: 'green', sharedWith: 'all', createdBy: 'p-lucas' })
  })

  it('bloco ainda não sincronizado não aparece', () => {
    expect(readNotebookMeta('nb:x', new Y.Doc())).toBeNull()
  })

  it('bloco particular não tem compartilhamento', () => {
    const doc = notebook(null)
    expect(readNotebookMeta('lnb:x', doc)?.sharedWith).toBeNull()
  })

  it('muda nome, cor e compartilhamento', () => {
    const doc = notebook()
    updateNotebook(doc, { name: 'Lar', color: 'blue', sharedWith: ['p-ana'] })
    expect(readNotebookMeta('nb:x', doc)).toMatchObject({ name: 'Lar', color: 'blue', sharedWith: ['p-ana'] })
  })

  it('quem vê o bloco', () => {
    const only = readNotebookMeta('nb:x', notebook([]))!
    expect(canSee(only, 'p-lucas')).toBe(true)
    expect(canSee(only, 'p-ana')).toBe(false)
    const some = readNotebookMeta('nb:x', notebook(['p-ana']))!
    expect(canSee(some, 'p-ana')).toBe(true)
    const all = readNotebookMeta('nb:x', notebook('all'))!
    expect(canSee(all, 'p-qualquer')).toBe(true)
  })
})

describe('notas', () => {
  it('cria, edita e ordena (fixadas primeiro)', async () => {
    const doc = notebook()
    const meta = readNotebookMeta('nb:x', doc)!
    const a = createNote(doc, lucas, { title: 'Primeira' })
    await new Promise((r) => setTimeout(r, 2))
    const b = createNote(doc, ana, { title: 'Segunda' })
    await new Promise((r) => setTimeout(r, 2))
    const c = createNote(doc, lucas, { title: 'Terceira' })
    setNoteFields(doc, a, { pinned: true })
    const sorted = sortNotes(readNotes(meta, doc)).map((n) => n.id)
    expect(sorted).toEqual([a, c, b])

    touchNote(doc, b, ana, { preview: 'oi', tasksDone: 1, tasksTotal: 3 })
    const nb = readNotes(meta, doc).find((n) => n.id === b)!
    expect(nb).toMatchObject({ preview: 'oi', tasksDone: 1, tasksTotal: 3, updatedBy: 'Ana', updatedById: 'p-ana' })
    expect(nb.docId).toBe(`note:x:${b}`)
  })

  it('lixeira e restauração', () => {
    const doc = notebook()
    const meta = readNotebookMeta('nb:x', doc)!
    const id = createNote(doc, lucas)
    setNoteFields(doc, id, { trashedAt: 123 })
    expect(readNotes(meta, doc)[0].trashedAt).toBe(123)
    setNoteFields(doc, id, { trashedAt: null })
    expect(readNotes(meta, doc)[0].trashedAt).toBeNull()
    removeNoteEntry(doc, id)
    expect(readNotes(meta, doc)).toHaveLength(0)
  })

  it('edições simultâneas em notas diferentes convergem', () => {
    const a = notebook()
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    createNote(a, lucas, { title: 'Do Lucas' })
    createNote(b, ana, { title: 'Da Ana' })
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const meta = readNotebookMeta('nb:x', a)!
    const titles = (d: Y.Doc) => readNotes(meta, d).map((n) => n.title).sort()
    expect(titles(a)).toEqual(['Da Ana', 'Do Lucas'])
    expect(titles(b)).toEqual(titles(a))
  })

  it('copia a entrada para outro bloco', () => {
    const from = notebook()
    const to = notebook()
    const id = createNote(from, lucas, { title: 'Mover' })
    setNoteFields(from, id, { color: 'pink', pinned: true })
    copyNoteEntry(from, id, to, 'novo')
    const meta = readNotebookMeta('nb:y', to)!
    expect(readNotes(meta, to).find((n) => n.id === 'novo')).toMatchObject({ title: 'Mover', color: 'pink', pinned: true })
  })

  it('resumo e busca sem acento', () => {
    expect(makePreview('  linha 1\n\nlinha   2 ')).toBe('linha 1 · linha 2')
    expect(makePreview('a'.repeat(300)).length).toBe(160)
    expect(fold('Feijão CARIOCA')).toBe('feijao carioca')
  })
})

describe('compartilhada ou pessoal', () => {
  it('bloco compartilhado ou pessoal', () => {
    const nb = (o: { local?: boolean; sharedWith: 'all' | string[] | null; createdBy?: string }) => ({
      local: o.local ?? false,
      sharedWith: o.sharedWith,
      createdBy: o.createdBy ?? 'eu',
    })
    expect(isSharedNotebook(nb({ sharedWith: 'all' }))).toBe(true)
    expect(isSharedNotebook(nb({ sharedWith: ['ana'] }))).toBe(true)
    expect(isSharedNotebook(nb({ sharedWith: ['eu'], createdBy: 'ana' }))).toBe(true)
    expect(isSharedNotebook(nb({ sharedWith: [] }))).toBe(false)
    expect(isSharedNotebook(nb({ sharedWith: ['eu'] }))).toBe(false)
    expect(isSharedNotebook(nb({ sharedWith: null, local: true }))).toBe(false)
    expect(isSharedNotebook(nb({ sharedWith: 'all', local: true }))).toBe(false)
  })
})

describe('nota de desenho', () => {
  it('nota de desenho guarda o tipo e a miniatura', () => {
    const doc = notebook()
    const meta = readNotebookMeta('nb:x', doc)!
    const drawing = createNote(doc, lucas, { kind: 'drawing' })
    const text = createNote(doc, lucas)
    const find = (id: string) => readNotes(meta, doc).find((n) => n.id === id)!
    expect(find(drawing).kind).toBe('drawing')
    expect(find(drawing).thumb).toBeNull()
    expect(find(text).kind).toBe('text')
    const thumb = { w: 160, h: 100, s: [{ c: 'red' as const, w: 2, d: 'M1 2L3 4' }] }
    touchNote(doc, drawing, ana, { thumb })
    expect(find(drawing).thumb).toEqual(thumb)
    expect(find(drawing).updatedBy).toBe('Ana')
    // Miniatura estragada não passa.
    ;(doc.getMap('notes').get(drawing) as Y.Map<unknown>).set('thumb', { s: [{ c: 'red', w: 1, d: '<b>' }] })
    expect(find(drawing).thumb).toEqual({ w: 160, h: 100, s: [] })
  })
})
