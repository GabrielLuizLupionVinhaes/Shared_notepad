import { useEffect, useRef } from 'react'
import { Menu as MenuIcon, Pencil, Plus } from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import { canCreateNote, canEditIn, isReadOnlyOffline } from '../state/store'
import type { NotebookMeta } from '../lib/model'
import { EmptyList, NotesSections, SearchResults, SharingIcon, sharingText, useListNotes } from './NoteList'
import { SearchBox } from './Sidebar'
import { Spinner } from './ui'

/** Tela inicial do celular: busca, atalhos dos blocos e as notas logo de cara. */
export function Home() {
  const app = useApp()
  const store = useStore()
  const view = app.view
  const nb = view.kind === 'notebook' ? (app.notebooks.find((b) => b.docId === view.id) ?? null) : null
  const searching = app.query.trim() !== ''
  const canCreate = canCreateNote(app)
  const newNote = () => store.openDialog({ kind: 'newNote' })

  return (
    <section className="home">
      <header className="home-header">
        <button type="button" className="icon-btn" onClick={() => store.openDrawer()} aria-label="Menu">
          <MenuIcon size={22} />
        </button>
        <h1 className="home-title">Nosso Bloco</h1>
      </header>
      <div className="home-search">
        <SearchBox />
      </div>
      {searching ? (
        <SearchResults />
      ) : (
        <>
          <Shortcuts />
          {nb && <NotebookRow nb={nb} />}
          <HomeNotes nb={nb} canCreate={canCreate} onCreate={newNote} />
        </>
      )}
      {canCreate && (
        <button type="button" className="fab fab-extended" onClick={newNote}>
          <Plus size={22} /> Nova nota
        </button>
      )}
    </section>
  )
}

/** "Todas" e um atalho por bloco, numa linha que rola para o lado. */
function Shortcuts() {
  const app = useApp()
  const store = useStore()
  const view = app.view
  const ref = useRef<HTMLDivElement>(null)
  const selectedId = view.kind === 'notebook' ? view.id : 'all'

  // Atalho escolhido pelo menu ☰ pode estar fora da tela: traz para a vista.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [selectedId])

  const tab = (key: string, label: string, selected: boolean, onClick: () => void, color?: string) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={selected}
      className={`shortcut ${selected ? 'active' : ''}`}
      onClick={onClick}
    >
      {color && <span className={`nb-dot c-${color}`} aria-hidden="true" />}
      <span className="shortcut-label">{label}</span>
    </button>
  )

  return (
    <div className="shortcuts" role="tablist" aria-label="Blocos" ref={ref}>
      {tab('all', 'Todas', selectedId === 'all', () => store.showView({ kind: 'all' }))}
      {app.notebooks.map((b) =>
        tab(b.docId, b.name, selectedId === b.docId, () => store.showView({ kind: 'notebook', id: b.docId }), b.color),
      )}
    </div>
  )
}

/** Quem vê o bloco escolhido e o botão "Editar bloco". */
function NotebookRow({ nb }: { nb: NotebookMeta }) {
  const app = useApp()
  const store = useStore()
  return (
    <div className="nb-row">
      <span className="nb-row-who">
        <SharingIcon nb={nb} /> {sharingText(app, nb)}
      </span>
      <button
        type="button"
        className="btn small"
        disabled={!canEditIn(app, nb)}
        onClick={() => store.openDialog({ kind: 'notebook', docId: nb.docId })}
      >
        <Pencil size={14} /> Editar bloco
      </button>
    </div>
  )
}

function HomeNotes(props: { nb: NotebookMeta | null; canCreate: boolean; onCreate: () => void }) {
  const app = useApp()
  const { notes, nbById } = useListNotes(props.nb)
  return (
    <div className="list-scroll home-list">
      {app.loadingNotebooks && notes.length === 0 ? (
        <div className="empty">
          <Spinner /> Carregando…
        </div>
      ) : notes.length === 0 ? (
        <EmptyList nb={props.nb} canEdit={props.canCreate} readOnly={isReadOnlyOffline(app)} onCreate={props.onCreate} />
      ) : (
        <NotesSections notes={notes} nbById={props.nb ? null : nbById} />
      )}
    </div>
  )
}
