import { useEffect, useRef, type ReactNode } from 'react'
import { Plus, Settings, Trash2, UserPlus } from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import { Logo } from './Logo'
import { sharingText } from './NoteList'
import { useNoteCounts } from './Sidebar'
import { StatusPill } from './Status'

/** Menu ☰ do celular: desliza da esquerda sobre a tela inicial. */
export function Drawer() {
  const app = useApp()
  const store = useStore()
  const counts = useNoteCounts()
  const ref = useRef<HTMLElement>(null)
  const open = app.drawer
  const isHub = app.info?.role === 'hub'
  const view = app.view

  useEffect(() => {
    if (!open) return
    ref.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.closeDrawer()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, store])

  if (!open) return null

  // Janelas abrem por cima da tela inicial: o menu fecha antes.
  const openDialog = (run: () => void) => () => {
    store.closeDrawer()
    run()
  }

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) store.closeDrawer()
      }}
    >
      <nav ref={ref} className="drawer" role="dialog" aria-modal="true" aria-label="Menu">
        <div className="drawer-head">
          <Logo size={30} />
          <div className="sidebar-titles">
            <div className="app-name">Nosso Bloco</div>
            <div className="group-name">{app.info?.group?.name ?? ''}</div>
          </div>
        </div>

        <div className="drawer-scroll">
          <div className="drawer-section">Blocos</div>
          {app.notebooks.map((nb) => (
            <DrawerItem
              key={nb.docId}
              icon={<span className={`nb-dot c-${nb.color}`} aria-hidden="true" />}
              label={nb.name}
              sub={sharingText(app, nb)}
              count={counts.byNotebook.get(nb.docId) ?? 0}
              active={view.kind === 'notebook' && view.id === nb.docId}
              onClick={() => store.showView({ kind: 'notebook', id: nb.docId })}
            />
          ))}
          <DrawerItem
            icon={<Plus size={18} />}
            label="Novo bloco"
            onClick={openDialog(() => store.openDialog({ kind: 'notebook', docId: null }))}
          />
          <div className="drawer-sep" role="separator" />
          <DrawerItem
            icon={<Trash2 size={18} />}
            label="Lixeira"
            count={counts.trash}
            onClick={() => store.showView({ kind: 'trash' })}
          />
          {isHub && (
            <DrawerItem
              icon={<UserPlus size={18} />}
              label="Convidar alguém"
              onClick={openDialog(() => store.openDialog({ kind: 'invite' }))}
            />
          )}
          <DrawerItem icon={<Settings size={18} />} label="Ajustes" onClick={() => store.openSettings()} />
        </div>

        <div className="drawer-foot">
          <StatusPill />
        </div>
      </nav>
    </div>
  )
}

function DrawerItem(props: {
  icon: ReactNode
  label: string
  sub?: string
  count?: number
  active?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className={`drawer-item ${props.active ? 'active' : ''}`} onClick={props.onClick}>
      <span className="drawer-icon">{props.icon}</span>
      <span className="drawer-text">
        <span className="drawer-label">{props.label}</span>
        {props.sub && <small>{props.sub}</small>}
      </span>
      {props.count !== undefined && props.count > 0 && <span className="nav-count">{props.count}</span>}
    </button>
  )
}
