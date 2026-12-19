// Gera atualizações reais do Yjs (JS) para o teste de compatibilidade do
// núcleo Rust (yrs). Rode: node scripts/gen-yjs-fixtures.mjs
import { writeFileSync, mkdirSync } from 'node:fs'
import * as Y from 'yjs'

const out = new URL('../src-tauri/core/tests/fixtures/', import.meta.url)
mkdirSync(out, { recursive: true })

// Nota como o TipTap grava: XmlFragment "default" com parágrafo e lista de tarefas.
const note = new Y.Doc()
const frag = note.getXmlFragment('default')
const p = new Y.XmlElement('paragraph')
p.insert(0, [new Y.XmlText('Olá do Yjs')])
const list = new Y.XmlElement('taskList')
const item = new Y.XmlElement('taskItem')
item.setAttribute('checked', 'false')
const ip = new Y.XmlElement('paragraph')
ip.insert(0, [new Y.XmlText('comprar café')])
item.insert(0, [ip])
list.insert(0, [item])
frag.insert(0, [p, list])
writeFileSync(new URL('yjs_note.bin', out), Y.encodeStateAsUpdate(note))

// Bloco: meta + índice de notas (mapas aninhados), como o app grava.
const nb = new Y.Doc()
nb.transact(() => {
  const meta = nb.getMap('meta')
  meta.set('name', 'Casa')
  meta.set('sharedWith', ['p1', 'p2'])
  const notes = nb.getMap('notes')
  const entry = new Y.Map()
  entry.set('title', 'Mercado')
  entry.set('pinned', true)
  notes.set('n1', entry)
})
writeFileSync(new URL('yjs_notebook.bin', out), Y.encodeStateAsUpdate(nb))

console.log('fixtures gravadas em', out.pathname)
