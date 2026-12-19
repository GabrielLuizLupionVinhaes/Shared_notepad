import { useEffect } from 'react'
import { RefreshCw, ShieldAlert, X } from 'lucide-react'
import { useApp, useIsMobile, useMediaQuery, useStore } from './state/hooks'
import { Onboarding } from './components/Onboarding'
import { Rail, Sidebar } from './components/Sidebar'
import { NoteList, TrashList } from './components/NoteList'
import { Home } from './components/Home'
import { Drawer } from './components/Drawer'
import { EditorPane } from './components/NoteEditor'
import { SettingsView } from './components/Settings'
import { DialogHost } from './components/Dialogs'
import { OfflineBanner } from './components/Status'
import { Logo } from './components/Logo'
import { LockScreen } from './components/LockScreen'
import { Spinner } from './components/ui'
import { deviceWord } from './lib/words'
import { isAtRoot } from './state/store'

export function App() {
  const app = useApp()
  const store = useStore()
  const mobile = useIsMobile()
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')

  // Tema.
  useEffect(() => {
    const t = app.settings.theme
    document.documentElement.dataset.theme = t === 'system' ? (prefersDark ? 'dark' : 'light') : t
  }, [app.settings.theme, prefersDark])

  // Ao voltar para o app, tenta sincronizar na hora.
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === 'visible') store.nudge()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    return () => {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
    }
  }, [store])

  // Links nunca navegam a janela do app.
  useEffect(() => {
    const guard = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]')
      if (a) e.preventDefault()
    }
    document.addEventListener('click', guard, true)
    return () => document.removeEventListener('click', guard, true)
  }, [])

  // Botão voltar do Android: cada toque desfaz uma coisa; só na raiz (ou trancado) deixa o Android sair.
  const atRoot = app.locked || isAtRoot(app)
  useEffect(() => {
    if (atRoot) return
    let off: (() => void) | null = null
    let cancelled = false
    void store.bridge.onBackButton(() => store.back()).then((fn) => {
      if (cancelled) fn()
      else off = fn
    })
    return () => {
      cancelled = true
      off?.()
    }
  }, [atRoot, store])

  // Trancado: só a tela de bloqueio (nada das notas vai para a página).
  if (app.locked) return <LockScreen />

  if (app.phase === 'loading') {
    return (
      <div className="splash">
        <Logo size={56} />
        <Spinner size={22} />
      </div>
    )
  }

  if (app.phase === 'fatal') {
    return (
      <div className="splash">
        <ShieldAlert size={40} />
        <h2>Não foi possível abrir o Nosso Bloco</h2>
        <p className="muted">{app.fatal}</p>
        <button type="button" className="btn primary" onClick={() => location.reload()}>
          <RefreshCw size={16} /> Tentar de novo
        </button>
      </div>
    )
  }

  if (app.phase === 'revoked') {
    return (
      <div className="splash">
        <ShieldAlert size={40} />
        <h2>Este {deviceWord(app.platform)} foi removido do grupo</h2>
        <p className="muted">
          As notas compartilhadas foram apagadas daqui. Se foi engano, peça um convite novo para quem cuida do computador.
        </p>
        <button type="button" className="btn primary" onClick={() => void store.afterRevoked()}>
          Entrar em um grupo
        </button>
      </div>
    )
  }

  if (app.phase === 'onboarding') {
    return (
      <>
        <Onboarding />
        <Toasts />
      </>
    )
  }

  return (
    <div className={`app ${mobile ? 'mobile' : 'desktop'}`}>
      <OfflineBanner />
      {mobile ? <MobileLayout /> : <DesktopLayout />}
      <DialogHost />
      <Toasts />
    </div>
  )
}

function DesktopLayout() {
  const app = useApp()
  const collapsed = app.settings.sidebarCollapsed
  return (
    <div className={`layout ${collapsed ? 'sidebar-collapsed' : ''}`}>
      {collapsed ? <Rail /> : <Sidebar />}
      {app.screen === 'settings' ? (
        <SettingsView />
      ) : (
        <>
          <NoteList />
          <EditorPane />
        </>
      )}
    </div>
  )
}

function MobileLayout() {
  const app = useApp()
  let screen
  switch (app.screen) {
    case 'settings':
      screen = <SettingsView />
      break
    case 'note':
      screen = app.selected ? <EditorPane /> : <Home />
      break
    case 'list':
      // A tela 'list' do celular agora é só a Lixeira; as notas dos blocos ficam no início.
      screen = app.view.kind === 'trash' ? <TrashList /> : <Home />
      break
    default:
      screen = <Home />
  }
  return (
    <div className="layout-mobile">
      {screen}
      <Drawer />
    </div>
  )
}

function Toasts() {
  const app = useApp()
  const store = useStore()
  return (
    <div className="toasts" aria-live="polite">
      {app.toasts.map((t) => (
        <div key={t.id} className={`toast tone-${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                t.action?.run()
                store.dismissToast(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="icon-btn small" onClick={() => store.dismissToast(t.id)} aria-label="Fechar aviso">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
