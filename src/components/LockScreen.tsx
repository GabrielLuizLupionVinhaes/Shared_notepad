import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Fingerprint, LogOut } from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import { errText } from '../state/store'
import { deviceWord, onlyHere, waitText } from '../lib/words'
import { Logo } from './Logo'
import { Spinner } from './ui'

/**
 * Com o bloqueio ligado e o app trancado, o App mostra só esta tela: nenhuma
 * nota, bloco ou aviso vai para a página.
 */
export function LockScreen() {
  const app = useApp()
  const store = useStore()
  const { lock } = app
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [bioBusy, setBioBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const [, setTick] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const bioRunning = useRef(false)
  const autoDone = useRef(false)

  const left = store.lockWaitLeft()
  const waiting = left > 0

  // Contagem da espera depois de muitos erros.
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => setTick((n) => n + 1), 500)
    return () => clearInterval(t)
  }, [waiting])

  const askDigital = async () => {
    if (bioRunning.current) return
    bioRunning.current = true
    setBioBusy(true)
    setError(null)
    const ok = await store.unlockWithBiometric().catch(() => false)
    bioRunning.current = false
    setBioBusy(false)
    // Cancelou ("Digitar a senha") ou não reconheceu: fica a senha.
    if (!ok) inputRef.current?.focus()
  }
  const askDigitalRef = useRef(askDigital)
  askDigitalRef.current = askDigital

  // A janela da digital abre sozinha uma vez por tela de bloqueio, quando o app está à vista.
  useEffect(() => {
    if (!lock.biometric) return
    const tryAuto = () => {
      if (autoDone.current || document.visibilityState !== 'visible') return
      autoDone.current = true
      void askDigitalRef.current()
    }
    tryAuto()
    document.addEventListener('visibilitychange', tryAuto)
    return () => document.removeEventListener('visibilitychange', tryAuto)
  }, [lock.biometric])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || waiting) return
    if (!password) {
      setError('Digite a senha.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await store.unlockWithPassword(password)
      if (r !== 'ok') {
        setPassword('')
        if (r === 'wrong') setError('Senha errada.')
        requestAnimationFrame(() => inputRef.current?.focus())
      }
    } catch (err) {
      setError(errText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="lock-screen">
      <div className="lock-card">
        <Logo size={56} />
        <h1>Nosso Bloco está trancado</h1>
        {forgot ? (
          <Forgot onBack={() => setForgot(false)} />
        ) : (
          <>
            <p className="lock-sub">{lock.biometric ? 'Use a digital ou digite a senha.' : 'Digite a senha para entrar.'}</p>
            <form className="lock-form" onSubmit={submit} noValidate>
              <input
                ref={inputRef}
                type="password"
                aria-label="Senha"
                placeholder="Senha"
                inputMode={lock.numeric ? 'numeric' : undefined}
                autoComplete="off"
                autoFocus={!lock.biometric}
                value={password}
                disabled={waiting}
                // Enquanto confere, não aceita digitação (o resultado limparia o que foi digitado), mas mantém o teclado aberto.
                readOnly={busy}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (error) setError(null)
                }}
              />
              {waiting ? (
                <p className="form-error" role="alert">
                  Muitas tentativas erradas. Tente de novo em {waitText(left)}.
                </p>
              ) : (
                error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )
              )}
              <button type="submit" className="btn primary block" disabled={busy || waiting}>
                {busy && <Spinner />} Entrar
              </button>
            </form>
            {lock.biometric && (
              <button type="button" className="btn block" onClick={() => void askDigital()} disabled={bioBusy}>
                <Fingerprint size={18} /> Usar a digital
              </button>
            )}
            <button type="button" className="link-btn lock-link" onClick={() => setForgot(true)} disabled={!app.info}>
              Esqueci a senha
            </button>
          </>
        )}
      </div>
    </main>
  )
}

/**
 * Esqueci a senha. Com a digital: entrar por ela e trocar a senha. Celular
 * (participante): sair do grupo neste celular. Computador central: só a
 * instrução — o app nunca apaga os dados de quem guarda tudo.
 */
function Forgot({ onBack }: { onBack: () => void }) {
  const app = useApp()
  const store = useStore()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const role = app.info?.role
  const word = deviceWord(app.platform)

  const reset = async () => {
    setBusy(true)
    setError(null)
    try {
      await store.forgotLockReset()
    } catch (err) {
      setError(errText(err))
      setBusy(false)
    }
  }

  const digital = async () => {
    setBusy(true)
    setError(null)
    const ok = await store.unlockWithBiometric().catch(() => false)
    if (ok) {
      store.openSettings()
      store.openDialog({ kind: 'lockChange' })
      return
    }
    setBusy(false)
    setError('A digital não foi confirmada.')
  }

  if (role === 'hub') {
    return (
      <div className="lock-panel">
        <h2>Esqueceu a senha?</h2>
        <p>Neste computador dá para tirar a senha sem perder nenhuma nota:</p>
        <ol className="steps">
          <li>
            Feche o Nosso Bloco de vez: clique com o botão direito no ícone dele, perto do relógio, e escolha “Sair”.
          </li>
          <li>
            No Explorador de Arquivos, abra <code>%LOCALAPPDATA%\com.nossobloco.app</code> e apague a pasta{' '}
            <code>EBWebView</code>.
          </li>
          <li>Abra o Nosso Bloco de novo: ele entra sem senha.</li>
        </ol>
        <p className="muted">
          As notas continuam guardadas. Só as preferências deste computador, como o tema, voltam ao padrão.
        </p>
        <button type="button" className="btn block" onClick={onBack}>
          Voltar
        </button>
      </div>
    )
  }

  return (
    <div className="lock-panel">
      <h2>Esqueceu a senha?</h2>
      {app.lock.biometric && (
        <>
          <p>Entre com a digital e crie uma senha nova.</p>
          <button type="button" className="btn primary block" onClick={digital} disabled={busy}>
            <Fingerprint size={18} /> Usar a digital e trocar a senha
          </button>
        </>
      )}
      {role === 'member' ? (
        confirming ? (
          <div className="lock-confirm">
            <p>
              <strong>Sair do grupo e apagar os dados deste {word}?</strong> Com um convite novo, as notas compartilhadas e
              as “Só eu” voltam. Os blocos “{onlyHere(app.platform)}” se perdem.
            </p>
            <button type="button" className="btn danger block" onClick={reset} disabled={busy}>
              {busy && <Spinner />} Sair do grupo e apagar
            </button>
            <button type="button" className="btn block" onClick={() => setConfirming(false)} disabled={busy}>
              Cancelar
            </button>
          </div>
        ) : (
          <>
            <p>
              {app.lock.biometric ? 'Se a digital também não funcionar, a saída' : 'Sem a senha, a saída'} é sair do grupo
              neste {word}. Isso apaga os dados daqui; com um convite novo, as notas compartilhadas voltam.
            </p>
            <button type="button" className="btn danger-outline block" onClick={() => setConfirming(true)} disabled={busy}>
              <LogOut size={16} /> Sair do grupo neste {word}
            </button>
          </>
        )
      ) : (
        <>
          <p>
            Este {word} não está em nenhum grupo. Tirar o bloqueio apaga os blocos “{onlyHere(app.platform)}” que tenham
            ficado aqui.
          </p>
          <button type="button" className="btn danger block" onClick={reset} disabled={busy}>
            {busy && <Spinner />} Apagar e tirar o bloqueio
          </button>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="link-btn lock-link" onClick={onBack} disabled={busy}>
        Voltar
      </button>
    </div>
  )
}
