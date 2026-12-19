import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  Check,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  ShieldCheck,
  Smartphone,
  Sun,
  SunMoon,
  UserPlus,
  X,
} from 'lucide-react'
import { useApp, useIsMobile, useNow, useStore } from '../state/hooks'
import { errText, meOf } from '../state/store'
import { relativeTime, syncTime } from '../lib/time'
import { deviceWord } from '../lib/words'
import type { BiometricStatus, DeviceSummary, PersonInfo } from '../lib/types'
import type { Theme } from '../lib/settings'
import { Avatar, Spinner, Toggle } from './ui'

function Section(props: { title: string; children: ReactNode; id?: string }) {
  return (
    <section className="settings-section" id={props.id}>
      <h3>{props.title}</h3>
      <div className="settings-card">{props.children}</div>
    </section>
  )
}

function Row(props: { label: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-label">{props.label}</div>
        {props.desc && <div className="settings-row-desc">{props.desc}</div>}
      </div>
      {props.children && <div className="settings-row-control">{props.children}</div>}
    </div>
  )
}

/** Nome com botão de editar no lugar. */
function InlineName(props: { value: string; onSave: (v: string) => Promise<void>; disabled?: boolean; label: string }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(props.value)
  const [busy, setBusy] = useState(false)
  const store = useStore()
  useEffect(() => {
    if (!editing) setValue(props.value)
  }, [props.value, editing])
  if (!editing) {
    return (
      <span className="inline-name">
        <span>{props.value}</span>
        {!props.disabled && (
          <button type="button" className="icon-btn small" onClick={() => setEditing(true)} aria-label={props.label} title={props.label}>
            <Pencil size={14} />
          </button>
        )}
      </span>
    )
  }
  const save = async () => {
    if (!value.trim()) return
    setBusy(true)
    try {
      await props.onSave(value.trim())
      setEditing(false)
    } catch (err) {
      store.toast(errText(err), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="inline-name editing">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={40}
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save()
          if (e.key === 'Escape') setEditing(false)
        }}
      />
      <button type="button" className="icon-btn small" onClick={save} disabled={busy} aria-label="Salvar">
        {busy ? <Spinner size={14} /> : <Check size={14} />}
      </button>
      <button type="button" className="icon-btn small" onClick={() => setEditing(false)} aria-label="Cancelar">
        <X size={14} />
      </button>
    </span>
  )
}

export function SettingsView() {
  const app = useApp()
  const store = useStore()
  const mobile = useIsMobile()
  const now = useNow()
  const me = meOf(app)
  const isHub = app.info?.role === 'hub'
  const [autostart, setAutostart] = useState<boolean | null>(null)

  useEffect(() => {
    if (!isHub || !store.bridge.autostart.supported()) return
    store.bridge.autostart
      .isEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(null))
  }, [isHub, store])

  const leave = () =>
    store.confirm(
      isHub
        ? {
            title: 'Desfazer o grupo neste computador?',
            body: 'Este computador deixa de guardar o grupo e apaga daqui todas as notas compartilhadas, pessoas e aparelhos. Os celulares ficam com a última cópia, só para leitura, até entrarem num grupo novo. Não dá para desfazer.',
            confirmLabel: 'Desfazer grupo',
            danger: true,
            onConfirm: () => store.leaveGroup(),
          }
        : {
            title: 'Sair do grupo?',
            body: `As notas compartilhadas serão apagadas deste ${deviceWord(app.platform)} (continuam nos outros). Para voltar, vai precisar de um convite novo.`,
            confirmLabel: 'Sair do grupo',
            danger: true,
            onConfirm: () => store.leaveGroup(),
          },
    )

  const theme = app.settings.theme
  const themeBtn = (value: Theme, icon: ReactNode, label: string) => (
    <button
      type="button"
      className={`seg ${theme === value ? 'active' : ''}`}
      onClick={() => store.updateSettings({ theme: value })}
      aria-pressed={theme === value}
    >
      {icon} {label}
    </button>
  )

  return (
    <section className="settings">
      <header className="pane-header">
        <button type="button" className="icon-btn" onClick={() => (mobile ? store.back() : store.closeSettings())} aria-label="Voltar">
          {mobile ? <ArrowLeft size={20} /> : <X size={20} />}
        </button>
        <div className="pane-title">
          <h2>Ajustes</h2>
          <p className="pane-sub">{app.info?.group?.name}</p>
        </div>
      </header>
      <div className="settings-scroll">
        <Section title="Você">
          <Row label="Seu nome" desc={isHub ? undefined : 'Para mudar, este celular precisa estar conectado ao computador.'}>
            <InlineName value={me.name} label="Mudar seu nome" onSave={(v) => store.setMyName(v)} />
          </Row>
          <Row label={isHub ? 'Este computador' : `Este ${deviceWord(app.platform)}`} desc={isHub ? 'Guarda as notas do grupo' : 'Membro do grupo'}>
            <span className="muted">{app.info?.me?.name}</span>
          </Row>
        </Section>

        <Section title="Pessoas e aparelhos">
          {app.people.map((p) => (
            <PersonBlock key={p.id} p={p} isHub={isHub} now={now} />
          ))}
          {isHub && (
            <div className="settings-row">
              <button type="button" className="btn" onClick={() => store.openDialog({ kind: 'invite' })}>
                <UserPlus size={16} /> Convidar alguém
              </button>
            </div>
          )}
        </Section>

        <Section title="Sincronização">
          {isHub ? (
            <>
              {store.bridge.autostart.supported() && (
                <Row
                  label="Iniciar com o Windows"
                  desc="Recomendado: o computador precisa estar ligado para os celulares sincronizarem. Ao fechar a janela, o app continua perto do relógio."
                >
                  <Toggle
                    label="Iniciar com o Windows"
                    checked={autostart === true}
                    disabled={autostart === null}
                    onChange={async (v) => {
                      try {
                        await store.bridge.autostart.set(v)
                        setAutostart(v)
                      } catch (err) {
                        store.toast(errText(err), 'error')
                      }
                    }}
                  />
                </Row>
              )}
              <Row label="Aparelhos conectados agora">
                <span className="muted">{app.status.onlineDevices.length}</span>
              </Row>
            </>
          ) : (
            <>
              <Row
                label="Permitir editar sem conexão"
                desc={
                  app.settings.offlineEditing
                    ? 'Ligado: dá para editar sem conexão; quando voltar, tudo é juntado automaticamente, sem perder o que cada um escreveu.'
                    : 'Desligado: sem conexão com o computador, este celular fica só para leitura, mostrando a última atualização.'
                }
              >
                <Toggle
                  label="Permitir editar sem conexão"
                  checked={app.settings.offlineEditing}
                  onChange={(v) => store.updateSettings({ offlineEditing: v })}
                />
              </Row>
              <Row label="Última sincronização">
                <span className="muted">{app.status.lastSyncAt ? syncTime(app.status.lastSyncAt) : 'ainda não'}</span>
              </Row>
              <Row label="Alterações esperando envio">
                <span className="muted">{app.status.pending}</span>
              </Row>
              {app.status.lastError && app.status.connection !== 'connected' && (
                <Row label="Último problema">
                  <span className="muted">{app.status.lastError}</span>
                </Row>
              )}
            </>
          )}
        </Section>

        <Section title="Aparência">
          <Row label="Tema">
            <div className="segmented">
              {themeBtn('system', <SunMoon size={15} />, 'Sistema')}
              {themeBtn('light', <Sun size={15} />, 'Claro')}
              {themeBtn('dark', <Moon size={15} />, 'Escuro')}
            </div>
          </Row>
        </Section>

        <LockSection />

        <Section title="Segurança e privacidade">
          <ul className="security-list">
            <li>
              <ShieldCheck size={16} /> Sem servidor e sem conta: as notas ficam só nos aparelhos de vocês.
            </li>
            <li>
              <ShieldCheck size={16} /> A conexão entre os aparelhos é criptografada de ponta a ponta (QUIC com TLS 1.3).
              Quando a ligação direta não é possível, um relay público só repassa dados que ele não consegue ler.
            </li>
            <li>
              <ShieldCheck size={16} /> Só aparelhos pareados por convite conseguem se conectar. Cada convite vale 15
              minutos e funciona uma vez.
            </li>
            <li>
              <ShieldCheck size={16} /> O app não abre portas no roteador nem aceita conexões de quem não é do grupo.
            </li>
            <li>
              <ShieldCheck size={16} /> Perdeu um celular? Remova o aparelho aqui: ele para de sincronizar e apaga as notas
              compartilhadas na próxima vez que se conectar.
            </li>
            <li>
              <ShieldCheck size={16} /> O bloqueio do app (opcional) pede senha, ou a digital no celular, para abrir. Ele
              tranca a entrada, mas não criptografa as notas guardadas neste {deviceWord(app.platform)}.
            </li>
          </ul>
        </Section>

        <Section title="Grupo">
          <Row
            label={isHub ? 'Desfazer o grupo' : 'Sair do grupo'}
            desc={isHub ? 'Apaga o grupo deste computador.' : `Apaga as notas compartilhadas deste ${deviceWord(app.platform)}.`}
          >
            <button type="button" className="btn danger-outline" onClick={leave}>
              <LogOut size={16} /> {isHub ? 'Desfazer' : 'Sair'}
            </button>
          </Row>
        </Section>

        <p className="about">
          Nosso Bloco {app.info?.appVersion} · feito com Tauri, iroh, Yjs e TipTap (código aberto)
          {store.bridge.kind === 'mock' ? ' · modo de demonstração' : ''}
        </p>
      </div>
    </section>
  )
}

/** Ajustes → Bloqueio do app: senha para abrir e, no celular com digital cadastrada, a digital. */
function LockSection() {
  const app = useApp()
  const store = useStore()
  const { lock } = app
  const [bio, setBio] = useState<BiometricStatus | null>(null)
  const [bioBusy, setBioBusy] = useState(false)
  const word = deviceWord(app.platform)

  useEffect(() => {
    let alive = true
    store.bridge.biometric.status().then(
      (s) => alive && setBio(s),
      () => alive && setBio(null),
    )
    return () => {
      alive = false
    }
  }, [store])

  const setDigital = async (on: boolean) => {
    setBioBusy(true)
    try {
      const ok = await store.setBiometricUnlock(on)
      if (on && ok) store.toast('Pronto: dá para entrar com a digital.', 'success')
      if (on && !ok) store.toast('A digital não foi confirmada; a entrada pela digital continua desligada.', 'error')
    } finally {
      setBioBusy(false)
    }
  }

  return (
    <Section title="Bloqueio do app" id="lock">
      <Row
        label="Pedir senha para abrir"
        desc={
          lock.enabled
            ? 'Ligado: o app tranca ao abrir e sempre que sai da tela.'
            : 'O app pede uma senha ao abrir e sempre que volta para a tela.'
        }
      >
        <Toggle
          label="Pedir senha para abrir"
          checked={lock.enabled}
          onChange={(v) => store.openDialog({ kind: v ? 'lockSetup' : 'lockOff' })}
        />
      </Row>
      {lock.enabled && (
        <Row label="Senha">
          <button type="button" className="btn" onClick={() => store.openDialog({ kind: 'lockChange' })}>
            <KeyRound size={16} /> Mudar a senha
          </button>
        </Row>
      )}
      {lock.enabled && bio && bio.reason !== 'unsupported' && (
        <Row
          label="Entrar com a digital"
          desc={
            bio.available
              ? `Usa a digital cadastrada neste ${word}. A senha continua valendo.`
              : 'Cadastre uma digital nas configurações do Android para usar aqui.'
          }
        >
          <Toggle
            label="Entrar com a digital"
            checked={lock.biometric}
            disabled={bioBusy || (!bio.available && !lock.biometric)}
            onChange={(v) => void setDigital(v)}
          />
        </Row>
      )}
    </Section>
  )
}

function PersonBlock({ p, isHub, now }: { p: PersonInfo; isHub: boolean; now: number }) {
  const app = useApp()
  const store = useStore()
  const isMe = p.id === app.info?.me?.personId
  return (
    <div className="person">
      <div className="person-head">
        <Avatar id={p.id} name={p.name} size={30} />
        <InlineName
          value={isMe ? `${p.name} (você)` : p.name}
          label="Renomear pessoa"
          disabled={!isHub || isMe}
          onSave={(v) => store.bridge.renamePerson(p.id, v)}
        />
      </div>
      <ul className="devices">
        {p.devices.map((d) => (
          <DeviceRow key={d.id} d={d} isHub={isHub} now={now} self={d.id === app.info?.deviceId} />
        ))}
        {p.devices.length === 0 && <li className="muted small">Nenhum aparelho.</li>}
      </ul>
    </div>
  )
}

function DeviceRow({ d, isHub, now, self }: { d: DeviceSummary; isHub: boolean; now: number; self: boolean }) {
  const app = useApp()
  const store = useStore()
  const status = d.isHub ? 'guarda as notas' : d.online ? 'conectado agora' : d.lastSeen ? `visto ${relativeTime(d.lastSeen, now)}` : 'nunca conectou'
  return (
    <li className="device">
      {d.isHub ? <Monitor size={16} /> : <Smartphone size={16} />}
      <InlineName value={d.name} label="Renomear aparelho" disabled={!isHub} onSave={(v) => store.bridge.renameDevice(d.id, v)} />
      {self && <span className="tag">este {deviceWord(app.platform)}</span>}
      <span className={`device-status ${d.online || d.isHub ? 'on' : ''}`}>
        <span className="dot" /> {status}
      </span>
      {isHub && !d.isHub && (
        <button
          type="button"
          className="btn small danger-outline"
          onClick={() =>
            store.confirm({
              title: `Remover "${d.name}"?`,
              body: 'O aparelho deixa de sincronizar na hora e apaga as notas compartilhadas assim que se conectar de novo. Para voltar, vai precisar de um convite novo.',
              confirmLabel: 'Remover aparelho',
              danger: true,
              onConfirm: () => store.bridge.revokeDevice(d.id),
            })
          }
        >
          Remover
        </button>
      )}
    </li>
  )
}
