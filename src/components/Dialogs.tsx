import { useState, type FormEvent, type ReactNode } from 'react'
import { Brush, Check, ChevronDown, FileText, ListChecks, Lock, Monitor, Plus, Trash2, Users, UserCheck } from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import {
  canEditIn,
  canManage,
  canShare,
  defaultShared,
  defaultTarget,
  errText,
  isReadOnlyOffline,
  noteTargets,
  shareLabel,
  whoSees,
  meOf,
  type AppStore,
  type Dialog,
  type Sharing,
} from '../state/store'
import {
  NOTEBOOK_COLORS,
  isSharedNotebook,
  notebookDocId,
  parseNoteDocId,
  type NoteKind,
  type NotebookColor,
  type NotebookMeta,
} from '../lib/model'
import { NOTE_COLOR_LABEL } from '../lib/colors'
import type { Platform } from '../lib/types'
import { MIN_PASSWORD, passwordLength } from '../lib/lock'
import { deviceWord, onlyHere, waitText } from '../lib/words'
import { InviteDialog } from './InviteDialog'
import { Field, Modal, Spinner } from './ui'

export function DialogHost() {
  const app = useApp()
  const d = app.dialog
  if (!d) return null
  switch (d.kind) {
    case 'notebook':
      return <NotebookDialog key={d.docId ?? 'new'} docId={d.docId} />
    case 'newNote':
      return <NewNoteDialog />
    case 'invite':
      return <InviteDialog />
    case 'move':
      return <MoveDialog noteDocId={d.noteDocId} to={d.to} />
    case 'confirm':
      return <ConfirmDialog d={d} />
    case 'lockSetup':
      return <LockSetupDialog />
    case 'lockChange':
      return <LockChangeDialog />
    case 'lockOff':
      return <LockOffDialog />
  }
}

function sharingOf(nb: NotebookMeta | undefined): Sharing {
  if (!nb) return 'all'
  if (nb.local) return 'local'
  if (nb.sharedWith === 'all') return 'all'
  const others = (nb.sharedWith ?? []).filter((id) => id !== nb.createdBy)
  return others.length === 0 ? 'me' : others
}

/** Pede confirmação e apaga o bloco: o mesmo texto em todo lugar. */
function askDeleteNotebook(store: AppStore, nb: NotebookMeta, platform: Platform) {
  store.confirm({
    title: `Apagar o bloco "${nb.name}"?`,
    body: nb.local
      ? `O bloco e todas as notas dele serão apagados deste ${deviceWord(platform)}. Não dá para desfazer.`
      : 'O bloco e todas as notas dele serão apagados de todos os aparelhos do grupo. Não dá para desfazer.',
    confirmLabel: 'Apagar bloco',
    danger: true,
    onConfirm: () => store.deleteNotebook(nb.docId),
  })
}

type ShareMode = 'all' | 'some' | 'me' | 'local'

function NotebookDialog({ docId }: { docId: string | null }) {
  const app = useApp()
  const store = useStore()
  const nb = docId ? app.notebooks.find((b) => b.docId === docId) : undefined
  const me = meOf(app)
  const canShare = canEditIn(app, { local: false })
  const [name, setName] = useState(nb?.name ?? '')
  const [color, setColor] = useState<NotebookColor>(nb?.color ?? 'orange')
  const initial = sharingOf(nb)
  const [mode, setMode] = useState<ShareMode>(() => {
    // Sem conexão só dá para criar bloco "Só neste celular": já vem marcado.
    if (!nb && !canShare) return 'local'
    return Array.isArray(initial) ? 'some' : (initial as 'all' | 'me' | 'local')
  })
  // "Escolher pessoas" e "Só neste …" ficam em "Mais opções", que já abre aberto se uma delas está em uso.
  const [more, setMore] = useState(mode === 'some' || mode === 'local')
  const [chosen, setChosen] = useState<string[]>(Array.isArray(initial) ? initial : [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const owner = nb?.createdBy ?? me.id
  const others = app.people.filter((p) => p.id !== owner)
  const manage = nb ? canManage(app, nb) : true
  const hasMore = others.length > 0 || !nb

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('Dê um nome ao bloco.')
      return
    }
    if (mode === 'some' && chosen.length === 0) {
      setError('Escolha pelo menos uma pessoa, ou marque "Só eu".')
      return
    }
    const sharing: Sharing = mode === 'some' ? chosen : mode
    setBusy(true)
    setError(null)
    try {
      if (nb) {
        store.updateNotebook(nb.docId, { name, color, sharing: manage ? sharing : undefined })
        store.closeDialog()
      } else {
        const id = await store.createNotebook({ name, color, sharing })
        store.closeDialog()
        store.showView({ kind: 'notebook', id })
      }
    } catch (err) {
      setError(errText(err))
      setBusy(false)
    }
  }

  const option = (value: typeof mode, icon: ReactNode, title: string, desc: string, disabled = false) => (
    <label className={`radio-card ${mode === value ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}>
      <input
        type="radio"
        name="sharing"
        checked={mode === value}
        disabled={disabled}
        onChange={() => setMode(value)}
      />
      <span className="radio-icon">{icon}</span>
      <span>
        <strong>{title}</strong>
        <small>{desc}</small>
      </span>
    </label>
  )

  return (
    <Modal
      title={nb ? 'Editar bloco' : 'Novo bloco'}
      onClose={() => store.closeDialog()}
      footer={
        <>
          {nb && manage && (
            <button
              type="button"
              className="btn danger-outline footer-start"
              disabled={busy || !canEditIn(app, nb)}
              onClick={() => askDeleteNotebook(store, nb, app.platform)}
            >
              <Trash2 size={16} /> Apagar bloco
            </button>
          )}
          <button type="button" className="btn" onClick={() => store.closeDialog()}>
            Cancelar
          </button>
          <button type="submit" form="nb-form" className="btn primary" disabled={busy}>
            {busy && <Spinner />} {nb ? 'Salvar' : 'Criar bloco'}
          </button>
        </>
      }
    >
      <form id="nb-form" onSubmit={submit} className="form">
        <Field label="Nome">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Ex.: Casa, Viagem, Receitas" />
        </Field>
        <div className="field">
          <span className="field-label">Cor</span>
          <div className="swatches">
            {NOTEBOOK_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch nb-swatch c-${c} ${color === c ? 'selected' : ''}`}
                onClick={() => setColor(c)}
                aria-label={NOTE_COLOR_LABEL[c] ?? c}
                title={NOTE_COLOR_LABEL[c] ?? c}
              >
                {color === c && <Check size={14} />}
              </button>
            ))}
          </div>
        </div>
        {nb?.local ? (
          <p className="form-note">
            <Monitor size={14} /> Este bloco fica só neste {deviceWord(app.platform)} e não vai para os outros.
          </p>
        ) : (
          <div className="field">
            <span className="field-label">Quem vê este bloco</span>
            {!manage && <p className="form-note">Só quem criou o bloco pode mudar o compartilhamento.</p>}
            <div className="radio-list">
              {option('all', <Users size={18} />, 'Todos', 'Todo mundo do grupo vê e pode editar.', !manage || !canShare)}
              {option('me', <Lock size={18} />, 'Só eu', 'Ninguém mais vê.', !manage || !canShare)}
              {more &&
                others.length > 0 &&
                option('some', <UserCheck size={18} />, 'Escolher pessoas', 'Só as pessoas que você marcar.', !manage || !canShare)}
              {more && mode === 'some' && (
                <div className="people-picks">
                  {others.map((p) => (
                    <label key={p.id} className="check">
                      <input
                        type="checkbox"
                        checked={chosen.includes(p.id)}
                        disabled={!manage}
                        onChange={(e) =>
                          setChosen((c) => (e.target.checked ? [...c, p.id] : c.filter((x) => x !== p.id)))
                        }
                      />
                      {p.name}
                    </label>
                  ))}
                </div>
              )}
              {more &&
                !nb &&
                option('local', <Monitor size={18} />, onlyHere(app.platform), 'Não vai para nenhum outro aparelho.')}
            </div>
            {!more && hasMore && (
              <button type="button" className="link-btn more-toggle" onClick={() => setMore(true)}>
                <ChevronDown size={16} /> Mais opções
              </button>
            )}
            {!canShare && !nb && (
              <p className="form-note">Sem conexão com o computador: agora só dá para criar blocos "{onlyHere(app.platform)}".</p>
            )}
          </div>
        )}
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  )
}

/** "+ Nova nota": escolher entre nota e lista de tarefas, com o bloco já preenchido. */
function NewNoteDialog() {
  const app = useApp()
  const store = useStore()
  const offline = isReadOnlyOffline(app)
  const here = deviceWord(app.platform)
  const sharable = canShare(app)
  const [shared, setShared] = useState(() => defaultShared(app))
  const [dest, setDest] = useState(() => defaultTarget(app, defaultShared(app))?.docId ?? '')
  const [busy, setBusy] = useState(false)
  const targets = noteTargets(app, shared)
  const nb = targets.find((b) => b.docId === dest) ?? defaultTarget(app, shared)
  const newName = canEditIn(app, { local: false }) ? 'Minhas notas' : `Neste ${here}`

  const toggle = (on: boolean) => {
    setShared(on)
    setDest(defaultTarget(app, on)?.docId ?? '')
  }

  const create = async (template?: 'checklist', kind?: NoteKind) => {
    if (busy) return
    setBusy(true)
    const id = await store.createNoteAuto({ shared, nbDocId: nb?.docId, template, kind })
    if (id) store.closeDialog()
    else setBusy(false)
  }

  const hint = sharable
    ? whoSees(app, nb, shared)
    : offline
      ? `Sem conexão com o computador: a nota fica só neste ${here} e não vai para os outros.`
      : 'Ainda não há bloco compartilhado: esta nota fica só com você.'

  return (
    <Modal title="Nova nota" onClose={() => store.closeDialog()} narrow>
      <label className={`newnote-share ${sharable ? '' : 'disabled'}`}>
        <input type="checkbox" checked={shared} disabled={!sharable || busy} onChange={(e) => toggle(e.target.checked)} />
        <span className="newnote-share-text">
          <strong>{shareLabel(app)}</strong>
          <small>{hint}</small>
        </span>
      </label>
      <div className="newnote-dest">
        {targets.length > 1 && nb ? (
          <>
            <label htmlFor="newnote-nb">No bloco</label>
            <span className={`nb-dot c-${nb.color}`} aria-hidden="true" />
            <select id="newnote-nb" value={nb.docId} onChange={(e) => setDest(e.target.value)} disabled={busy}>
              {targets.map((b) => (
                <option key={b.docId} value={b.docId}>
                  {b.local ? `${b.name} (só neste ${here})` : b.name}
                </option>
              ))}
            </select>
          </>
        ) : nb ? (
          <>
            <span className="newnote-dest-label">No bloco</span>
            <span className={`nb-dot c-${nb.color}`} aria-hidden="true" />
            <span className="newnote-dest-name">{nb.name}</span>
          </>
        ) : (
          <span className="newnote-dest-new">
            <Plus size={14} /> Vai para um bloco novo: "{newName}"
          </span>
        )}
      </div>
      <div className="newnote-choices">
        <button type="button" className="newnote-choice" data-autofocus disabled={busy} onClick={() => create()}>
          <FileText size={26} strokeWidth={1.75} />
          Nota
        </button>
        <button type="button" className="newnote-choice" disabled={busy} onClick={() => create('checklist')}>
          <ListChecks size={26} strokeWidth={1.75} />
          Lista de tarefas
        </button>
        <button type="button" className="newnote-choice" disabled={busy} onClick={() => create(undefined, 'drawing')}>
          <Brush size={26} strokeWidth={1.75} />
          Desenho
        </button>
      </div>
    </Modal>
  )
}

function MoveDialog({ noteDocId, to }: { noteDocId: string; to?: 'shared' | 'personal' }) {
  const app = useApp()
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const src = parseNoteDocId(noteDocId)
  const currentNb = src ? notebookDocId(src.notebookId, src.local) : ''
  const targets = app.notebooks.filter(
    (b) => b.docId !== currentNb && canEditIn(app, b) && (to === undefined || isSharedNotebook(b) === (to === 'shared')),
  )
  const title = to === 'shared' ? 'Compartilhar a nota' : to === 'personal' ? 'Deixar só para você' : 'Mover para outro bloco'
  const offerNew = to === 'personal' && targets.length === 0 && canEditIn(app, { local: false })

  const run = async (target: () => Promise<string>) => {
    setBusy(true)
    try {
      await store.moveNote(noteDocId, await target())
      store.closeDialog()
    } catch (err) {
      store.toast(errText(err), 'error')
      setBusy(false)
    }
  }

  const empty =
    to === 'shared'
      ? isReadOnlyOffline(app)
        ? 'Sem conexão com o computador: dá para compartilhar quando conectar de novo.'
        : 'Ainda não há bloco compartilhado. Crie um em "Novo bloco".'
      : 'Não há outro bloco disponível. Crie um bloco novo primeiro.'

  return (
    <Modal title={title} onClose={() => store.closeDialog()}>
      {to && (
        <p className="form-note">
          {to === 'shared' ? (
            <>
              <Users size={14} /> Escolha o bloco compartilhado. Quem tem acesso a ele passa a ver a nota.
            </>
          ) : (
            <>
              <Lock size={14} /> Só você vai ver esta nota. Escolha o seu bloco:
            </>
          )}
        </p>
      )}
      {targets.length === 0 && !offerNew ? (
        <p className="muted">{empty}</p>
      ) : (
        <div className="pick-list">
          {targets.map((b) => (
            <button key={b.docId} type="button" className="pick" disabled={busy} onClick={() => run(async () => b.docId)}>
              <span className={`nb-dot c-${b.color}`} />
              <span>{b.name}</span>
              {b.local && <small className="muted">só neste {deviceWord(app.platform)}</small>}
            </button>
          ))}
          {offerNew && (
            <button type="button" className="pick" disabled={busy} onClick={() => run(() => store.ensurePersonalNotebook())}>
              <Plus size={16} />
              <span>Minhas notas</span>
              <small className="muted">bloco novo</small>
            </button>
          )}
        </div>
      )}
      {!to && <p className="form-note">Quem tem acesso ao bloco de destino passa a ver a nota.</p>}
    </Modal>
  )
}

function ConfirmDialog({ d }: { d: Extract<Dialog, { kind: 'confirm' }> }) {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title={d.title}
      onClose={() => store.closeDialog()}
      footer={
        <>
          <button type="button" className="btn" onClick={() => store.closeDialog()} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            data-autofocus
            className={`btn ${d.danger ? 'danger' : 'primary'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await d.onConfirm()
                store.closeDialog()
              } catch (err) {
                store.toast(errText(err), 'error')
                setBusy(false)
              }
            }}
          >
            {busy && <Spinner />} {d.confirmLabel}
          </button>
        </>
      }
    >
      <p>{d.body}</p>
    </Modal>
  )
}

// ------------------------------------------------------------ bloqueio do app

/** Campo de senha dos diálogos do bloqueio (o navegador não oferece preencher nem guardar). */
function PasswordField(props: {
  label: string
  value: string
  onChange: (v: string) => void
  hint?: ReactNode
  numeric?: boolean
}) {
  return (
    <Field label={props.label} hint={props.hint}>
      <input
        type="password"
        aria-label={props.label}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete="off"
        inputMode={props.numeric ? 'numeric' : undefined}
      />
    </Field>
  )
}

const PASSWORD_HINT = `Pelo menos ${MIN_PASSWORD} caracteres. Pode ser só números.`

function newPasswordError(pw: string, again: string): string | null {
  if (passwordLength(pw) < MIN_PASSWORD) return `A senha precisa de pelo menos ${MIN_PASSWORD} caracteres.`
  if (pw !== again) return 'As duas senhas não são iguais.'
  return null
}

/** Texto para quando a senha atual (ou a digital) não confirmou. */
function proofError(r: 'wrong' | 'wait', byDigital: boolean, store: AppStore): string {
  if (r === 'wait') return `Muitas tentativas erradas. Espere ${waitText(store.lockWaitLeft())} e tente de novo.`
  return byDigital ? 'A digital não foi confirmada.' : 'Senha atual errada.'
}

function LockSetupDialog() {
  const app = useApp()
  const store = useStore()
  const [pw, setPw] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const bad = newPasswordError(pw, again)
    if (bad) {
      setError(bad)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await store.enableLock(pw)
      store.closeDialog()
      const bio = await store.bridge.biometric.status().catch(() => null)
      store.toast(
        bio?.available
          ? 'Bloqueio ligado. Se quiser, ligue também "Entrar com a digital".'
          : 'Bloqueio ligado. O app vai pedir a senha ao abrir.',
        'success',
      )
    } catch (err) {
      setError(errText(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Criar a senha do app"
      narrow
      onClose={() => store.closeDialog()}
      footer={
        <>
          <button type="button" className="btn" onClick={() => store.closeDialog()}>
            Cancelar
          </button>
          <button type="submit" form="lock-setup" className="btn primary" disabled={busy}>
            {busy && <Spinner />} Ligar o bloqueio
          </button>
        </>
      }
    >
      <form id="lock-setup" className="form" onSubmit={submit} noValidate>
        <PasswordField label="Senha" value={pw} onChange={setPw} hint={PASSWORD_HINT} />
        <PasswordField label="Repita a senha" value={again} onChange={setAgain} />
        {error && <p className="form-error">{error}</p>}
        <p className="form-note">
          <Lock size={14} /> O app vai pedir esta senha ao abrir e sempre que voltar para a tela. Ela tranca a entrada do
          app, mas não criptografa as notas guardadas neste {deviceWord(app.platform)}.
        </p>
      </form>
    </Modal>
  )
}

function LockChangeDialog() {
  const app = useApp()
  const store = useStore()
  const digital = app.lock.biometric
  const [current, setCurrent] = useState('')
  const [pw, setPw] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const byDigital = digital && !current

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!current && !digital) {
      setError('Digite a senha atual.')
      return
    }
    const bad = newPasswordError(pw, again)
    if (bad) {
      setError(bad)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await store.changeLockPassword(pw, byDigital ? 'biometric' : { password: current })
      if (r === 'ok') {
        store.closeDialog()
        store.toast('Senha trocada.', 'success')
        return
      }
      setError(proofError(r, byDigital, store))
      if (r === 'wrong') setCurrent('')
    } catch (err) {
      setError(errText(err))
    }
    setBusy(false)
  }

  return (
    <Modal
      title="Mudar a senha"
      narrow
      onClose={() => store.closeDialog()}
      footer={
        <>
          <button type="button" className="btn" onClick={() => store.closeDialog()}>
            Cancelar
          </button>
          <button type="submit" form="lock-change" className="btn primary" disabled={busy}>
            {busy && <Spinner />} {byDigital ? 'Salvar com a digital' : 'Salvar senha'}
          </button>
        </>
      }
    >
      <form id="lock-change" className="form" onSubmit={submit} noValidate>
        <PasswordField
          label="Senha atual"
          value={current}
          onChange={setCurrent}
          numeric={app.lock.numeric}
          hint={digital ? 'Ou deixe em branco e confirme com a digital.' : undefined}
        />
        <PasswordField label="Nova senha" value={pw} onChange={setPw} hint={PASSWORD_HINT} />
        <PasswordField label="Repita a nova senha" value={again} onChange={setAgain} />
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  )
}

function LockOffDialog() {
  const app = useApp()
  const store = useStore()
  const digital = app.lock.biometric
  const [current, setCurrent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const byDigital = digital && !current

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!current && !digital) {
      setError('Digite a senha atual.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await store.disableLock(byDigital ? 'biometric' : { password: current })
      if (r === 'ok') {
        store.closeDialog()
        store.toast('Bloqueio desligado. O app abre sem pedir senha.', 'success')
        return
      }
      setError(proofError(r, byDigital, store))
      if (r === 'wrong') setCurrent('')
    } catch (err) {
      setError(errText(err))
    }
    setBusy(false)
  }

  return (
    <Modal
      title="Desligar o bloqueio?"
      narrow
      onClose={() => store.closeDialog()}
      footer={
        <>
          <button type="button" className="btn" onClick={() => store.closeDialog()}>
            Cancelar
          </button>
          <button type="submit" form="lock-off" className="btn danger" disabled={busy}>
            {busy && <Spinner />} {byDigital ? 'Desligar com a digital' : 'Desligar'}
          </button>
        </>
      }
    >
      <form id="lock-off" className="form" onSubmit={submit} noValidate>
        <p>O app vai abrir sem pedir senha. Para confirmar, digite a senha atual.</p>
        <PasswordField
          label="Senha atual"
          value={current}
          onChange={setCurrent}
          numeric={app.lock.numeric}
          hint={digital ? 'Ou deixe em branco e confirme com a digital.' : undefined}
        />
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  )
}
