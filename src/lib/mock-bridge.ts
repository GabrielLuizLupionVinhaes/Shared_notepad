// Simulação do núcleo, para usar a interface no navegador (desenvolvimento e
// capturas de tela). Nada aqui vai para o app de verdade.
//
//   ?mock=hub       computador central com conteúdo de exemplo (padrão)
//   ?mock=member    celular conectado à central
//   ?mock=offline   celular sem conexão (somente leitura)
//   ?mock=new       aparelho ainda fora de um grupo
//   &mobile=1       finge ser Android
//   &live=1         a "Ana" edita a lista do mercado e desenha na "Planta da sala" sozinha
//   &bio=0          celular sem digital cadastrada (com mobile=1)
//   &bio=fail       a digital nunca é reconhecida (com mobile=1)

import * as Y from 'yjs'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import type { Bridge } from './bridge'
import { toB64 } from './b64'
import { NOTE_FIELD, countTasks, noteText } from './content'
import { appendPoints, beginStroke, makeThumb, readStrokes } from './drawing'
import { ANA, DEVICES, LIVE_ITEMS, LIVE_STROKES, ME, sampleDocs, samplePeople } from './mock-data'
import { fold, makePreview, parseNoteDocId, parseNotebookDocId } from './model'
import { personColor } from './colors'
import type {
  AppInfo,
  BiometricStatus,
  CoreEvent,
  DeviceInfo,
  InviteInfo,
  InvitePerson,
  PersonInfo,
  Platform,
  SearchHit,
  Status,
} from './types'

type Mode = 'hub' | 'member' | 'offline' | 'new'
type Bio = 'ok' | 'none' | 'fail'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isLocalDoc = (id: string) => id.startsWith('lnb:') || id.startsWith('lnote:')

const FINGERPRINT_SVG =
  '<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#c2562a" stroke-width="1.6" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 3a8 8 0 0 0-8 8v2"/><path d="M20 13v-2a8 8 0 0 0-3-6.2"/>' +
  '<path d="M8 20c1-2 1.5-4.5 1.5-7a2.5 2.5 0 0 1 5 0c0 3-.5 5.5-1.5 8"/>' +
  '<path d="M5 17c.7-1.2 1-2.7 1-4.5a6 6 0 0 1 12 0c0 1.5-.1 3-.4 4.3"/></svg>'

/**
 * No navegador, faz o papel da janela de digital do Android: "Tocar no sensor"
 * confirma e "Digitar a senha" cancela. Sem página (testes de unidade), confirma sozinha.
 */
function fakeBiometricPrompt(reason: string): Promise<boolean> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !document.body) {
    return sleep(300).then(() => true)
  }
  return new Promise((resolve) => {
    const scrim = document.createElement('div')
    scrim.setAttribute('role', 'dialog')
    scrim.setAttribute('aria-modal', 'true')
    scrim.setAttribute('aria-label', 'Digital (simulação)')
    scrim.style.cssText =
      'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-end;justify-content:center;' +
      'background:rgba(0,0,0,.45);font:15px system-ui,sans-serif'
    const card = document.createElement('div')
    card.style.cssText =
      'width:min(420px,100%);background:#fff;color:#1d1b19;border-radius:22px 22px 0 0;padding:24px 22px 18px;' +
      'display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center'
    const title = document.createElement('strong')
    title.textContent = 'Nosso Bloco'
    title.style.fontSize = '17px'
    const text = document.createElement('p')
    text.textContent = reason
    text.style.margin = '0'
    const icon = document.createElement('div')
    icon.innerHTML = FINGERPRINT_SVG
    const note = document.createElement('small')
    note.textContent = 'Simulação: no celular, aqui aparece a janela da digital do Android.'
    note.style.color = '#6b645c'
    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;gap:10px;width:100%;margin-top:6px'
    const button = (label: string, primary: boolean) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.style.cssText =
        `flex:1;height:46px;border-radius:12px;border:1px solid ${primary ? '#c2562a' : '#d9d2c8'};` +
        `background:${primary ? '#c2562a' : '#fff'};color:${primary ? '#fff' : '#1d1b19'};font:inherit;font-weight:600;cursor:pointer`
      return b
    }
    const cancel = button('Digitar a senha', false)
    const ok = button('Tocar no sensor', true)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      done(false)
    }
    const done = (v: boolean) => {
      window.removeEventListener('keydown', onKey, true)
      scrim.remove()
      resolve(v)
    }
    cancel.onclick = () => done(false)
    ok.onclick = () => done(true)
    window.addEventListener('keydown', onKey, true)
    actions.append(cancel, ok)
    card.append(title, text, icon, note, actions)
    scrim.append(card)
    document.body.append(scrim)
    ok.focus()
  })
}

export class MockBridge implements Bridge {
  readonly kind = 'mock' as const
  private docs = new Map<string, Y.Doc>()
  private handlers = new Set<(e: CoreEvent) => void>()
  private info: AppInfo
  private st: Status
  private people: PersonInfo[] = []
  private autostartOn = true
  private liveTimer: ReturnType<typeof setInterval> | null = null
  private drawTimer: ReturnType<typeof setInterval> | null = null

  private constructor(
    private mode: Mode,
    private readonly plat: Platform,
    private readonly live: boolean,
    private readonly bio: Bio = 'ok',
  ) {
    this.info = { role: 'none', group: null, me: null, deviceId: 'd-este', appVersion: '1.0.0' }
    this.st = {
      role: 'none',
      connection: 'offline',
      lastSyncAt: null,
      onlineDevices: [],
      pending: 0,
      lastError: null,
    }
    if (mode !== 'new') this.setup(mode)
  }

  static fromUrl(search: string): MockBridge {
    const p = new URLSearchParams(search)
    const m = p.get('mock')
    const mode: Mode = m === 'member' || m === 'offline' || m === 'new' ? m : 'hub'
    const mobile = p.get('mobile') === '1'
    const b = p.get('bio')
    const bio: Bio = b === '0' ? 'none' : b === 'fail' ? 'fail' : 'ok'
    return new MockBridge(mode, mobile ? 'android' : 'windows', p.get('live') === '1', bio)
  }

  /**
   * `seedLocal`: cria também o bloco de exemplo "Só neste…". Ao entrar num
   * grupo de novo, como no núcleo, os blocos daqui que ficaram continuam e
   * nenhum de exemplo aparece.
   */
  private setup(mode: Exclude<Mode, 'new'>, seedLocal = true) {
    const now = Date.now()
    const group = { id: 'g-casa', name: 'Nossa casa', hubId: 'hub-mock' }
    if (mode === 'hub') {
      this.info = {
        role: 'hub',
        group,
        me: { id: DEVICES.pc, name: 'Computador', personId: ME.id, personName: ME.name },
        deviceId: DEVICES.pc,
        appVersion: '1.0.0',
      }
      this.people = samplePeople(now, { anaPhone: true, myPhone: true })
      this.st = {
        role: 'hub',
        connection: 'connected',
        lastSyncAt: now,
        onlineDevices: [DEVICES.anaPhone, DEVICES.myPhone],
        pending: 0,
        lastError: null,
      }
    } else {
      this.info = {
        role: 'member',
        group,
        me: { id: DEVICES.myPhone, name: 'Celular do Lucas', personId: ME.id, personName: ME.name },
        deviceId: DEVICES.myPhone,
        appVersion: '1.0.0',
      }
      const online = mode === 'member'
      this.people = samplePeople(now, { anaPhone: online, myPhone: true })
      this.st = {
        role: 'member',
        connection: online ? 'connected' : 'offline',
        lastSyncAt: online ? now : now - 2 * 3_600_000 - 13 * 60_000,
        onlineDevices: online ? [DEVICES.anaPhone] : [],
        pending: 0,
        lastError: online ? null : 'Sem conexão com o computador.',
      }
    }
    const kept = seedLocal ? [] : [...this.docs].filter(([k]) => isLocalDoc(k))
    this.docs = sampleDocs(now, { includeLocal: seedLocal })
    for (const [k, d] of kept) this.docs.set(k, d)
    if (this.live && mode !== 'offline') this.startLive()
  }

  // ------------------------------------------------------------ eventos

  private emit(e: CoreEvent) {
    for (const h of this.handlers) h(e)
  }

  private emitStatus() {
    this.emit({ type: 'status', ...this.st })
  }

  onEvent(handler: (e: CoreEvent) => void) {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  /** Testes e capturas: finge um evento vindo do núcleo (por exemplo, a janela indo para a bandeja). */
  simulate(e: CoreEvent) {
    this.emit(e)
  }

  // ------------------------------------------------------------ básico

  platform() {
    return Promise.resolve(this.plat)
  }
  appInfo() {
    return Promise.resolve(structuredClone(this.info))
  }
  status() {
    return Promise.resolve({ ...this.st })
  }
  members() {
    return Promise.resolve(structuredClone(this.people))
  }

  async createGroup(groupName: string, personName: string, deviceName: string) {
    await sleep(400)
    const person = { id: 'p-eu', name: personName.trim() || 'Eu' }
    const device: DeviceInfo = {
      id: 'd-este',
      name: deviceName.trim() || 'Computador',
      personId: person.id,
      personName: person.name,
    }
    this.info = {
      role: 'hub',
      group: { id: 'g-novo', name: groupName.trim() || 'Nosso grupo', hubId: 'hub-mock' },
      me: device,
      deviceId: device.id,
      appVersion: '1.0.0',
    }
    this.people = [
      {
        id: person.id,
        name: person.name,
        devices: [{ id: device.id, name: device.name, online: true, lastSeen: Date.now(), isHub: true }],
      },
    ]
    this.st = { ...this.st, role: 'hub', connection: 'connected', lastSyncAt: Date.now() }
    this.emitStatus()
    return structuredClone(this.info)
  }

  async joinGroup(code: string, deviceName: string) {
    await sleep(900)
    const c = code.replace(/\s+/g, '')
    if (!c.startsWith('NB1-') || c.length < 12) {
      throw new Error('Este código não é um convite do Nosso Bloco. Confira se copiou ele inteiro.')
    }
    this.setup('member', false)
    if (this.info.me) this.info.me.name = deviceName.trim() || this.info.me.name
    this.emitStatus()
    return structuredClone(this.info)
  }

  async leaveGroup() {
    await sleep(300)
    this.stopLive()
    // Como o núcleo (wipe_group): os blocos "Só neste…" ficam guardados.
    for (const k of [...this.docs.keys()]) if (!isLocalDoc(k)) this.docs.delete(k)
    this.people = []
    this.info = { role: 'none', group: null, me: null, deviceId: 'd-este', appVersion: '1.0.0' }
    this.st = { role: 'none', connection: 'offline', lastSyncAt: null, onlineDevices: [], pending: 0, lastError: null }
  }

  // ------------------------------------------------------------ documentos

  async loadDoc(doc: string) {
    const d = this.docs.get(doc)
    return d ? Y.encodeStateAsUpdate(d) : Y.encodeStateAsUpdate(new Y.Doc())
  }

  async applyUpdate(doc: string, update: Uint8Array) {
    if (this.info.role === 'none') throw new Error('Este aparelho não está em um grupo.')
    let d = this.docs.get(doc)
    if (!d) {
      d = new Y.Doc()
      this.docs.set(doc, d)
    }
    Y.applyUpdate(d, update, 'ui')
    const synced = doc.startsWith('nb:') || doc.startsWith('note:')
    if (synced && this.info.role === 'member') {
      if (this.st.connection === 'connected') this.st.lastSyncAt = Date.now()
      else {
        this.st.pending++
        this.emitStatus()
      }
    }
  }

  async listDocs(prefix: string) {
    return [...this.docs.keys()].filter((k) => k.startsWith(prefix))
  }

  async deleteDocs(ids: string[]) {
    const removed: string[] = []
    for (const id of ids) {
      const nb = parseNotebookDocId(id)
      if (nb) {
        const prefix = nb.local ? `lnote:${nb.id}:` : `note:${nb.id}:`
        for (const k of [...this.docs.keys()]) {
          if (k.startsWith(prefix)) {
            this.docs.delete(k)
            removed.push(k)
          }
        }
      }
      if (this.docs.delete(id) || parseNoteDocId(id)) removed.push(id)
    }
    if (removed.length) this.emit({ type: 'docsChanged', added: [], removed })
  }

  async sendAwareness(_doc: string, _data: Uint8Array) {}

  async search(query: string): Promise<SearchHit[]> {
    const q = fold(query.trim())
    if (!q) return []
    const hits: SearchHit[] = []
    for (const [id, d] of this.docs) {
      if (!parseNoteDocId(id)) continue
      const text = noteText(d).replace(/\n/g, ' ')
      const i = fold(text).indexOf(q)
      if (i < 0) continue
      const start = Math.max(0, i - 40)
      const end = Math.min(text.length, i + q.length + 40)
      hits.push({
        doc: id,
        snippet: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
      })
    }
    return hits
  }

  async nudge() {
    if (this.mode !== 'offline' || this.st.connection === 'connecting') return
    this.st = { ...this.st, connection: 'connecting' }
    this.emitStatus()
    await sleep(1500)
    this.st = { ...this.st, connection: 'offline', lastError: 'Não foi possível alcançar o computador.' }
    this.emitStatus()
  }

  // ------------------------------------------------------------ pessoas

  async createInvite(person: InvitePerson): Promise<InviteInfo> {
    if (this.info.role !== 'hub') throw new Error('Só o computador pode convidar.')
    await sleep(500)
    const bytes = crypto.getRandomValues(new Uint8Array(150))
    const code = 'NB1-' + toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const personName =
      person.kind === 'new' ? person.value.trim() : (this.people.find((p) => p.id === person.value)?.name ?? '?')
    if (this.live) {
      setTimeout(() => {
        const newPerson =
          person.kind === 'new'
            ? { id: 'p-' + Math.random().toString(36).slice(2, 8), name: personName, devices: [] }
            : this.people.find((p) => p.id === person.value)
        if (!newPerson) return
        if (!this.people.includes(newPerson)) this.people.push(newPerson)
        const dev = {
          id: 'd-' + Math.random().toString(36).slice(2, 8),
          name: `Celular de ${personName}`,
          online: true,
          lastSeen: Date.now(),
          isHub: false,
        }
        newPerson.devices.push(dev)
        this.emit({
          type: 'deviceJoined',
          device: { id: dev.id, name: dev.name, personId: newPerson.id, personName: newPerson.name },
        })
        this.emit({ type: 'members', people: structuredClone(this.people) })
      }, 7000)
    }
    return { code, expiresAt: Date.now() + 15 * 60_000, personName }
  }

  async revokeDevice(deviceId: string) {
    for (const p of this.people) p.devices = p.devices.filter((d) => d.id !== deviceId)
    this.emit({ type: 'members', people: structuredClone(this.people) })
  }

  async renameDevice(deviceId: string, name: string) {
    for (const p of this.people) for (const d of p.devices) if (d.id === deviceId) d.name = name.trim()
    this.emit({ type: 'members', people: structuredClone(this.people) })
  }

  async renamePerson(personId: string, name: string) {
    const p = this.people.find((x) => x.id === personId)
    if (p) p.name = name.trim()
    if (this.info.me?.personId === personId) this.info.me.personName = name.trim()
    this.emit({ type: 'members', people: structuredClone(this.people) })
  }

  async setMyName(name: string) {
    if (this.info.role === 'member' && this.st.connection !== 'connected') {
      throw new Error('Sem conexão com o computador. Tente de novo quando conectar.')
    }
    const me = this.info.me
    if (me) await this.renamePerson(me.personId, name)
  }

  // ------------------------------------------------------------ aparelho

  canScanQr() {
    return this.plat === 'android'
  }
  async scanQr() {
    await sleep(800)
    return 'NB1-codigo-de-exemplo-lido-pela-camera'
  }
  autostart = {
    supported: () => this.plat === 'windows',
    isEnabled: async () => this.autostartOn,
    set: async (enabled: boolean) => {
      this.autostartOn = enabled
    },
  }
  biometric = {
    status: async (): Promise<BiometricStatus> => {
      if (this.plat !== 'android') return { available: false, reason: 'unsupported' }
      if (this.bio === 'none') return { available: false, reason: 'not-enrolled' }
      return { available: true, reason: 'ok' }
    },
    authenticate: async (reason: string) => {
      if (this.plat !== 'android' || this.bio === 'none') return false
      if (this.bio === 'fail') {
        await sleep(300)
        return false
      }
      return fakeBiometricPrompt(reason)
    },
  }
  async onBackButton() {
    return () => {}
  }

  // ------------------------------------------------------------ "Ana" ao vivo

  private startLive() {
    const docId = 'note:casa:mercado'
    const nbId = 'nb:casa'
    const anaDoc = new Y.Doc()
    const aw = new Awareness(anaDoc)
    let step = 0
    const tick = () => {
      const note = this.docs.get(docId)
      const nb = this.docs.get(nbId)
      if (!note || !nb) return
      const frag = note.getXmlFragment(NOTE_FIELD)
      const list = frag.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === 'taskList') as
        | Y.XmlElement
        | undefined
      if (!list) return
      let caret: Y.XmlText | null = null
      const before = Y.encodeStateVector(note)
      note.transact(() => {
        if (step % 2 === 0 && step / 2 < LIVE_ITEMS.length) {
          const text = new Y.XmlText()
          text.insert(0, LIVE_ITEMS[step / 2])
          const p = new Y.XmlElement('paragraph')
          p.insert(0, [text])
          const item = new Y.XmlElement<{ checked: boolean }>('taskItem')
          item.setAttribute('checked', false)
          item.insert(0, [p])
          list.insert(list.length, [item as unknown as Y.XmlElement])
          caret = text
        } else {
          const items = list.toArray() as Y.XmlElement<{ checked: boolean }>[]
          const open = items.filter((i) => i.getAttribute('checked') !== true)
          const target = open[step % Math.max(1, open.length)]
          if (target) {
            target.setAttribute('checked', true)
            const t = (target.firstChild as Y.XmlElement | null)?.firstChild
            if (t instanceof Y.XmlText) caret = t
          }
        }
      }, 'ana')
      step++
      const update = Y.encodeStateAsUpdate(note, before)
      this.emit({ type: 'docUpdate', doc: docId, update: toB64(update) })

      // Entrada no bloco: quem editou, resumo e progresso.
      const nbBefore = Y.encodeStateVector(nb)
      const [done, total] = countTasks(note)
      nb.transact(() => {
        const entry = nb.getMap('notes').get('mercado') as Y.Map<unknown> | undefined
        if (!entry) return
        entry.set('updatedAt', Date.now())
        entry.set('updatedBy', ANA.name)
        entry.set('updatedById', ANA.id)
        entry.set('preview', makePreview(noteText(note)))
        entry.set('tasksDone', done)
        entry.set('tasksTotal', total)
      }, 'ana')
      this.emit({ type: 'docUpdate', doc: nbId, update: toB64(Y.encodeStateAsUpdate(nb, nbBefore)) })

      // Presença: cursor da Ana no item que ela mexeu.
      const c = caret as Y.XmlText | null
      if (c) {
        const pos = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(c, c.length))
        aw.setLocalState({ user: { name: ANA.name, color: personColor(ANA.id) }, cursor: { anchor: pos, head: pos } })
        this.emit({
          type: 'awareness',
          doc: docId,
          data: toB64(encodeAwarenessUpdate(aw, [anaDoc.clientID])),
        })
      }
    }
    this.liveTimer = setInterval(tick, 4000)
    setTimeout(tick, 1500)
    this.startLiveDrawing()
  }

  /** A "Ana" desenha na "Planta da sala": o traço cresce aos poucos e o dedo dela aparece com o nome. */
  private startLiveDrawing() {
    const docId = 'note:casa:planta'
    const nbId = 'nb:casa'
    const aw = new Awareness(new Y.Doc())
    const user = { name: ANA.name, color: personColor(ANA.id) }
    const sendPresence = (cursor: { x: number; y: number } | null) => {
      aw.setLocalState({ user, cursor })
      this.emit({ type: 'awareness', doc: docId, data: toB64(encodeAwarenessUpdate(aw, [aw.clientID])) })
    }
    let si = 0
    let pi = 0
    let map: Y.Map<unknown> | null = null
    let wait = 30 // ~2,4 s antes do primeiro traço
    const tick = () => {
      const note = this.docs.get(docId)
      const nb = this.docs.get(nbId)
      if (!note || !nb) return
      if (wait > 0) {
        wait--
        return
      }
      const stroke = LIVE_STROKES[si]
      if (!stroke) {
        sendPresence(null)
        if (this.drawTimer) clearInterval(this.drawTimer)
        this.drawTimer = null
        return
      }
      const chunk = stroke.pts.slice(pi, pi + 9) // 3 pontos a cada 80 ms
      pi += chunk.length
      const before = Y.encodeStateVector(note)
      if (!map) map = beginStroke(note, { by: ANA.id, tool: stroke.tool, color: stroke.color, size: stroke.size, pressure: false }, chunk, 'ana')
      else appendPoints(note, map, chunk, 'ana')
      this.emit({ type: 'docUpdate', doc: docId, update: toB64(Y.encodeStateAsUpdate(note, before)) })
      sendPresence({ x: Math.round(chunk[chunk.length - 3]), y: Math.round(chunk[chunk.length - 2]) })
      if (pi < stroke.pts.length) return
      // Traço pronto: a entrada no bloco ganha a miniatura nova e "editado pela Ana".
      map = null
      pi = 0
      si++
      wait = si < LIVE_STROKES.length ? 12 : 18
      const nbBefore = Y.encodeStateVector(nb)
      nb.transact(() => {
        const entry = nb.getMap('notes').get('planta') as Y.Map<unknown> | undefined
        if (!entry) return
        entry.set('updatedAt', Date.now())
        entry.set('updatedBy', ANA.name)
        entry.set('updatedById', ANA.id)
        entry.set('thumb', makeThumb(readStrokes(note)))
      }, 'ana')
      this.emit({ type: 'docUpdate', doc: nbId, update: toB64(Y.encodeStateAsUpdate(nb, nbBefore)) })
    }
    this.drawTimer = setInterval(tick, 80)
  }

  /** Para as checagens de tela: outra pessoa muda um documento, e o app recebe a mudança como vinda de fora. */
  remoteEdit(doc: string, edit: (d: Y.Doc) => void) {
    const d = this.docs.get(doc)
    if (!d) return
    const before = Y.encodeStateVector(d)
    d.transact(() => edit(d), 'ana')
    this.emit({ type: 'docUpdate', doc, update: toB64(Y.encodeStateAsUpdate(d, before)) })
  }

  private stopLive() {
    if (this.liveTimer) clearInterval(this.liveTimer)
    this.liveTimer = null
    if (this.drawTimer) clearInterval(this.drawTimer)
    this.drawTimer = null
  }
}
