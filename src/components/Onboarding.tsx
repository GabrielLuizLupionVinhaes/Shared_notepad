import { useState, type FormEvent } from 'react'
import { ArrowLeft, Camera, Monitor, ShieldCheck, Smartphone, Users } from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import { errText } from '../state/store'
import { Field, Spinner } from './ui'
import { Logo } from './Logo'

type Mode = 'choose' | 'create' | 'join'

export function Onboarding() {
  const store = useStore()
  const app = useApp()
  const isPhone = app.platform === 'android' || app.platform === 'ios'
  const [mode, setMode] = useState<Mode>(isPhone ? 'join' : 'choose')

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <div className="onboarding-brand">
          <Logo size={44} />
          <div>
            <h1>Nosso Bloco</h1>
            <p>Notas compartilhadas só entre os aparelhos de vocês.</p>
          </div>
        </div>

        {mode === 'choose' && (
          <div className="choices">
            <button type="button" className="choice" onClick={() => setMode('create')}>
              <Monitor size={22} />
              <span>
                <strong>Criar um grupo neste computador</strong>
                <small>Este computador guarda tudo e mantém os celulares em dia.</small>
              </span>
            </button>
            <button type="button" className="choice" onClick={() => setMode('join')}>
              <Users size={22} />
              <span>
                <strong>Entrar em um grupo que já existe</strong>
                <small>Use o convite que aparece no computador.</small>
              </span>
            </button>
          </div>
        )}

        {mode === 'create' && <CreateForm onBack={() => setMode('choose')} />}
        {mode === 'join' && (
          <JoinForm onBack={isPhone ? undefined : () => setMode('choose')} isPhone={isPhone} />
        )}

        <p className="onboarding-foot">
          <ShieldCheck size={15} />
          Sem servidor e sem conta: a conexão entre os aparelhos é criptografada de ponta a ponta.
        </p>
      </div>
      {app.info === null && <Spinner />}
      {store.bridge.kind === 'mock' && <p className="mock-note">Modo de demonstração (navegador)</p>}
    </div>
  )
}

function CreateForm({ onBack }: { onBack: () => void }) {
  const store = useStore()
  const [person, setPerson] = useState('')
  const [group, setGroup] = useState('Nossa casa')
  const [device, setDevice] = useState('Computador')
  const canAutostart = store.bridge.autostart.supported()
  const [autostart, setAutostart] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!person.trim()) {
      setError('Digite o seu nome.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await store.createGroup(group, person, device)
      if (canAutostart && autostart) await store.bridge.autostart.set(true).catch(() => {})
    } catch (err) {
      setError(errText(err))
      setBusy(false)
    }
  }

  return (
    <form className="onboarding-form" onSubmit={submit}>
      <button type="button" className="link-btn back" onClick={onBack}>
        <ArrowLeft size={16} /> Voltar
      </button>
      <h2>Criar grupo</h2>
      <Field label="Seu nome">
        <input value={person} onChange={(e) => setPerson(e.target.value)} maxLength={40} placeholder="Ex.: Lucas" data-autofocus autoFocus />
      </Field>
      <Field label="Nome do grupo">
        <input value={group} onChange={(e) => setGroup(e.target.value)} maxLength={40} />
      </Field>
      <Field label="Nome deste computador" hint="Aparece para os outros na lista de aparelhos.">
        <input value={device} onChange={(e) => setDevice(e.target.value)} maxLength={40} />
      </Field>
      {canAutostart && (
        <label className="check">
          <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
          Abrir o Nosso Bloco quando o Windows iniciar (recomendado)
        </label>
      )}
      {error && <p className="form-error">{error}</p>}
      <button type="submit" className="btn primary block" disabled={busy}>
        {busy ? <Spinner /> : null} Criar grupo
      </button>
      <p className="form-note">
        Deixe o app aberto (pode ficar minimizado perto do relógio) para os celulares sincronizarem. Com o computador
        desligado, os celulares continuam mostrando as notas, só que em modo leitura.
      </p>
    </form>
  )
}

function JoinForm({ onBack, isPhone }: { onBack?: () => void; isPhone: boolean }) {
  const store = useStore()
  const [code, setCode] = useState('')
  const [device, setDevice] = useState(isPhone ? 'Meu celular' : 'Computador')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const join = async (value: string) => {
    if (!value.trim()) {
      setError('Leia o QR code ou cole o código do convite.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await store.joinGroup(value.trim(), device)
    } catch (err) {
      setError(errText(err))
      setBusy(false)
    }
  }

  const scan = async () => {
    setError(null)
    try {
      const value = await store.scanQr()
      if (value) {
        setCode(value)
        await join(value)
      }
    } catch (err) {
      setError(errText(err))
    }
  }

  return (
    <form
      className="onboarding-form"
      onSubmit={(e) => {
        e.preventDefault()
        void join(code)
      }}
    >
      {onBack && (
        <button type="button" className="link-btn back" onClick={onBack}>
          <ArrowLeft size={16} /> Voltar
        </button>
      )}
      <h2>Entrar no grupo</h2>
      <ol className="steps">
        <li>No computador, clique em <strong>Convidar alguém</strong>.</li>
        <li>{isPhone ? 'Toque em "Ler QR code" e aponte para a tela do computador.' : 'Cole aqui o código do convite.'}</li>
      </ol>
      <Field label={isPhone ? 'Nome deste celular' : 'Nome deste computador'}>
        <input value={device} onChange={(e) => setDevice(e.target.value)} maxLength={40} />
      </Field>
      {store.bridge.canScanQr() && (
        <button type="button" className="btn primary block" onClick={scan} disabled={busy}>
          <Camera size={18} /> Ler QR code
        </button>
      )}
      <Field label={store.bridge.canScanQr() ? 'Ou cole o código' : 'Código do convite'}>
        <textarea
          value={code}
          onChange={(e) => setCode(e.target.value)}
          rows={3}
          placeholder="NB1-…"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </Field>
      {error && <p className="form-error">{error}</p>}
      <button type="submit" className={`btn block ${store.bridge.canScanQr() ? '' : 'primary'}`} disabled={busy}>
        {busy ? <Spinner /> : <Smartphone size={18} />} Entrar
      </button>
      <p className="form-note">O convite vale por 15 minutos e só funciona uma vez.</p>
    </form>
  )
}
