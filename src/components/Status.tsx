import { CloudOff, Eye, RefreshCw } from 'lucide-react'
import { useApp, useNow, useStore } from '../state/hooks'
import { isReadOnlyOffline, type AppState } from '../state/store'
import { relativeTime, syncTime } from '../lib/time'
import { Spinner } from './ui'

type Tone = 'ok' | 'warn' | 'off'

export function statusSummary(app: AppState, now: number): { tone: Tone; text: string; detail: string } {
  const { status, info, people } = app
  if (info?.role === 'hub') {
    const devices = people.flatMap((p) => p.devices).filter((d) => !d.isHub)
    const online = status.onlineDevices.length
    if (status.connection !== 'connected') {
      return {
        tone: 'warn',
        text: 'Sem internet',
        detail: 'Os celulares só alcançam este computador se estiverem na mesma rede Wi-Fi.',
      }
    }
    return {
      tone: 'ok',
      text: online === 0 ? 'Ligado' : `Ligado · ${online} ${online === 1 ? 'celular conectado' : 'celulares conectados'}`,
      detail:
        devices.length === 0
          ? 'Nenhum celular no grupo ainda. Use "Convidar alguém".'
          : 'Os celulares sincronizam com este computador sempre que têm internet.',
    }
  }
  if (status.connection === 'connected') {
    return {
      tone: 'ok',
      text: status.pending > 0 ? `Conectado · enviando ${status.pending}` : 'Conectado ao computador',
      detail: 'O que você escreve aparece na hora para os outros.',
    }
  }
  // Primeira tentativa: "Conectando…". Depois de uma falha, as novas tentativas
  // não piscam o aviso: continua "sem conexão" até conseguir.
  if (status.connection === 'connecting' && !status.lastError) {
    return { tone: 'warn', text: 'Conectando ao computador…', detail: 'Procurando o computador.' }
  }
  const last = status.lastSyncAt ? relativeTime(status.lastSyncAt, now) : 'nunca'
  return {
    tone: 'off',
    text: `Sem conexão · sincronizado ${last}`,
    detail: status.lastError ?? 'O computador está desligado ou sem internet.',
  }
}

export function StatusPill({ compact }: { compact?: boolean }) {
  const app = useApp()
  const store = useStore()
  const now = useNow()
  const s = statusSummary(app, now)
  const canRetry = app.info?.role === 'member' && app.status.connection === 'offline'
  return (
    <div className={`status-pill tone-${s.tone} ${compact ? 'compact' : ''}`} title={s.detail}>
      <span className={`dot ${app.status.connection === 'connecting' ? 'pulse' : ''}`} />
      <span className="status-text">{s.text}</span>
      {canRetry && (
        <button type="button" className="icon-btn small" onClick={() => store.nudge()} aria-label="Tentar conectar agora" title="Tentar conectar agora">
          <RefreshCw size={14} />
        </button>
      )}
    </div>
  )
}

/** Faixa no topo quando o celular está sem o computador. */
export function OfflineBanner() {
  const app = useApp()
  const store = useStore()
  useNow()
  if (app.info?.role !== 'member' || app.status.connection === 'connected') return null
  const firstTry = app.status.connection === 'connecting' && !app.status.lastError
  const when = app.status.lastSyncAt ? syncTime(app.status.lastSyncAt) : 'nenhuma ainda'
  if (firstTry) {
    return (
      <div className="banner banner-connecting" role="status">
        <Spinner size={15} />
        <span>
          Conectando ao computador…
          {isReadOnlyOffline(app) ? ' Até lá, dá para ler, mas não editar.' : ''}
        </span>
      </div>
    )
  }
  if (isReadOnlyOffline(app)) {
    return (
      <div className="banner banner-readonly" role="status">
        <Eye size={17} />
        <span>
          <strong>Sem conexão com o computador.</strong> Dá para ler, mas não editar agora. Última atualização: {when}.
        </span>
        <button type="button" className="btn small" onClick={() => store.nudge()} disabled={app.status.connection === 'connecting'}>
          {app.status.connection === 'connecting' ? 'Conectando…' : 'Tentar agora'}
        </button>
      </div>
    )
  }
  return (
    <div className="banner banner-pending" role="status">
      <CloudOff size={17} />
      <span>
        <strong>Sem conexão:</strong> o que você escrever fica guardado aqui e vai quando conectar
        {app.status.pending > 0 ? ` (${app.status.pending} ${app.status.pending === 1 ? 'alteração' : 'alterações'} na fila)` : ''}.
      </span>
      <button type="button" className="btn small" onClick={() => store.nudge()} disabled={app.status.connection === 'connecting'}>
        {app.status.connection === 'connecting' ? 'Conectando…' : 'Tentar agora'}
      </button>
    </div>
  )
}
