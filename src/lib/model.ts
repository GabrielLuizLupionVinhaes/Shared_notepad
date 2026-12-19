// Blocos e notas sobre Y.Docs.
//
// Bloco (`nb:<id>` ou `lnb:<id>`):
//   meta:  { name, color, sharedWith: 'all' | personId[], createdAt, createdBy }
//   notes: noteId -> Y.Map { title, preview, pinned, color, createdAt, createdBy,
//                            updatedAt, updatedBy, trashedAt, tasksDone, tasksTotal, template,
//                            kind ('drawing'; ausente = texto), thumb (miniatura do desenho) }
// Nota (`note:<nb>:<id>` ou `lnote:<nb>:<id>`): XmlFragment "default" (TipTap);
// no desenho, Y.Array "strokes" (ver drawing.ts).

import * as Y from 'yjs'
import { readThumb, type DrawingThumb } from './drawing'

export const NOTE_COLORS = ['none', 'yellow', 'green', 'blue', 'pink', 'purple', 'orange'] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

export const NOTEBOOK_COLORS = ['orange', 'green', 'blue', 'pink', 'purple', 'yellow', 'gray'] as const
export type NotebookColor = (typeof NOTEBOOK_COLORS)[number]

export type SharedWith = 'all' | string[]

export interface Person {
  id: string
  name: string
}

export interface NotebookMeta {
  id: string
  docId: string
  local: boolean
  name: string
  color: NotebookColor
  /** `null` para blocos particulares (nunca saem do aparelho). */
  sharedWith: SharedWith | null
  createdAt: number
  createdBy: string
}

export interface NoteEntry {
  id: string
  notebookId: string
  docId: string
  local: boolean
  title: string
  preview: string
  pinned: boolean
  color: NoteColor
  createdAt: number
  createdBy: string
  updatedAt: number
  updatedBy: string
  updatedById: string
  trashedAt: number | null
  tasksDone: number
  tasksTotal: number
  template: 'checklist' | null
  kind: NoteKind
  /** Desenho: miniatura para a lista. */
  thumb: DrawingThumb | null
}

export type NoteKind = 'text' | 'drawing'

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID().replace(/-/g, '')
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
}

export function notebookDocId(id: string, local: boolean): string {
  return local ? `lnb:${id}` : `nb:${id}`
}

export function noteDocId(notebookId: string, noteId: string, local: boolean): string {
  return local ? `lnote:${notebookId}:${noteId}` : `note:${notebookId}:${noteId}`
}

export function parseNotebookDocId(docId: string): { id: string; local: boolean } | null {
  const m = /^(nb|lnb):([A-Za-z0-9_-]{1,64})$/.exec(docId)
  if (!m) return null
  return { id: m[2], local: m[1] === 'lnb' }
}

export function parseNoteDocId(
  docId: string,
): { notebookId: string; noteId: string; local: boolean } | null {
  const m = /^(note|lnote):([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{1,64})$/.exec(docId)
  if (!m) return null
  return { notebookId: m[2], noteId: m[3], local: m[1] === 'lnote' }
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)

function asSharedWith(v: unknown): SharedWith {
  if (v === 'all') return 'all'
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  return []
}

export function readNotebookMeta(docId: string, doc: Y.Doc): NotebookMeta | null {
  const parsed = parseNotebookDocId(docId)
  if (!parsed) return null
  const meta = doc.getMap('meta')
  const name = meta.get('name')
  if (typeof name !== 'string') return null // ainda não sincronizou
  const color = str(meta.get('color'), 'orange') as NotebookColor
  return {
    id: parsed.id,
    docId,
    local: parsed.local,
    name,
    color: (NOTEBOOK_COLORS as readonly string[]).includes(color) ? color : 'orange',
    sharedWith: parsed.local ? null : asSharedWith(meta.get('sharedWith')),
    createdAt: num(meta.get('createdAt')),
    createdBy: str(meta.get('createdBy')),
  }
}

function entryFrom(nb: NotebookMeta, id: string, m: Y.Map<unknown>): NoteEntry {
  const color = str(m.get('color'), 'none') as NoteColor
  const trashed = m.get('trashedAt')
  const template = m.get('template')
  return {
    id,
    notebookId: nb.id,
    docId: noteDocId(nb.id, id, nb.local),
    local: nb.local,
    title: str(m.get('title')),
    preview: str(m.get('preview')),
    pinned: m.get('pinned') === true,
    color: (NOTE_COLORS as readonly string[]).includes(color) ? color : 'none',
    createdAt: num(m.get('createdAt')),
    createdBy: str(m.get('createdBy')),
    updatedAt: num(m.get('updatedAt')),
    updatedBy: str(m.get('updatedBy')),
    updatedById: str(m.get('updatedById')),
    trashedAt: typeof trashed === 'number' ? trashed : null,
    tasksDone: num(m.get('tasksDone')),
    tasksTotal: num(m.get('tasksTotal')),
    template: template === 'checklist' ? 'checklist' : null,
    kind: m.get('kind') === 'drawing' ? 'drawing' : 'text',
    thumb: m.get('kind') === 'drawing' ? readThumb(m.get('thumb')) : null,
  }
}

export function readNotes(nb: NotebookMeta, doc: Y.Doc): NoteEntry[] {
  const notes = doc.getMap<Y.Map<unknown>>('notes')
  const out: NoteEntry[] = []
  notes.forEach((value, key) => {
    if (value instanceof Y.Map) out.push(entryFrom(nb, key, value))
  })
  return out
}

/** Fixadas primeiro, depois as mais recentes. */
export function sortNotes(notes: NoteEntry[]): NoteEntry[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
  })
}

export function initNotebook(
  doc: Y.Doc,
  opts: { name: string; color: NotebookColor; sharedWith: SharedWith | null; by: Person },
) {
  doc.transact(() => {
    const meta = doc.getMap('meta')
    meta.set('name', opts.name.trim() || 'Sem nome')
    meta.set('color', opts.color)
    if (opts.sharedWith !== null) meta.set('sharedWith', opts.sharedWith)
    meta.set('createdAt', Date.now())
    meta.set('createdBy', opts.by.id)
  })
}

export function updateNotebook(
  doc: Y.Doc,
  patch: Partial<{ name: string; color: NotebookColor; sharedWith: SharedWith }>,
) {
  doc.transact(() => {
    const meta = doc.getMap('meta')
    if (patch.name !== undefined) meta.set('name', patch.name.trim() || 'Sem nome')
    if (patch.color !== undefined) meta.set('color', patch.color)
    if (patch.sharedWith !== undefined) meta.set('sharedWith', patch.sharedWith)
  })
}

export function createNote(
  doc: Y.Doc,
  by: Person,
  opts: { title?: string; template?: 'checklist'; kind?: NoteKind; id?: string } = {},
): string {
  const id = opts.id ?? newId()
  const now = Date.now()
  doc.transact(() => {
    const entry = new Y.Map<unknown>()
    entry.set('title', opts.title ?? '')
    entry.set('preview', '')
    entry.set('pinned', false)
    entry.set('color', 'none')
    entry.set('createdAt', now)
    entry.set('createdBy', by.name)
    entry.set('createdById', by.id)
    entry.set('updatedAt', now)
    entry.set('updatedBy', by.name)
    entry.set('updatedById', by.id)
    entry.set('trashedAt', null)
    entry.set('tasksDone', 0)
    entry.set('tasksTotal', 0)
    if (opts.template) entry.set('template', opts.template)
    if (opts.kind === 'drawing') entry.set('kind', 'drawing')
    doc.getMap('notes').set(id, entry)
  })
  return id
}

function noteMap(doc: Y.Doc, id: string): Y.Map<unknown> | null {
  const v = doc.getMap('notes').get(id)
  return v instanceof Y.Map ? (v as Y.Map<unknown>) : null
}

export function readNoteEntry(nb: NotebookMeta, doc: Y.Doc, id: string): NoteEntry | null {
  const m = noteMap(doc, id)
  return m ? entryFrom(nb, id, m) : null
}

export function setNoteFields(
  doc: Y.Doc,
  id: string,
  patch: Partial<{
    title: string
    pinned: boolean
    color: NoteColor
    trashedAt: number | null
    template: null
  }>,
) {
  const m = noteMap(doc, id)
  if (!m) return
  doc.transact(() => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'template' && v === null) m.delete('template')
      else if (m.get(k) !== v) m.set(k, v)
    }
  })
}

/** Registra quem editou, o resumo e o progresso das tarefas. */
export function touchNote(
  doc: Y.Doc,
  id: string,
  by: Person,
  info: { preview?: string; tasksDone?: number; tasksTotal?: number; thumb?: DrawingThumb | null } = {},
) {
  const m = noteMap(doc, id)
  if (!m) return
  doc.transact(() => {
    m.set('updatedAt', Date.now())
    if (m.get('updatedBy') !== by.name) m.set('updatedBy', by.name)
    if (m.get('updatedById') !== by.id) m.set('updatedById', by.id)
    if (info.preview !== undefined && m.get('preview') !== info.preview) m.set('preview', info.preview)
    if (info.tasksDone !== undefined && m.get('tasksDone') !== info.tasksDone) m.set('tasksDone', info.tasksDone)
    if (info.tasksTotal !== undefined && m.get('tasksTotal') !== info.tasksTotal) m.set('tasksTotal', info.tasksTotal)
    if (info.thumb !== undefined) m.set('thumb', info.thumb)
  })
}

export function removeNoteEntry(doc: Y.Doc, id: string) {
  doc.getMap('notes').delete(id)
}

/** Copia uma entrada (para mover nota entre blocos). */
export function copyNoteEntry(from: Y.Doc, fromId: string, to: Y.Doc, toId: string) {
  const src = noteMap(from, fromId)
  if (!src) return
  to.transact(() => {
    const entry = new Y.Map<unknown>()
    src.forEach((v, k) => entry.set(k, v))
    to.getMap('notes').set(toId, entry)
  })
}

/** Resumo para a lista (primeiras linhas do texto). */
export function makePreview(text: string, max = 160): string {
  const flat = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' · ')
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat
}

/**
 * Bloco compartilhado: sai deste aparelho e alguém além de quem criou vê.
 * Os outros ("Só eu" e "Só neste celular") são pessoais.
 */
export function isSharedNotebook(nb: Pick<NotebookMeta, 'local' | 'sharedWith' | 'createdBy'>): boolean {
  if (nb.local) return false
  if (nb.sharedWith === 'all') return true
  return Array.isArray(nb.sharedWith) && nb.sharedWith.some((id) => id !== nb.createdBy)
}

/** Quem pode ver um bloco compartilhado (dono sempre pode). */
export function canSee(nb: NotebookMeta, personId: string): boolean {
  if (nb.local) return true
  if (nb.createdBy === personId) return true
  if (nb.sharedWith === 'all') return true
  return Array.isArray(nb.sharedWith) && nb.sharedWith.includes(personId)
}

/** Minúsculas e sem acento (busca). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}
