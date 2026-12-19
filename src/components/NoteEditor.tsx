import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor, useEditorState, type Editor, type EditorEvents } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Highlight from '@tiptap/extension-highlight'
import { Placeholder } from '@tiptap/extensions'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import {
  ArrowLeft,
  ChevronDown,
  Ellipsis,
  Eraser,
  FolderInput,
  List,
  ListChecks,
  ListOrdered,
  Lock,
  Pin,
  PinOff,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Type,
  Undo2,
  Users,
} from 'lucide-react'
import { useApp, useIsMobile, useNow, useStore } from '../state/hooks'
import { canEditIn, meOf, noteAudience, personName } from '../state/store'
import { NOTE_COLORS, isSharedNotebook, makePreview, notebookDocId, type NoteEntry, type NotebookMeta } from '../lib/model'
import { NOTE_FIELD } from '../lib/content'
import { DRAW_ORIGIN, clearDrawing } from '../lib/drawing'
import { initials, personColor, NOTE_COLOR_LABEL } from '../lib/colors'
import { relativeTime } from '../lib/time'
import { DrawingBody } from './DrawingEditor'
import { Logo } from './Logo'
import { Menu, MenuItem, MenuSeparator, Spinner } from './ui'

export function EditorPane() {
  const app = useApp()
  const entry = app.selected ? app.notes.find((n) => n.docId === app.selected) : undefined
  const nb = entry ? app.notebooks.find((b) => b.docId === notebookDocId(entry.notebookId, entry.local)) : undefined
  if (!entry || !nb) return <EmptyEditor />
  return <NoteEditor key={entry.docId} entry={entry} nb={nb} />
}

function EmptyEditor() {
  const app = useApp()
  const store = useStore()
  const view = app.view
  const nb = view.kind === 'notebook' ? app.notebooks.find((b) => b.docId === view.id) : undefined
  return (
    <section className="editor-pane empty-editor">
      <Logo size={52} />
      <p>Escolha uma nota na lista{nb && canEditIn(app, nb) ? ' ou crie uma nova' : ''}.</p>
      {nb && canEditIn(app, nb) && (
        <button type="button" className="btn primary" onClick={() => store.createNoteIn(nb.docId)}>
          <Plus size={16} /> Nova nota em {nb.name}
        </button>
      )}
    </section>
  )
}

function NoteEditor({ entry, nb }: { entry: NoteEntry; nb: NotebookMeta }) {
  const app = useApp()
  const store = useStore()
  const mobile = useIsMobile()
  const now = useNow()
  const [loaded, setLoaded] = useState<{ doc: Y.Doc; awareness: Awareness } | null>(null)
  // No celular a barra fica fora da área que rola: assim o texto rolado nunca fica atrás dela.
  const [dockSlot, setDockSlot] = useState<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)

  useEffect(() => {
    let alive = true
    const { doc, ready } = store.docs.open(entry.docId)
    void ready.then(() => {
      if (alive) setLoaded({ doc, awareness: store.docs.awareness(entry.docId) })
    })
    return () => {
      alive = false
      store.docs.close(entry.docId)
    }
  }, [store, entry.docId])

  const trashed = entry.trashedAt !== null
  const canEdit = canEditIn(app, nb) && !trashed
  const who = personName(app, entry.updatedById, entry.updatedBy)
  const shared = isSharedNotebook(nb)
  const drawing = entry.kind === 'drawing'

  // Desenho: "Apagar o desenho todo" passa pelo desfazer (mesma origem dos gestos).
  const clearAll = loaded
    ? () =>
        store.confirm({
          title: 'Apagar o desenho todo?',
          body: 'Todos os traços saem do desenho, para todos que veem esta nota. Se mudar de ideia, use "Desfazer" logo depois.',
          confirmLabel: 'Apagar tudo',
          danger: true,
          onConfirm: () => clearDrawing(loaded.doc, DRAW_ORIGIN),
        })
    : undefined

  const meta = (
    <div className="note-meta">
      <span className={`share-tag ${shared ? 'shared' : 'personal'}`}>
        {shared ? <Users size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
        {noteAudience(app, nb)}
      </span>
      {!canEdit && !trashed && (
        <span className="readonly-tag">
          <Lock size={12} /> Somente leitura
        </span>
      )}
      <span>
        {who === 'Você' ? 'Editado por você' : `Editado por ${who}`} · {relativeTime(entry.updatedAt, now)}
      </span>
    </div>
  )

  return (
    <section className={`editor-pane color-${entry.color}${drawing ? ' is-drawing' : ''}`}>
      <header className="editor-header">
        {mobile && (
          <button type="button" className="icon-btn" onClick={() => store.back()} aria-label="Voltar">
            <ArrowLeft size={20} />
          </button>
        )}
        <button
          type="button"
          className="chip chip-btn"
          onClick={() => store.showView({ kind: 'notebook', id: nb.docId })}
          title="Abrir o bloco"
        >
          <span className={`nb-dot small c-${nb.color}`} />
          {nb.name}
        </button>
        <div className="editor-header-fill" />
        {loaded && <Presence awareness={loaded.awareness} />}
        {!trashed && !mobile && (
          <button
            type="button"
            className={`icon-btn ${entry.pinned ? 'active' : ''}`}
            onClick={() => store.setPinned(entry.docId, !entry.pinned)}
            disabled={!canEdit}
            aria-label={entry.pinned ? 'Desafixar' : 'Fixar no topo'}
            title={entry.pinned ? 'Desafixar' : 'Fixar no topo'}
          >
            {entry.pinned ? <PinOff size={18} /> : <Pin size={18} />}
          </button>
        )}
        <NoteMenu
          entry={entry}
          canEdit={canEditIn(app, nb)}
          trashed={trashed}
          mobile={mobile}
          shared={shared}
          drawing={drawing}
          onClearDrawing={clearAll}
        />
      </header>

      {trashed && (
        <div className="note-notice">
          <Trash2 size={16} />
          <span>Esta nota está na lixeira.</span>
          <button type="button" className="btn small" onClick={() => store.restoreNote(entry.docId)} disabled={!canEditIn(app, nb)}>
            <RotateCcw size={14} /> Restaurar
          </button>
        </div>
      )}

      {drawing ? (
        <>
          <div className="drawing-head">
            {/* Sem foco automático: quem cria um desenho quer desenhar (e no celular o teclado cobriria a tela). */}
            <TitleInput
              entry={entry}
              canEdit={canEdit}
              autoFocus={false}
              onEnter={() => (document.activeElement as HTMLElement | null)?.blur()}
            />
            {meta}
          </div>
          {loaded ? (
            <DrawingBody
              entry={entry}
              doc={loaded.doc}
              awareness={loaded.awareness}
              canEdit={canEdit}
              dockSlot={dockSlot}
              mobile={mobile}
            />
          ) : (
            <div className="editor-loading drawing-loading">
              <Spinner /> Abrindo…
            </div>
          )}
        </>
      ) : (
        <div className="editor-scroll">
          <div className="editor-doc">
            <TitleInput
              entry={entry}
              canEdit={canEdit}
              autoFocus={app.justCreated === entry.docId}
              onEnter={() => editorRef.current?.commands.focus('start')}
            />
            {meta}
            {loaded ? (
              <Body
                entry={entry}
                doc={loaded.doc}
                awareness={loaded.awareness}
                canEdit={canEdit}
                onEditor={(e) => (editorRef.current = e)}
                toolbarSlot={mobile ? 'bottom' : 'top'}
                dockSlot={dockSlot}
              />
            ) : (
              <div className="editor-loading">
                <Spinner /> Abrindo…
              </div>
            )}
          </div>
        </div>
      )}
      {mobile && <div className="editor-dock" ref={setDockSlot} />}
    </section>
  )
}

function NoteMenu(props: {
  entry: NoteEntry
  canEdit: boolean
  trashed: boolean
  mobile: boolean
  shared: boolean
  drawing: boolean
  onClearDrawing?: () => void
}) {
  const store = useStore()
  const { entry, canEdit, trashed } = props
  if (trashed) {
    return (
      <Menu label="Opções da nota" icon={<Ellipsis size={20} />}>
        <MenuItem icon={<RotateCcw size={16} />} onClick={() => store.restoreNote(entry.docId)} disabled={!canEdit}>
          Restaurar
        </MenuItem>
        <MenuItem
          icon={<Trash2 size={16} />}
          danger
          disabled={!canEdit}
          onClick={() =>
            store.confirm({
              title: 'Apagar de vez?',
              body: `"${entry.title.trim() || 'Sem título'}" será apagada em todos os aparelhos. Não dá para desfazer.`,
              confirmLabel: 'Apagar',
              danger: true,
              onConfirm: () => store.deleteForever([entry.docId]),
            })
          }
        >
          Apagar de vez
        </MenuItem>
      </Menu>
    )
  }
  return (
    <Menu label="Opções da nota" icon={<Ellipsis size={20} />}>
      {props.mobile && (
        <MenuItem
          icon={entry.pinned ? <PinOff size={16} /> : <Pin size={16} />}
          onClick={() => store.setPinned(entry.docId, !entry.pinned)}
          disabled={!canEdit}
        >
          {entry.pinned ? 'Desafixar' : 'Fixar no topo'}
        </MenuItem>
      )}
      <div className="menu-title">Cor</div>
      <div className="swatches" role="group" aria-label="Cor da nota">
        {NOTE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch note-swatch color-${c} ${entry.color === c ? 'selected' : ''}`}
            title={NOTE_COLOR_LABEL[c]}
            aria-label={NOTE_COLOR_LABEL[c]}
            disabled={!canEdit}
            onClick={() => store.setColor(entry.docId, c)}
          />
        ))}
      </div>
      <MenuSeparator />
      <MenuItem
        icon={<FolderInput size={16} />}
        onClick={() => store.openDialog({ kind: 'move', noteDocId: entry.docId })}
        disabled={!canEdit}
      >
        Mover para outro bloco…
      </MenuItem>
      {props.shared ? (
        <MenuItem
          icon={<Lock size={16} />}
          onClick={() => store.openDialog({ kind: 'move', noteDocId: entry.docId, to: 'personal' })}
          disabled={!canEdit}
        >
          Deixar só para mim…
        </MenuItem>
      ) : (
        <MenuItem
          icon={<Users size={16} />}
          onClick={() => store.openDialog({ kind: 'move', noteDocId: entry.docId, to: 'shared' })}
          disabled={!canEdit}
        >
          Compartilhar…
        </MenuItem>
      )}
      {props.drawing && (
        <MenuItem icon={<Eraser size={16} />} danger onClick={() => props.onClearDrawing?.()} disabled={!canEdit || !props.onClearDrawing}>
          Apagar o desenho todo
        </MenuItem>
      )}
      <MenuItem icon={<Trash2 size={16} />} danger onClick={() => store.trashNote(entry.docId)} disabled={!canEdit}>
        Mover para a lixeira
      </MenuItem>
    </Menu>
  )
}

function TitleInput(props: { entry: NoteEntry; canEdit: boolean; autoFocus: boolean; onEnter: () => void }) {
  const store = useStore()
  const { entry } = props
  const [value, setValue] = useState(entry.title)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setValue(entry.title)
  }, [entry.title])
  return (
    <textarea
      className="note-title"
      rows={1}
      value={value}
      placeholder={props.canEdit ? 'Título' : 'Sem título'}
      readOnly={!props.canEdit}
      autoFocus={props.autoFocus}
      maxLength={200}
      aria-label="Título da nota"
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false
        setValue(store.noteEntry(entry.docId)?.title ?? entry.title)
      }}
      onChange={(e) => {
        const v = e.target.value.replace(/\n/g, ' ')
        setValue(v)
        store.setTitle(entry.docId, v)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          props.onEnter()
        }
      }}
    />
  )
}

interface PendingTouch {
  preview: string
  tasksDone: number
  tasksTotal: number
}

function summarize(editor: Editor): PendingTouch {
  let done = 0
  let total = 0
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'taskItem') {
      total++
      if (node.attrs.checked) done++
    }
  })
  return { preview: makePreview(editor.getText({ blockSeparator: '\n' })), tasksDone: done, tasksTotal: total }
}

function Body(props: {
  entry: NoteEntry
  doc: Y.Doc
  awareness: Awareness
  canEdit: boolean
  onEditor: (e: Editor | null) => void
  toolbarSlot: 'top' | 'bottom'
  dockSlot: HTMLElement | null
}) {
  const app = useApp()
  const store = useStore()
  const { entry, doc, awareness, canEdit } = props
  const me = meOf(app)
  const pending = useRef<PendingTouch | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const p = pending.current
    pending.current = null
    if (p) store.noteEdited(entry.docId, p)
  }

  const editor = useEditor(
    {
      extensions: [
        // Sem trailingNode: ele acrescenta um parágrafo vazio ao abrir notas que
        // terminam em lista, e isso viraria uma edição em cada aparelho.
        StarterKit.configure({ undoRedo: false, link: false, trailingNode: false }),
        Collaboration.configure({ document: doc, field: NOTE_FIELD }),
        CollaborationCaret.configure({
          provider: { awareness },
          user: { name: me.name, color: personColor(me.id || me.name) },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Highlight,
        Placeholder.configure({ placeholder: 'Escreva aqui…' }),
      ],
      editable: canEdit,
      editorProps: {
        attributes: { class: 'note-body', 'aria-label': 'Texto da nota', spellcheck: 'true' },
      },
      onUpdate: ({ editor: ed, transaction }) => {
        const meta = transaction.getMeta(ySyncPluginKey) as
          | { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean }
          | undefined
        if (!transaction.docChanged) return
        if (meta?.isChangeOrigin && !meta.isUndoRedoOperation) return
        pending.current = summarize(ed)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(flush, 700)
      },
    },
    [doc],
  )

  useEffect(() => {
    props.onEditor(editor)
    return () => props.onEditor(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  useEffect(() => {
    editor?.setEditable(canEdit, false)
  }, [editor, canEdit])

  useEffect(() => {
    if (!editor) return
    editor.commands.updateUser({ name: me.name, color: personColor(me.id || me.name) })
  }, [editor, me.name, me.id])

  // Nova "lista de tarefas": começa com uma tarefa vazia. Sem "toggle" às cegas: no
  // desenvolvimento o React roda este efeito duas vezes, e a segunda desligava a lista.
  // Sem focus(): o cursor fica no título, como em qualquer nota nova.
  useEffect(() => {
    if (!editor || entry.template !== 'checklist') return
    if (canEdit && editor.isEmpty && !editor.isActive('taskList')) editor.commands.toggleTaskList()
    store.clearTemplate(entry.docId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  useEffect(() => () => flush(), []) // eslint-disable-line react-hooks/exhaustive-deps

  if (!editor) return null
  return (
    <div className={`editor-body toolbar-${props.toolbarSlot}`}>
      {canEdit && <FormatBar editor={editor} slot={props.toolbarSlot} portalTo={props.dockSlot} />}
      <EditorContent editor={editor} />
    </div>
  )
}

/**
 * Barra da nota: 4 botões com nome. "Texto" abre o painel com o resto da formatação.
 * Celular: barra no pé da tela (fora da área que rola) e painel logo acima dela.
 * PC: barra no topo e o painel como caixa suspensa, que fecha depois da escolha.
 */
function FormatBar({ editor, slot, portalTo }: { editor: Editor; slot: 'top' | 'bottom'; portalTo: HTMLElement | null }) {
  const app = useApp()
  const store = useStore()
  const open = app.formatPanel
  const dock = useRef<HTMLDivElement>(null)
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      highlight: e.isActive('highlight'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  })
  const c = () => editor.chain().focus()

  // O painel fecha quando o editor perde o foco para fora da barra e do painel.
  useEffect(() => {
    const onBlur = ({ event }: { event: FocusEvent }) => {
      const next = event.relatedTarget as Node | null
      if (next && dock.current?.contains(next)) return
      store.setFormatPanel(false)
    }
    editor.on('blur', onBlur)
    return () => {
      editor.off('blur', onBlur)
    }
  }, [editor, store])

  // Esc fecha o painel; tocar fora da barra e do painel também (no celular, tocar no
  // texto não conta como fora; no PC, a caixa suspensa fecha com qualquer clique fora dela).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.setFormatPanel(false)
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (!t || dock.current?.contains(t)) return
      if (slot === 'bottom' && editor.view.dom.contains(t)) return
      store.setFormatPanel(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [open, store, slot, editor])
  useEffect(() => () => store.setFormatPanel(false), [store])

  // PC: digitar com a caixa aberta fecha a caixa, para ela não cobrir o texto.
  // Mudanças vindas de outro aparelho não contam.
  useEffect(() => {
    if (slot !== 'top' || !open) return
    const onUpdate = ({ transaction }: EditorEvents['update']) => {
      const meta = transaction.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } | undefined
      if (!meta?.isChangeOrigin || meta.isUndoRedoOperation) store.setFormatPanel(false)
    }
    editor.on('update', onUpdate)
    return () => {
      editor.off('update', onUpdate)
    }
  }, [slot, open, editor, store])

  // Celular: o painel tira espaço da área do texto; o cursor continua à vista.
  useEffect(() => {
    if (slot !== 'bottom' || !editor.isFocused) return
    const id = requestAnimationFrame(() => editor.commands.scrollIntoView())
    return () => cancelAnimationFrame(id)
  }, [open, slot, editor])

  // onMouseDown + preventDefault: tocar num botão não tira o foco do editor (nem fecha o teclado).
  const keep = (e: { preventDefault: () => void }) => e.preventDefault()
  const barBtn = (label: string, icon: ReactNode, active: boolean, run: () => void, disabled = false) => (
    <button
      type="button"
      className={`fbar-btn ${active ? 'active' : ''}`}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={keep}
      onClick={run}
    >
      {icon}
      <span>{label}</span>
    </button>
  )

  const panel = open && (
    <FormatPanel editor={editor} s={s} onDone={slot === 'top' ? () => store.setFormatPanel(false) : undefined} />
  )
  const bar = (
    <div className={`format-dock format-${slot}`} ref={dock}>
      {slot === 'bottom' && panel}
      <div className="fbar" role="toolbar" aria-label="Ferramentas da nota">
        {barBtn('Tarefas', <ListChecks size={19} />, s.task, () => c().toggleTaskList().run())}
        {barBtn('Lista', <List size={19} />, s.bullet, () => c().toggleBulletList().run())}
        <button
          type="button"
          className={`fbar-btn ${open ? 'active' : ''}`}
          aria-expanded={open}
          aria-controls="format-panel"
          onMouseDown={keep}
          onClick={() => store.setFormatPanel(!open)}
        >
          <Type size={19} />
          <span>Texto</span>
          {slot === 'top' && <ChevronDown size={14} className="fbar-chevron" />}
        </button>
        <button type="button" className="fbar-btn" disabled={!s.canUndo} onMouseDown={keep} onClick={() => c().undo().run()}>
          <Undo2 size={19} />
          <span>Desfazer</span>
        </button>
      </div>
      {slot === 'top' && panel}
    </div>
  )
  if (slot === 'bottom') return portalTo ? createPortal(bar, portalTo) : null
  return bar
}

interface FormatState {
  bold: boolean
  italic: boolean
  strike: boolean
  highlight: boolean
  h2: boolean
  h3: boolean
  ordered: boolean
  quote: boolean
  canRedo: boolean
}

/** Painel "Texto": grade 3 × 3; cada botão mostra o próprio efeito. `onDone` roda depois de cada escolha. */
function FormatPanel({ editor, s, onDone }: { editor: Editor; s: FormatState; onDone?: () => void }) {
  const c = () => editor.chain().focus()
  const done = (run: () => void) => () => {
    run()
    onDone?.()
  }
  const btn = (label: ReactNode, name: string, active: boolean, run: () => void) => (
    <button
      type="button"
      className={`fpanel-btn ${active ? 'active' : ''}`}
      aria-pressed={active}
      aria-label={name}
      onMouseDown={(e) => e.preventDefault()}
      onClick={done(run)}
    >
      {label}
    </button>
  )
  return (
    <div id="format-panel" className="fpanel" role="group" aria-label="Formatação">
      {btn(<span className="fx-h2">Título</span>, 'Título', s.h2, () => c().toggleHeading({ level: 2 }).run())}
      {btn(<span className="fx-h3">Subtítulo</span>, 'Subtítulo', s.h3, () => c().toggleHeading({ level: 3 }).run())}
      {btn(
        <>
          <ListOrdered size={16} /> Numerada
        </>,
        'Numerada',
        s.ordered,
        () => c().toggleOrderedList().run(),
      )}
      {btn(<span className="fx-bold">Negrito</span>, 'Negrito', s.bold, () => c().toggleBold().run())}
      {btn(<span className="fx-italic">Itálico</span>, 'Itálico', s.italic, () => c().toggleItalic().run())}
      {btn(<span className="fx-strike">Riscado</span>, 'Riscado', s.strike, () => c().toggleStrike().run())}
      {btn(<span className="fx-mark">Marca-texto</span>, 'Marca-texto', s.highlight, () => c().toggleHighlight().run())}
      {btn(<span className="fx-quote">Citação</span>, 'Citação', s.quote, () => c().toggleBlockquote().run())}
      <button
        type="button"
        className="fpanel-btn"
        disabled={!s.canRedo}
        onMouseDown={(e) => e.preventDefault()}
        onClick={done(() => c().redo().run())}
      >
        <Redo2 size={16} /> Refazer
      </button>
    </div>
  )
}

function Presence({ awareness }: { awareness: Awareness }) {
  const [users, setUsers] = useState<Array<{ name: string; color: string }>>([])
  useEffect(() => {
    const update = () => {
      const list: Array<{ name: string; color: string }> = []
      const seen = new Set<string>()
      awareness.getStates().forEach((st, id) => {
        if (id === awareness.clientID) return
        const u = (st as { user?: { name?: unknown; color?: unknown } } | undefined)?.user
        if (!u || typeof u.name !== 'string' || seen.has(u.name)) return
        seen.add(u.name)
        list.push({ name: u.name, color: typeof u.color === 'string' ? u.color : '#888888' })
      })
      setUsers(list)
    }
    update()
    awareness.on('change', update)
    return () => awareness.off('change', update)
  }, [awareness])
  if (users.length === 0) return null
  const names = users.map((u) => u.name)
  const label =
    names.length === 1 ? `${names[0]} está aqui` : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]} estão aqui`
  return (
    <div className="presence" title={label}>
      {users.slice(0, 3).map((u) => (
        <span key={u.name} className="avatar" style={{ background: u.color, width: 24, height: 24, fontSize: 10 }}>
          {initials(u.name)}
        </span>
      ))}
      <span className="presence-label">{label}</span>
    </div>
  )
}
