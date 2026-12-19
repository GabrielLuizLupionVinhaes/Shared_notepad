import { useMemo, type ReactNode } from 'react'
import { PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, StickyNote, Trash2, UserPlus, X } from 'lucide-react'
import { useApp, useNow, useStore } from '../state/hooks'
import { canEditIn } from '../state/store'
import { notebookDocId } from '../lib/model'
import { Logo } from './Logo'
import { SharingIcon } from './NoteList'
import { StatusPill, statusSummary } from './Status'

export function SearchBox() {
  const app = useApp()
  const store = useStore()
  return (
    <div className="search-box">
      <Search size={16} />
      <input
        type="search"
        value={app.query}
        onChange={(e) => store.setQuery(e.target.value)}
        placeholder="Buscar nas notas"
        aria-label="Buscar nas notas"
      />
      {app.query && (
        <button type="button" className="icon-btn small" onClick={() => store.setQuery('')} aria-label="Limpar busca">
          <X size={14} />
        </button>
      )}
    </div>
  )
}

function NavItem(props: {
  icon: ReactNode
  label: string
  count?: number
  badge?: ReactNode
  active?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={`nav-item ${props.active ? 'active' : ''}`} onClick={props.onClick}>
      <span className="nav-icon">{props.icon}</span>
      <span className="nav-label">{props.label}</span>
      {props.badge && <span className="nav-badge">{props.badge}</span>}
      {props.count !== undefined && props.count > 0 && <span className="nav-count">{props.count}</span>}
    </button>
  )
}

/** Quantas notas há em cada bloco, na Lixeira e no total. */
export function useNoteCounts() {
  const app = useApp()
  return useMemo(() => {
    const byNotebook = new Map<string, number>()
    let trash = 0
    for (const n of app.notes) {
      if (n.trashedAt !== null) {
        trash++
        continue
      }
      const id = notebookDocId(n.notebookId, n.local)
      byNotebook.set(id, (byNotebook.get(id) ?? 0) + 1)
    }
    return { byNotebook, trash, all: app.notes.length - trash }
  }, [app.notes])
}

/** Barra lateral do PC (aberta). No celular, o mesmo conteúdo fica no menu ☰. */
export function Sidebar() {
  const app = useApp()
  const store = useStore()
  const isHub = app.info?.role === 'hub'

  const { byNotebook: counts, trash: trashCount, all: allCount } = useNoteCounts()
  const view = app.view
  const showActive = app.screen !== 'settings'

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <Logo size={30} />
        <div className="sidebar-titles">
          <div className="app-name">Nosso Bloco</div>
          <div className="group-name">{app.info?.group?.name ?? ''}</div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={() => store.toggleSidebar()}
          aria-label="Recolher barra"
          title="Recolher barra"
        >
          <PanelLeftClose size={18} />
        </button>
      </div>

      <SearchBox />

      <nav className="sidebar-nav" aria-label="Blocos">
        <NavItem
          icon={<StickyNote size={17} />}
          label="Todas as notas"
          count={allCount}
          active={showActive && view.kind === 'all'}
          onClick={() => store.showView({ kind: 'all' })}
        />
        <div className="nav-section">
          <span>Blocos</span>
          <button
            type="button"
            className="icon-btn small"
            onClick={() => store.openDialog({ kind: 'notebook', docId: null })}
            aria-label="Novo bloco"
            title="Novo bloco"
          >
            <Plus size={16} />
          </button>
        </div>
        {app.notebooks.map((nb) => (
          <NavItem
            key={nb.docId}
            icon={<span className={`nb-dot c-${nb.color}`} />}
            label={nb.name}
            count={counts.get(nb.docId) ?? 0}
            badge={<SharingIcon nb={nb} />}
            active={showActive && view.kind === 'notebook' && view.id === nb.docId}
            onClick={() => store.showView({ kind: 'notebook', id: nb.docId })}
          />
        ))}
        {app.notebooks.length === 0 && !app.loadingNotebooks && (
          <p className="nav-empty">
            {canEditIn(app, { local: false }) ? 'Nenhum bloco ainda. Crie o primeiro no +.' : 'Nada sincronizado ainda.'}
          </p>
        )}
        <div className="nav-spacer" />
        <NavItem
          icon={<Trash2 size={17} />}
          label="Lixeira"
          count={trashCount}
          active={showActive && view.kind === 'trash'}
          onClick={() => store.showView({ kind: 'trash' })}
        />
      </nav>

      <div className="sidebar-foot">
        <StatusPill />
        <div className="sidebar-actions">
          {isHub && (
            <button type="button" className="btn small" onClick={() => store.openDialog({ kind: 'invite' })}>
              <UserPlus size={16} /> Convidar alguém
            </button>
          )}
          <button
            type="button"
            className={`icon-btn ${app.screen === 'settings' ? 'active' : ''}`}
            onClick={() => (app.screen === 'settings' ? store.closeSettings() : store.openSettings())}
            aria-label="Ajustes"
            title="Ajustes"
          >
            <Settings size={18} />
          </button>
        </div>
      </div>
    </aside>
  )
}

/** Barra recolhida: uma faixa fina de ícones, cada um com nome ao passar o mouse. */
export function Rail() {
  const app = useApp()
  const store = useStore()
  const now = useNow()
  const isHub = app.info?.role === 'hub'
  const view = app.view
  const showActive = app.screen !== 'settings'
  const status = statusSummary(app, now)

  const item = (label: string, icon: ReactNode, onClick: () => void, active = false) => (
    <button
      type="button"
      className={`rail-btn ${active ? 'active' : ''}`}
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
    </button>
  )

  const openAndSearch = () => {
    store.toggleSidebar()
    // A barra aberta ainda não existe neste instante: o foco vai depois que ela aparece.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.sidebar .search-box input')?.focus())
  }

  return (
    <aside className="rail" aria-label="Barra lateral recolhida">
      {item('Abrir barra', <PanelLeftOpen size={19} />, () => store.toggleSidebar())}
      {item('Buscar', <Search size={19} />, openAndSearch)}
      {item('Todas as notas', <StickyNote size={19} />, () => store.showView({ kind: 'all' }), showActive && view.kind === 'all')}
      <div className="rail-sep" />
      {app.notebooks.map((nb) => (
        <span key={nb.docId} className="rail-slot">
          {item(
            nb.name,
            <span className={`nb-dot c-${nb.color}`} />,
            () => store.showView({ kind: 'notebook', id: nb.docId }),
            showActive && view.kind === 'notebook' && view.id === nb.docId,
          )}
        </span>
      ))}
      {item('Novo bloco', <Plus size={19} />, () => store.openDialog({ kind: 'notebook', docId: null }))}
      <div className="rail-spacer" />
      {isHub && item('Convidar alguém', <UserPlus size={19} />, () => store.openDialog({ kind: 'invite' }))}
      {item('Lixeira', <Trash2 size={19} />, () => store.showView({ kind: 'trash' }), showActive && view.kind === 'trash')}
      {item(
        'Ajustes',
        <Settings size={19} />,
        () => (app.screen === 'settings' ? store.closeSettings() : store.openSettings()),
        app.screen === 'settings',
      )}
      <span className={`rail-status tone-${status.tone}`} role="img" aria-label={status.text} title={status.text}>
        <span className={`dot ${app.status.connection === 'connecting' ? 'pulse' : ''}`} />
      </span>
    </aside>
  )
}
