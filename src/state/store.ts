// Estado da interface. Os blocos ficam abertos o tempo todo (são pequenos);
// as notas só abrem no editor.

import * as Y from 'yjs'
import type { Bridge } from '../lib/bridge'
import { DocManager } from '../lib/docs'
import { writeBlocks, type Block } from '../lib/content'
import {
  copyNoteEntry,
  createNote,
  initNotebook,
  isSharedNotebook,
  makePreview,
  newId,
  noteDocId,
  notebookDocId,
  parseNoteDocId,
  parseNotebookDocId,
  readNoteEntry,
  readNotebookMeta,
  readNotes,
  removeNoteEntry,
  setNoteFields,
  touchNote,
  updateNotebook,
  NOTEBOOK_COLORS,
  type NoteColor,
  type NoteEntry,
  type NoteKind,
  type NotebookColor,
  type NotebookMeta,
  type Person,
  type SharedWith,
} from '../lib/model'
import { loadSettings, saveSettings, type Settings } from '../lib/settings'
import type { DrawingThumb } from '../lib/drawing'
import {
  MIN_PASSWORD,
  PBKDF2_ITER,
  hashPassword,
  isNumericPassword,
  loadLock,
  passwordLength,
  clampWait,
  registerFailure,
  saveLock,
  verifyPassword,
  waitLeft,
  type LockRecord,
} from '../lib/lock'
import { deviceWord, onlyHere } from '../lib/words'
import type { AppInfo, CoreEvent, DeviceInfo, PersonInfo, Platform, SearchHit, Status } from '../lib/types'

export type View = { kind: 'all' } | { kind: 'notebook'; id: string } | { kind: 'trash' }
export type Screen = 'home' | 'list' | 'note' | 'settings'

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error' | 'success'
  action?: { label: string; run: () => void }
}

export type Dialog =
  | { kind: 'notebook'; docId: string | null }
  | { kind: 'newNote' }
  | { kind: 'invite' }
  | { kind: 'move'; noteDocId: string; to?: 'shared' | 'personal' }
  | { kind: 'lockSetup' }
  | { kind: 'lockChange' }
  | { kind: 'lockOff' }
  | {
      kind: 'confirm'
      title: string
      body: string
      confirmLabel: string
      danger?: boolean
      onConfirm: () => Promise<void> | void
    }

export type Sharing = 'all' | 'me' | 'local' | string[]

/** Bloqueio do app como a interface vê (a impressão da senha fica só dentro da loja). */
export interface LockState {
  enabled: boolean
  /** Senha só de números: a tela de bloqueio abre o teclado numérico. */
  numeric: boolean
  biometric: boolean
  /** Fim da espera depois de muitos erros (ms desde 1970), ou null. */
  waitUntil: number | null
}

/** Prova para mudar ou desligar o bloqueio: a senha atual ou a digital. */
export type LockProof = { password: string } | 'biometric'
export type LockResult = 'ok' | 'wrong' | 'wait'
/** `hidden`: a senha estava certa, mas o app saiu de vista enquanto ela era conferida. */
export type UnlockResult = LockResult | 'hidden'

function lockStateOf(r: LockRecord | null): LockState {
  if (!r) return { enabled: false, numeric: false, biometric: false, waitUntil: null }
  return { enabled: true, numeric: r.numeric, biometric: r.biometric, waitUntil: r.waitUntil }
}

/** Depois de a janela da digital ou da câmera fechar, o aviso de "saiu de vista" ainda pode chegar. */
const PROMPT_GRACE_MS = 1500

export interface AppState {
  phase: 'loading' | 'onboarding' | 'ready' | 'revoked' | 'fatal'
  fatal: string | null
  platform: Platform
  info: AppInfo | null
  status: Status
  people: PersonInfo[]
  notebooks: NotebookMeta[]
  notes: NoteEntry[]
  loadingNotebooks: boolean
  view: View
  selected: string | null
  /** Nota recém-criada: o título ganha o foco. */
  justCreated: string | null
  screen: Screen
  query: string
  hits: SearchHit[]
  searching: boolean
  settings: Settings
  toasts: Toast[]
  dialog: Dialog | null
  /** Celular: menu ☰ aberto. */
  drawer: boolean
  /** Nota: painel "Texto" aberto. */
  formatPanel: boolean
  /** Bloqueio ligado e app trancado: só a tela de bloqueio aparece. */
  locked: boolean
  lock: LockState
}

const EMPTY_STATUS: Status = {
  role: 'none',
  connection: 'offline',
  lastSyncAt: null,
  onlineDevices: [],
  pending: 0,
  lastError: null,
}

const TRASH_DAYS = 30
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  return 'Algo deu errado.'
}

/** Pode editar neste bloco agora? */
export function canEditIn(state: AppState, nb: Pick<NotebookMeta, 'local'> | null | undefined): boolean {
  if (!nb) return false
  if (nb.local) return true
  if (state.info?.role === 'hub') return true
  return state.status.connection === 'connected' || state.settings.offlineEditing
}

/** Modo leitura por falta de conexão (só membros). */
export function isReadOnlyOffline(state: AppState): boolean {
  return state.info?.role === 'member' && state.status.connection !== 'connected' && !state.settings.offlineEditing
}

/** Tela onde a lista de uma view aparece: a Lixeira tem tela própria; o resto fica no início. */
export function homeScreenFor(view: View): Screen {
  return view.kind === 'trash' ? 'list' : 'home'
}

export function editableNotebooks(state: AppState): NotebookMeta[] {
  return state.notebooks.filter((nb) => canEditIn(state, nb))
}

/** O botão "+ Nova nota" aparece? */
export function canCreateNote(state: AppState): boolean {
  const view = state.view
  if (view.kind === 'trash') return false
  if (view.kind === 'notebook') return canEditIn(state, state.notebooks.find((nb) => nb.docId === view.id))
  // Sem bloco onde escrever, a nota nova cria um ("Minhas notas" ou, sem conexão, "Neste celular").
  return true
}

/** Bloco que já vem escolhido na nota nova (ordem da spec). */
export function defaultNoteNotebook(state: AppState): NotebookMeta | null {
  const editable = editableNotebooks(state)
  const view = state.view
  if (view.kind === 'notebook') {
    const nb = editable.find((b) => b.docId === view.id)
    if (nb) return nb
  }
  const last = editable.find((b) => b.docId === state.settings.lastNotebook)
  if (last) return last
  return editable.find((b) => !b.local) ?? editable.find((b) => b.local) ?? null
}

// ------------------------------------------------------------ compartilhada ou pessoal

/** Blocos onde dá para criar nota agora, só do tipo pedido (compartilhado ou pessoal). */
export function noteTargets(state: AppState, shared: boolean): NotebookMeta[] {
  return editableNotebooks(state).filter((nb) => isSharedNotebook(nb) === shared)
}

/** Dá para criar nota compartilhada agora? (precisa de conexão e de um bloco compartilhado) */
export function canShare(state: AppState): boolean {
  return noteTargets(state, true).length > 0
}

/** Caixinha "Compartilhar" da nota nova: segue o bloco aberto, depois o último usado. */
export function defaultShared(state: AppState): boolean {
  if (!canShare(state)) return false
  const editable = editableNotebooks(state)
  const view = state.view
  const open = view.kind === 'notebook' ? editable.find((b) => b.docId === view.id) : undefined
  const last = editable.find((b) => b.docId === state.settings.lastNotebook)
  const nb = open ?? last
  return nb ? isSharedNotebook(nb) : true
}

/** Bloco que já vem escolhido para o tipo pedido. Pessoal: "Só eu" antes de "Só neste celular". */
export function defaultTarget(state: AppState, shared: boolean): NotebookMeta | null {
  const list = noteTargets(state, shared)
  const view = state.view
  const open = view.kind === 'notebook' ? list.find((b) => b.docId === view.id) : undefined
  const last = list.find((b) => b.docId === state.settings.lastNotebook)
  return open ?? last ?? (shared ? list[0] : (list.find((b) => !b.local) ?? list[0])) ?? null
}

/** Rótulo da caixinha: com uma outra pessoa no grupo, diz o nome dela. */
export function shareLabel(state: AppState): string {
  const meId = state.info?.me?.personId
  const others = state.people.filter((p) => p.id !== meId)
  return others.length === 1 ? `Compartilhar com ${others[0].name}` : 'Compartilhar'
}

/** Dica de quem vai ver a nota nova. `nb` nulo: o bloco pessoal ainda vai ser criado. */
export function whoSees(state: AppState, nb: NotebookMeta | null, shared: boolean): string {
  if (!shared || !nb) {
    const local = nb ? nb.local : !canEditIn(state, { local: false })
    return local ? `Fica só neste ${deviceWord(state.platform)}.` : 'Só você vê.'
  }
  const meId = state.info?.me?.personId
  const ids = nb.sharedWith === 'all' ? state.people.map((p) => p.id) : [nb.createdBy, ...(nb.sharedWith ?? [])]
  const others = [...new Set(ids.filter((id) => id && id !== meId))].map((id) => personName(state, id, '?'))
  if (nb.sharedWith === 'all' && others.length !== 1) return 'Todos do grupo veem e editam.'
  if (others.length === 0) return 'Só você vê.'
  if (others.length === 1) return `${others[0]} também vê e edita.`
  return `${others.slice(0, -1).join(', ')} e ${others[others.length - 1]} também veem e editam.`
}

/** Quem vê a nota (linha sob o título): "Ana e você", "Só você vê", "Só neste celular". */
export function noteAudience(state: AppState, nb: NotebookMeta): string {
  if (nb.local) return onlyHere(state.platform)
  if (!isSharedNotebook(nb)) return 'Só você vê'
  const meId = state.info?.me?.personId
  const ids = nb.sharedWith === 'all' ? state.people.map((p) => p.id) : [nb.createdBy, ...(nb.sharedWith ?? [])]
  const uniq = [...new Set(ids.filter(Boolean))]
  const others = uniq.filter((id) => id !== meId)
  if (nb.sharedWith === 'all' && others.length !== 1) return 'Todos do grupo'
  const names = others.map((id) => personName(state, id, '?'))
  if (meId && (uniq.includes(meId) || nb.sharedWith === 'all')) names.push('você')
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

/** Nada para desfazer com o voltar: o Android pode sair do app. */
export function isAtRoot(state: AppState): boolean {
  if (state.phase !== 'ready') return true
  return (
    state.screen === 'home' &&
    state.dialog === null &&
    !state.drawer &&
    !state.formatPanel &&
    state.query === '' &&
    state.view.kind === 'all'
  )
}

export function meOf(state: AppState): Person {
  const pid = state.info?.me?.personId ?? ''
  const name = state.people.find((p) => p.id === pid)?.name ?? state.info?.me?.personName ?? 'Eu'
  return { id: pid, name }
}

/** Dono do bloco ou pessoa da central podem mudar o compartilhamento e apagar o bloco. */
export function canManage(state: AppState, nb: NotebookMeta): boolean {
  if (nb.local) return true
  if (state.info?.role === 'hub') return true
  return nb.createdBy === state.info?.me?.personId
}

export function personName(state: AppState, id: string, fallback: string): string {
  if (id && id === state.info?.me?.personId) return 'Você'
  return state.people.find((p) => p.id === id)?.name ?? fallback
}

const WELCOME: Block[] = [
  {
    type: 'p',
    content:
      'Este é o bloco de notas de vocês. O que um escreve aparece nos outros aparelhos do grupo em poucos segundos.',
  },
  { type: 'h', level: 3, text: 'Primeiros passos' },
  {
    type: 'tasks',
    items: [
      ['Convidar quem vai participar (botão "Convidar alguém", na barra lateral)', false],
      ['Instalar o app no celular e ler o QR code do convite', false],
      ['Criar um bloco para cada assunto: Casa, Viagem, Receitas…', false],
    ],
  },
  { type: 'h', level: 3, text: 'Como funciona' },
  {
    type: 'bullets',
    items: [
      'Este computador guarda tudo e mantém os celulares em dia.',
      'Celular sem conexão com o computador fica só para leitura, mostrando a última atualização.',
      'Só os aparelhos do grupo leem as notas: a conexão é criptografada de ponta a ponta e nenhum servidor guarda nada.',
    ],
  },
]

export class AppStore {
  private state: AppState
  private listeners = new Set<() => void>()
  readonly docs: DocManager
  private nbMeta = new Map<string, NotebookMeta>()
  private nbNotes = new Map<string, NoteEntry[]>()
  private nbOff = new Map<string, () => void>()
  private nbOpening = new Map<string, Promise<Y.Doc>>()
  private recomputeQueued = new Set<string>()
  private localDeletes = new Set<string>()
  private searchTimer: ReturnType<typeof setTimeout> | null = null
  private searchSeq = 0
  private toastSeq = 0
  private joinedListeners = new Set<(d: DeviceInfo) => void>()
  private wasOffline = false
  /** Voltas do PBKDF2 para senhas novas (os testes usam menos). */
  static lockIter = PBKDF2_ITER
  private lockRec: LockRecord | null
  private promptDepth = 0
  private promptGraceUntil = 0
  /** Quantas vezes o app saiu de vista (e trancou). */
  private hideCount = 0

  constructor(readonly bridge: Bridge) {
    this.lockRec = loadLock()
    this.docs = new DocManager(bridge)
    this.docs.setErrorHandler((e) => this.toast(`Não foi possível salvar: ${errText(e)}`, 'error'))
    this.state = {
      phase: 'loading',
      fatal: null,
      platform: 'web',
      info: null,
      status: EMPTY_STATUS,
      people: [],
      notebooks: [],
      notes: [],
      loadingNotebooks: false,
      view: { kind: 'all' },
      selected: null,
      justCreated: null,
      screen: 'home',
      query: '',
      hits: [],
      searching: false,
      settings: loadSettings(),
      toasts: [],
      dialog: null,
      drawer: false,
      formatPanel: false,
      locked: this.lockRec !== null,
      lock: lockStateOf(this.lockRec),
    }
  }

  // ------------------------------------------------------------ assinatura

  getState = (): AppState => this.state

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  // ------------------------------------------------------------ início

  async init() {
    // Celular: outro app, tela apagada. PC: janela minimizada.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.appHidden()
      })
    }
    try {
      this.bridge.onEvent((e) => this.onEvent(e))
      const [platform, info] = await Promise.all([this.bridge.platform(), this.bridge.appInfo()])
      this.set({ platform, info })
      if (info.role === 'none') {
        this.set({ phase: 'onboarding' })
        return
      }
      await this.start()
    } catch (e) {
      this.set({ phase: 'fatal', fatal: errText(e) })
    }
  }

  private async start() {
    const [status, people] = await Promise.all([this.bridge.status(), this.bridge.members()])
    this.set({ status, people, phase: 'ready', loadingNotebooks: true })
    const ids = [...(await this.bridge.listDocs('nb:')), ...(await this.bridge.listDocs('lnb:'))]
    await Promise.all(ids.map((id) => this.openNotebook(id)))
    this.set({ loadingNotebooks: false })
    void this.purgeOldTrash()
  }

  private openNotebook(docId: string): Promise<Y.Doc> {
    const opening = this.nbOpening.get(docId)
    if (opening) return opening
    const { doc, ready } = this.docs.open(docId)
    const handler = () => this.queueRecompute(docId)
    doc.on('update', handler)
    this.nbOff.set(docId, () => doc.off('update', handler))
    const p = ready.then(() => {
      this.recompute(docId)
      return doc
    })
    this.nbOpening.set(docId, p)
    return p
  }

  private closeNotebook(docId: string) {
    if (!this.nbOff.has(docId)) return
    this.nbOff.get(docId)?.()
    this.nbOff.delete(docId)
    this.nbOpening.delete(docId)
    this.docs.drop(docId)
    this.nbMeta.delete(docId)
    this.nbNotes.delete(docId)
    this.publish()
  }

  private queueRecompute(docId: string) {
    if (this.recomputeQueued.has(docId)) return
    this.recomputeQueued.add(docId)
    queueMicrotask(() => {
      this.recomputeQueued.delete(docId)
      this.recompute(docId)
    })
  }

  private recompute(docId: string) {
    const doc = this.docs.get(docId)
    if (!doc) return
    const meta = readNotebookMeta(docId, doc)
    if (meta) {
      this.nbMeta.set(docId, meta)
      this.nbNotes.set(docId, readNotes(meta, doc))
    } else {
      this.nbMeta.delete(docId)
      this.nbNotes.delete(docId)
    }
    this.publish()
  }

  private publish() {
    const notebooks = [...this.nbMeta.values()].sort((a, b) =>
      a.local !== b.local ? (a.local ? 1 : -1) : collator.compare(a.name, b.name),
    )
    const notes = [...this.nbNotes.values()].flat()
    const patch: Partial<AppState> = { notebooks, notes }
    const { selected, view, screen } = this.state
    if (view.kind === 'notebook' && !this.nbMeta.has(view.id) && !this.state.loadingNotebooks) {
      patch.view = { kind: 'all' }
      if (!this.localDeletes.has(view.id)) this.toast('Este bloco foi apagado ou deixou de ser compartilhado com você.')
    }
    if (selected && !notes.some((n) => n.docId === selected)) {
      patch.selected = null
      if (screen === 'note') {
        patch.screen = homeScreenFor(patch.view ?? view)
        patch.formatPanel = false
      }
      if (!this.localDeletes.has(selected)) this.toast('A nota aberta foi apagada ou movida em outro aparelho.')
    }
    this.set(patch)
  }

  private teardown() {
    for (const id of [...this.nbOff.keys()]) {
      this.nbOff.get(id)?.()
      this.docs.drop(id)
    }
    this.nbOff.clear()
    this.nbOpening.clear()
    this.nbMeta.clear()
    this.nbNotes.clear()
    this.set({
      notebooks: [],
      notes: [],
      selected: null,
      view: { kind: 'all' },
      screen: 'home',
      dialog: null,
      drawer: false,
      formatPanel: false,
      query: '',
      hits: [],
    })
  }

  // ------------------------------------------------------------ eventos do núcleo

  private onEvent(e: CoreEvent) {
    switch (e.type) {
      case 'status': {
        const { type: _t, ...status } = e
        this.set({ status })
        if (this.state.phase === 'ready' && this.state.info?.role === 'member') {
          if (status.connection === 'offline') this.wasOffline = true
          else if (status.connection === 'connected' && this.wasOffline) {
            this.wasOffline = false
            this.toast('Conectado ao computador de novo. Já dá para editar.', 'success')
          }
        }
        break
      }
      case 'docUpdate':
        if (this.docs.isOpen(e.doc)) this.docs.applyRemote(e.doc, e.update)
        else if (parseNotebookDocId(e.doc) && this.state.phase === 'ready') void this.openNotebook(e.doc)
        break
      case 'awareness':
        this.docs.applyRemoteAwareness(e.doc, e.data)
        break
      case 'docsChanged':
        if (this.state.phase !== 'ready') break
        for (const id of e.added) if (parseNotebookDocId(id)) void this.openNotebook(id)
        for (const id of e.removed) if (parseNotebookDocId(id)) this.closeNotebook(id)
        break
      case 'members':
        this.set({ people: e.people })
        break
      case 'deviceJoined':
        this.toast(`${e.device.name} (${e.device.personName}) entrou no grupo.`, 'success')
        for (const l of this.joinedListeners) l(e.device)
        break
      case 'revoked':
        this.teardown()
        this.set({ phase: 'revoked' })
        break
      case 'hidden':
        this.appHidden()
        break
    }
  }

  onDeviceJoined(fn: (d: DeviceInfo) => void): () => void {
    this.joinedListeners.add(fn)
    return () => {
      this.joinedListeners.delete(fn)
    }
  }

  // ------------------------------------------------------------ grupo

  async createGroup(groupName: string, personName: string, deviceName: string) {
    const info = await this.bridge.createGroup(groupName, personName, deviceName)
    this.set({ info })
    await this.start()
    try {
      const nb = await this.createNotebook({ name: 'Geral', color: 'orange', sharing: 'all' })
      const noteId = this.createNoteIn(nb, { title: 'Bem-vindo ao Nosso Bloco', select: false })
      if (noteId) await this.writeNoteContent(noteId, WELCOME)
      this.set({ view: { kind: 'notebook', id: nb }, selected: noteId, screen: 'home' })
    } catch (e) {
      this.toast(errText(e), 'error')
    }
  }

  async joinGroup(code: string, deviceName: string) {
    const info = await this.bridge.joinGroup(code, deviceName)
    this.set({ info })
    await this.start()
  }

  async leaveGroup() {
    this.teardown()
    await this.bridge.leaveGroup()
    const info = await this.bridge.appInfo()
    this.set({ info, phase: 'onboarding', people: [], status: EMPTY_STATUS })
  }

  async afterRevoked() {
    const info = await this.bridge.appInfo()
    this.set({ info, phase: 'onboarding', people: [], status: EMPTY_STATUS })
  }

  // ------------------------------------------------------------ bloqueio do app

  private setLockRec(rec: LockRecord | null, extra: Partial<AppState> = {}) {
    this.lockRec = rec
    saveLock(rec)
    this.set({ lock: lockStateOf(rec), ...extra })
  }

  /**
   * Janela do sistema aberta pelo próprio app (digital, câmera): o app sai de
   * vista enquanto ela está aberta, e isso não tranca.
   */
  async withPrompt<T>(fn: () => Promise<T>): Promise<T> {
    this.promptDepth++
    try {
      return await fn()
    } finally {
      this.promptDepth--
      this.promptGraceUntil = Date.now() + PROMPT_GRACE_MS
    }
  }

  /** Lê o QR code do convite com a câmera. `null` se cancelado. */
  scanQr(): Promise<string | null> {
    return this.withPrompt(() => this.bridge.scanQr())
  }

  private checkNewPassword(password: string) {
    if (passwordLength(password) < MIN_PASSWORD) {
      throw new Error(`A senha precisa de pelo menos ${MIN_PASSWORD} caracteres.`)
    }
  }

  /** Liga o bloqueio com esta senha (a partir do próximo "sair de vista" o app tranca). */
  async enableLock(password: string) {
    this.checkNewPassword(password)
    if (this.lockRec) throw new Error('O bloqueio já está ligado.')
    const h = await hashPassword(password, AppStore.lockIter)
    const rec: LockRecord = {
      v: 1,
      ...h,
      numeric: isNumericPassword(password),
      biometric: false,
      fails: 0,
      waitUntil: null,
    }
    if (!saveLock(rec)) throw new Error('Não foi possível guardar a senha. Tente de novo.')
    this.lockRec = rec
    this.set({ lock: lockStateOf(rec) })
  }

  /** Confere a senha contando os erros; durante a espera nem confere. */
  /** O registro do bloqueio agora, com a espera corrigida se o relógio voltou no tempo. */
  private currentLock(now: number): LockRecord | null {
    const rec = this.lockRec
    if (!rec) return null
    const fixed = clampWait(rec, now)
    if (fixed !== rec) {
      // Sem `set`: isto também roda enquanto a tela de bloqueio se desenha.
      this.lockRec = fixed
      saveLock(fixed)
    }
    return fixed
  }

  private async checkPassword(password: string): Promise<LockResult> {
    const now = Date.now()
    const rec = this.currentLock(now)
    if (!rec) return 'wrong'
    if (waitLeft(rec, now) > 0) return 'wait'
    const ok = await verifyPassword(password, rec)
    const cur = this.lockRec
    if (!cur) return 'wrong'
    if (ok) {
      if (cur.fails || cur.waitUntil != null) this.setLockRec({ ...cur, fails: 0, waitUntil: null })
      return 'ok'
    }
    this.setLockRec(registerFailure(cur, Date.now()))
    return 'wrong'
  }

  private async askBiometric(reason: string): Promise<boolean> {
    try {
      return await this.withPrompt(() => this.bridge.biometric.authenticate(reason))
    } catch {
      return false
    }
  }

  private async checkProof(proof: LockProof): Promise<LockResult> {
    if (proof === 'biometric') {
      if (!this.lockRec?.biometric) return 'wrong'
      return (await this.askBiometric('Confirme que é você')) ? 'ok' : 'wrong'
    }
    return this.checkPassword(proof.password)
  }

  async changeLockPassword(next: string, proof: LockProof): Promise<LockResult> {
    this.checkNewPassword(next)
    const r = await this.checkProof(proof)
    if (r !== 'ok') return r
    const h = await hashPassword(next, AppStore.lockIter)
    const cur = this.lockRec
    if (!cur) return 'wrong'
    this.setLockRec({ ...cur, ...h, numeric: isNumericPassword(next), fails: 0, waitUntil: null })
    return 'ok'
  }

  async disableLock(proof: LockProof): Promise<LockResult> {
    const r = await this.checkProof(proof)
    if (r !== 'ok') return r
    this.setLockRec(null, { locked: false })
    return 'ok'
  }

  /** Liga (pedindo a digital uma vez) ou desliga a entrada pela digital. */
  async setBiometricUnlock(on: boolean): Promise<boolean> {
    if (!this.lockRec) return false
    if (!on) {
      this.setLockRec({ ...this.lockRec, biometric: false })
      return true
    }
    return this.withPrompt(async () => {
      const st = await this.bridge.biometric.status().catch(() => null)
      if (!st?.available) return false
      if (!(await this.askBiometric('Confirme sua digital para entrar no Nosso Bloco com ela'))) return false
      const cur = this.lockRec
      if (!cur) return false
      this.setLockRec({ ...cur, biometric: true })
      return true
    })
  }

  async unlockWithPassword(password: string): Promise<UnlockResult> {
    if (!this.lockRec) {
      this.set({ locked: false })
      return 'ok'
    }
    const hides = this.hideCount
    const r = await this.checkPassword(password)
    if (r !== 'ok') return r
    // Conferir a senha leva um instante: se o app saiu de vista nisso, continua trancado.
    if (this.hideCount !== hides) return 'hidden'
    this.set({ locked: false })
    return 'ok'
  }

  async unlockWithBiometric(): Promise<boolean> {
    if (!this.lockRec?.biometric) return false
    if (!(await this.askBiometric('Entrar no Nosso Bloco'))) return false
    const cur = this.lockRec
    if (!cur) return false
    if (cur.fails || cur.waitUntil != null) this.setLockRec({ ...cur, fails: 0, waitUntil: null }, { locked: false })
    else this.set({ locked: false })
    return true
  }

  /** Quanto falta da espera depois de muitos erros (ms; 0 = pode tentar). */
  lockWaitLeft(): number {
    const now = Date.now()
    const rec = this.currentLock(now)
    return rec ? waitLeft(rec, now) : 0
  }

  /** Tranca agora (só com o bloqueio ligado). */
  lockNow() {
    if (!this.lockRec || this.state.locked) return
    this.set({ locked: true, drawer: false, formatPanel: false })
  }

  /** O app saiu de vista (outro app, tela apagada, janela na bandeja). */
  appHidden() {
    if (this.promptDepth > 0 || Date.now() < this.promptGraceUntil) return
    this.hideCount++
    this.lockNow()
  }

  /**
   * "Esqueci a senha" sem a digital. Num aparelho participante, sai do grupo
   * (as notas compartilhadas voltam ao entrar de novo) e tira o bloqueio. No
   * computador central não apaga nada: lá a saída é apagar a pasta de dados da
   * interface com o app fechado.
   */
  async forgotLockReset() {
    const info = this.state.info
    if (!info) throw new Error('O app ainda está abrindo. Tente de novo em instantes.')
    if (info.role === 'hub') {
      throw new Error('No computador central, a senha esquecida só sai apagando a pasta de dados do app.')
    }
    // Sair do grupo guarda os blocos "Só neste…" (o núcleo não os apaga), e
    // eles voltariam com qualquer convite: sem a senha, saem também.
    const local = [...(await this.bridge.listDocs('lnb:')), ...(await this.bridge.listDocs('lnote:'))]
    if (local.length) await this.bridge.deleteDocs(local)
    if (info.role === 'member') await this.leaveGroup()
    this.setLockRec(null, { locked: false })
  }

  // ------------------------------------------------------------ navegação

  showView(view: View) {
    if (this.state.query) this.setQuery('')
    this.set({ view, screen: homeScreenFor(view), drawer: false })
  }

  selectNote(docId: string | null) {
    this.set({
      selected: docId,
      screen: docId ? 'note' : homeScreenFor(this.state.view),
      justCreated: null,
      formatPanel: false,
      drawer: false,
    })
  }

  openSettings() {
    this.set({ screen: 'settings', drawer: false })
  }

  closeSettings() {
    this.set({ screen: this.state.selected ? 'note' : homeScreenFor(this.state.view) })
  }

  openDrawer() {
    this.set({ drawer: true })
  }

  closeDrawer() {
    this.set({ drawer: false })
  }

  setFormatPanel(open: boolean) {
    if (this.state.formatPanel !== open) this.set({ formatPanel: open })
  }

  toggleSidebar() {
    this.updateSettings({ sidebarCollapsed: !this.state.settings.sidebarCollapsed })
  }

  /** Botão voltar: desfaz uma coisa por vez. Devolve false quando não há mais nada (raiz). */
  back(): boolean {
    const { dialog, drawer, formatPanel, screen, query, view } = this.state
    if (dialog) {
      this.set({ dialog: null })
      return true
    }
    if (drawer) {
      this.set({ drawer: false })
      return true
    }
    if (formatPanel) {
      this.set({ formatPanel: false })
      return true
    }
    if (screen === 'note') {
      this.set({ screen: homeScreenFor(view), selected: null })
      return true
    }
    if (screen === 'list') {
      this.set({ screen: 'home', view: { kind: 'all' } })
      return true
    }
    if (screen === 'settings') {
      this.set({ screen: 'home' })
      return true
    }
    if (query) {
      this.setQuery('')
      return true
    }
    if (view.kind !== 'all') {
      this.set({ view: { kind: 'all' } })
      return true
    }
    return false
  }

  openDialog(dialog: Dialog) {
    this.set({ dialog })
  }

  closeDialog() {
    this.set({ dialog: null })
  }

  confirm(opts: Omit<Extract<Dialog, { kind: 'confirm' }>, 'kind'>) {
    this.set({ dialog: { kind: 'confirm', ...opts } })
  }

  // ------------------------------------------------------------ busca

  setQuery(query: string) {
    this.set({ query })
    if (this.searchTimer) clearTimeout(this.searchTimer)
    const q = query.trim()
    if (!q) {
      this.searchSeq++
      this.set({ hits: [], searching: false })
      return
    }
    this.set({ searching: true })
    const seq = ++this.searchSeq
    this.searchTimer = setTimeout(async () => {
      try {
        const hits = await this.bridge.search(q)
        if (seq === this.searchSeq) this.set({ hits, searching: false })
      } catch {
        if (seq === this.searchSeq) this.set({ hits: [], searching: false })
      }
    }, 220)
  }

  // ------------------------------------------------------------ blocos

  notebook(docId: string): NotebookMeta | undefined {
    return this.nbMeta.get(docId)
  }

  async createNotebook(opts: { name: string; color: NotebookColor; sharing: Sharing }): Promise<string> {
    const local = opts.sharing === 'local'
    if (!local && !canEditIn(this.state, { local: false })) {
      throw new Error(
        `Sem conexão com o computador: agora só dá para criar blocos que ficam só neste ${deviceWord(this.state.platform)}.`,
      )
    }
    const docId = notebookDocId(newId(), local)
    const doc = await this.openNotebook(docId)
    initNotebook(doc, {
      name: opts.name,
      color: opts.color,
      sharedWith: toSharedWith(opts.sharing),
      by: meOf(this.state),
    })
    return docId
  }

  updateNotebook(docId: string, patch: { name?: string; color?: NotebookColor; sharing?: Sharing }) {
    const doc = this.docs.get(docId)
    const nb = this.nbMeta.get(docId)
    if (!doc || !nb || !canEditIn(this.state, nb)) return
    const sharedWith = patch.sharing === undefined || nb.local ? undefined : toSharedWith(patch.sharing)
    updateNotebook(doc, {
      name: patch.name,
      color: patch.color,
      sharedWith: sharedWith === null ? undefined : sharedWith,
    })
  }

  async deleteNotebook(docId: string) {
    this.localDeletes.add(docId)
    for (const n of this.nbNotes.get(docId) ?? []) this.localDeletes.add(n.docId)
    await this.docs.enqueue(() => this.bridge.deleteDocs([docId]))
    this.closeNotebook(docId)
    if (this.state.view.kind === 'notebook' && this.state.view.id === docId) this.showView({ kind: 'all' })
    this.toast('Bloco apagado.')
  }

  // ------------------------------------------------------------ notas

  private entryOf(noteId: string): { nbDoc: Y.Doc; nb: NotebookMeta; id: string } | null {
    const p = parseNoteDocId(noteId)
    if (!p) return null
    const nbDocId = notebookDocId(p.notebookId, p.local)
    const nbDoc = this.docs.get(nbDocId)
    const nb = this.nbMeta.get(nbDocId)
    if (!nbDoc || !nb) return null
    return { nbDoc, nb, id: p.noteId }
  }

  /**
   * Nota nova pela caixinha "Compartilhar": usa o bloco pedido se ele combinar com a
   * caixinha; senão o bloco padrão daquele tipo. Pessoal sem bloco pessoal cria um.
   * Sem conexão, nunca vai para bloco compartilhado.
   */
  async createNoteAuto(opts: {
    shared: boolean
    nbDocId?: string
    template?: 'checklist'
    kind?: NoteKind
  }): Promise<string | null> {
    const shared = opts.shared && canShare(this.state)
    const target =
      noteTargets(this.state, shared).find((b) => b.docId === opts.nbDocId) ?? defaultTarget(this.state, shared)
    let nbDocId = target?.docId
    if (!nbDocId) {
      if (shared) return null
      try {
        nbDocId = await this.ensurePersonalNotebook()
      } catch (e) {
        this.toast(errText(e), 'error')
        return null
      }
    }
    // A nota nova tem de aparecer na lista quando ela voltar: a tela segue o bloco escolhido.
    const view = this.state.view
    if (view.kind === 'notebook' && view.id !== nbDocId) this.showView({ kind: 'notebook', id: nbDocId })
    return this.createNoteIn(nbDocId, { template: opts.template, kind: opts.kind })
  }

  /** Bloco pessoal para a nota: reaproveita um; senão cria "Minhas notas" (ou "Neste celular", sem conexão). */
  async ensurePersonalNotebook(): Promise<string> {
    const existing = defaultTarget(this.state, false)
    if (existing) return existing.docId
    const used = new Set(this.state.notebooks.map((n) => n.color))
    const color = NOTEBOOK_COLORS.find((c) => !used.has(c)) ?? 'gray'
    const synced = canEditIn(this.state, { local: false })
    const docId = await this.createNotebook(
      synced
        ? { name: 'Minhas notas', color, sharing: 'me' }
        : { name: `Neste ${deviceWord(this.state.platform)}`, color, sharing: 'local' },
    )
    this.recompute(docId)
    return docId
  }

  /** Cria uma nota no bloco e abre. Devolve o id do doc da nota. */
  createNoteIn(
    nbDocId: string,
    opts: { template?: 'checklist'; kind?: NoteKind; title?: string; select?: boolean } = {},
  ): string | null {
    const nb = this.nbMeta.get(nbDocId)
    const doc = this.docs.get(nbDocId)
    if (!nb || !doc) return null
    if (!canEditIn(this.state, nb)) {
      this.toast('Sem conexão com o computador: dá para ler, mas não editar agora.', 'error')
      return null
    }
    const id = createNote(doc, meOf(this.state), { template: opts.template, kind: opts.kind, title: opts.title })
    const docId = noteDocId(nb.id, id, nb.local)
    if (this.state.settings.lastNotebook !== nbDocId) this.updateSettings({ lastNotebook: nbDocId })
    if (opts.select !== false) {
      this.set({ selected: docId, justCreated: docId, screen: 'note', query: '', hits: [] })
      if (this.state.view.kind === 'trash') this.set({ view: { kind: 'notebook', id: nbDocId } })
    }
    return docId
  }

  private async writeNoteContent(noteId: string, blocks: Block[]) {
    const { doc, ready } = this.docs.open(noteId)
    await ready
    writeBlocks(doc, blocks)
    this.docs.close(noteId)
    const e = this.entryOf(noteId)
    if (!e) return
    const tasks = blocks.flatMap((b) => (b.type === 'tasks' ? b.items : []))
    const text = blocks
      .map((b) => {
        if (b.type === 'p') return typeof b.content === 'string' ? b.content : (b.content ?? []).map((i) => (typeof i === 'string' ? i : i.text)).join('')
        if (b.type === 'h' || b.type === 'quote') return b.text
        if (b.type === 'tasks') return b.items.map(([t]) => t).join(' ')
        return b.items.join(' ')
      })
      .join(' ')
    touchNote(e.nbDoc, e.id, meOf(this.state), {
      preview: makePreview(text),
      tasksDone: tasks.filter(([, c]) => c).length,
      tasksTotal: tasks.length,
    })
  }

  setTitle(noteId: string, title: string) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    e.nbDoc.transact(() => {
      setNoteFields(e.nbDoc, e.id, { title })
      touchNote(e.nbDoc, e.id, meOf(this.state))
    })
  }

  /** O texto mudou neste aparelho: atualiza resumo, tarefas e quem editou. */
  noteEdited(noteId: string, info: { preview: string; tasksDone: number; tasksTotal: number; thumb?: DrawingThumb | null }) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    touchNote(e.nbDoc, e.id, meOf(this.state), info)
  }

  clearTemplate(noteId: string) {
    const e = this.entryOf(noteId)
    if (e) setNoteFields(e.nbDoc, e.id, { template: null })
  }

  setPinned(noteId: string, pinned: boolean) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    setNoteFields(e.nbDoc, e.id, { pinned })
  }

  setColor(noteId: string, color: NoteColor) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    setNoteFields(e.nbDoc, e.id, { color })
  }

  trashNote(noteId: string) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    setNoteFields(e.nbDoc, e.id, { trashedAt: Date.now() })
    if (this.state.selected === noteId) {
      this.set({ selected: null, screen: homeScreenFor(this.state.view), formatPanel: false })
    }
    this.toast('Nota movida para a lixeira.', 'info', {
      label: 'Desfazer',
      run: () => this.restoreNote(noteId),
    })
  }

  restoreNote(noteId: string) {
    const e = this.entryOf(noteId)
    if (!e || !canEditIn(this.state, e.nb)) return
    setNoteFields(e.nbDoc, e.id, { trashedAt: null })
  }

  async deleteForever(noteIds: string[]) {
    const ids: string[] = []
    for (const id of noteIds) {
      const e = this.entryOf(id)
      if (!e || !canEditIn(this.state, e.nb)) continue
      this.localDeletes.add(id)
      removeNoteEntry(e.nbDoc, e.id)
      ids.push(id)
    }
    if (ids.length) await this.docs.enqueue(() => this.bridge.deleteDocs(ids))
  }

  async emptyTrash() {
    const ids = this.state.notes
      .filter((n) => n.trashedAt !== null && canEditIn(this.state, this.nbMeta.get(notebookDocId(n.notebookId, n.local))))
      .map((n) => n.docId)
    await this.deleteForever(ids)
    this.toast('Lixeira esvaziada.')
  }

  async moveNote(noteId: string, targetNbDocId: string) {
    const src = this.entryOf(noteId)
    const target = this.nbMeta.get(targetNbDocId)
    const targetDoc = this.docs.get(targetNbDocId)
    if (!src || !target || !targetDoc) return
    if (!canEditIn(this.state, src.nb) || !canEditIn(this.state, target)) {
      this.toast('Sem conexão com o computador: não dá para mover agora.', 'error')
      return
    }
    const { doc, ready } = this.docs.open(noteId)
    await ready
    const content = Y.encodeStateAsUpdate(doc)
    this.docs.close(noteId)
    const newNoteId = newId()
    const newDocId = noteDocId(target.id, newNoteId, target.local)
    copyNoteEntry(src.nbDoc, src.id, targetDoc, newNoteId)
    await this.docs.enqueue(() => this.bridge.applyUpdate(newDocId, content))
    if (this.state.selected === noteId) this.set({ selected: newDocId })
    if (this.state.view.kind === 'notebook') this.set({ view: { kind: 'notebook', id: targetNbDocId } })
    this.localDeletes.add(noteId)
    removeNoteEntry(src.nbDoc, src.id)
    await this.docs.enqueue(() => this.bridge.deleteDocs([noteId]))
    this.toast(`Nota movida para "${target.name}".`, 'success')
  }

  private async purgeOldTrash() {
    const limit = Date.now() - TRASH_DAYS * 86_400_000
    const isHub = this.state.info?.role === 'hub'
    const old = this.state.notes.filter(
      (n) => n.trashedAt !== null && n.trashedAt < limit && (isHub || n.local),
    )
    if (old.length) await this.deleteForever(old.map((n) => n.docId))
  }

  // ------------------------------------------------------------ pessoas e aparelhos

  async setMyName(name: string) {
    await this.bridge.setMyName(name)
  }

  // ------------------------------------------------------------ preferências e avisos

  updateSettings(patch: Partial<Settings>) {
    const settings = { ...this.state.settings, ...patch }
    saveSettings(settings)
    this.set({ settings })
  }

  toast(text: string, tone: Toast['tone'] = 'info', action?: Toast['action']) {
    const id = ++this.toastSeq
    this.set({ toasts: [...this.state.toasts, { id, text, tone, action }].slice(-3) })
    setTimeout(() => this.dismissToast(id), action ? 6500 : tone === 'error' ? 6000 : 3800)
  }

  dismissToast(id: number) {
    if (!this.state.toasts.some((t) => t.id === id)) return
    this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) })
  }

  nudge() {
    void this.bridge.nudge().catch(() => {})
  }

  /** Lê a entrada atual (sem esperar o próximo ciclo de atualização). */
  noteEntry(noteId: string): NoteEntry | null {
    const e = this.entryOf(noteId)
    return e ? readNoteEntry(e.nb, e.nbDoc, e.id) : null
  }
}

function toSharedWith(sharing: Sharing): SharedWith | null {
  if (sharing === 'local') return null
  if (sharing === 'all') return 'all'
  if (sharing === 'me') return []
  return sharing
}
