import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { CircleCheck, Copy, RefreshCw, ShieldCheck } from 'lucide-react'
import { useApp, useNow, useStore } from '../state/hooks'
import { errText, meOf } from '../state/store'
import type { DeviceInfo, InviteInfo, InvitePerson } from '../lib/types'
import { Field, Modal, Spinner } from './ui'

export function InviteDialog() {
  const app = useApp()
  const store = useStore()
  const me = meOf(app)
  const now = useNow(1000)
  const [who, setWho] = useState<string>('new')
  const [newName, setNewName] = useState('')
  const [invite, setInvite] = useState<InviteInfo | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [joined, setJoined] = useState<DeviceInfo | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => store.onDeviceJoined((d) => setJoined(d)), [store])

  useEffect(() => {
    if (!invite) return
    let alive = true
    QRCode.toDataURL(invite.code, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
      color: { dark: '#22201c', light: '#ffffff' },
    })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null))
    return () => {
      alive = false
    }
  }, [invite])

  const generate = async () => {
    if (who === 'new' && !newName.trim()) {
      setError('Digite o nome da pessoa.')
      return
    }
    const person: InvitePerson = who === 'new' ? { kind: 'new', value: newName.trim() } : { kind: 'existing', value: who }
    setBusy(true)
    setError(null)
    setQr(null)
    try {
      setInvite(await store.bridge.createInvite(person))
      setJoined(null)
    } catch (err) {
      setError(errText(err))
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!invite) return
    try {
      await navigator.clipboard.writeText(invite.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      store.toast('Não foi possível copiar. Selecione o código e copie manualmente.', 'error')
    }
  }

  const left = invite ? Math.max(0, invite.expiresAt - now) : 0
  const expired = invite !== null && left === 0
  const mmss = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`

  return (
    <Modal title="Convidar alguém" onClose={() => store.closeDialog()} wide={invite !== null}>
      {joined ? (
        <div className="invite-done">
          <CircleCheck size={44} />
          <h3>
            {joined.name} entrou no grupo!
          </h3>
          <p className="muted">
            Agora {joined.personName === me.name ? 'você tem' : `${joined.personName} tem`} as notas compartilhadas nesse
            aparelho.
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={() => { setInvite(null); setJoined(null) }}>
              Convidar outro
            </button>
            <button type="button" className="btn primary" onClick={() => store.closeDialog()}>
              Concluir
            </button>
          </div>
        </div>
      ) : invite === null ? (
        <div className="form">
          <div className="field">
            <span className="field-label">Para quem é o convite?</span>
            <div className="radio-list">
              <label className={`radio-card ${who === 'new' ? 'selected' : ''}`}>
                <input type="radio" name="who" checked={who === 'new'} onChange={() => setWho('new')} />
                <span>
                  <strong>Pessoa nova</strong>
                  <small>Alguém que ainda não está no grupo.</small>
                </span>
              </label>
              {who === 'new' && (
                <Field label="Nome da pessoa">
                  <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40} placeholder="Ex.: Ana" autoFocus />
                </Field>
              )}
              {app.people.map((p) => (
                <label key={p.id} className={`radio-card ${who === p.id ? 'selected' : ''}`}>
                  <input type="radio" name="who" checked={who === p.id} onChange={() => setWho(p.id)} />
                  <span>
                    <strong>{p.id === me.id ? `${p.name} (você)` : p.name}</strong>
                    <small>Mais um aparelho dessa pessoa ({p.devices.length} hoje).</small>
                  </span>
                </label>
              ))}
            </div>
          </div>
          {error && <p className="form-error">{error}</p>}
          <div className="row end">
            <button type="button" className="btn" onClick={() => store.closeDialog()}>
              Cancelar
            </button>
            <button type="button" className="btn primary" onClick={generate} disabled={busy}>
              {busy && <Spinner />} Gerar convite
            </button>
          </div>
        </div>
      ) : (
        <div className="invite">
          <div className={`qr ${expired ? 'expired' : ''}`}>
            {qr ? <img src={qr} alt="QR code do convite" /> : <Spinner size={28} />}
            {expired && <span className="qr-expired">Expirou</span>}
          </div>
          <div className="invite-info">
            <h3>Convite para {invite.personName}</h3>
            <ol className="steps">
              <li>Instale o Nosso Bloco no celular (arquivo .apk).</li>
              <li>Abra o app e toque em <strong>Ler QR code</strong>.</li>
              <li>Aponte a câmera para esta tela.</li>
            </ol>
            <p className="muted small">Sem câmera? Copie o código e mande para o celular (por exemplo, numa conversa sua).</p>
            <div className="code-box">
              <code>{invite.code}</code>
              <button type="button" className="btn small" onClick={copy} disabled={expired}>
                {copied ? <CircleCheck size={14} /> : <Copy size={14} />} {copied ? 'Copiado' : 'Copiar'}
              </button>
            </div>
            <p className={`expires ${expired ? 'danger' : ''}`}>
              {expired ? 'Este convite expirou.' : `Vale por mais ${mmss} e só funciona uma vez.`}
            </p>
            <p className="muted small">
              <ShieldCheck size={13} /> Quem tiver o código pode entrar no grupo enquanto ele valer. Não poste em lugar público.
            </p>
            <div className="row">
              <button type="button" className="btn" onClick={generate} disabled={busy}>
                <RefreshCw size={14} /> Gerar outro
              </button>
              <span className="waiting">
                {!expired && (
                  <>
                    <Spinner size={14} /> Esperando o aparelho…
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
