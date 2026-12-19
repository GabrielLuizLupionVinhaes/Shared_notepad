import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { MockBridge } from '../lib/mock-bridge'
import { noteText } from '../lib/content'
import { loadSettings, saveSettings } from '../lib/settings'
import { PBKDF2_ITER, loadLock } from '../lib/lock'
import { statusSummary } from '../components/Status'
import { sharingText } from '../components/NoteList'
import {
  AppStore,
  canCreateNote,
  canEditIn,
  canShare,
  defaultNoteNotebook,
  defaultShared,
  isAtRoot,
  isReadOnlyOffline,
  noteTargets,
  shareLabel,
  whoSees,
} from './store'

const tick = () => new Promise((r) => setTimeout(r, 0))

async function ready(mode: string) {
  const bridge = MockBridge.fromUrl(`?mock=${mode}`)
  const store = new AppStore(bridge)
  await store.init()
  return { bridge, store }
}

/** Lê o documento como o núcleo guardou. */
async function coreDoc(bridge: MockBridge, id: string) {
  const d = new Y.Doc()
  Y.applyUpdate(d, await bridge.loadDoc(id))
  return d
}

describe('AppStore', () => {
  it('abre a central com os blocos e notas', async () => {
    const { store } = await ready('hub')
    const s = store.getState()
    expect(s.phase).toBe('ready')
    expect(s.notebooks.map((n) => n.name)).toEqual([
      'Casa',
      'Presentes de Natal',
      'Receitas',
      'Viagem de fim de ano',
      'Rascunhos',
    ])
    expect(s.notes.find((n) => n.title === 'Lista do mercado')).toMatchObject({ pinned: true, tasksDone: 3, tasksTotal: 7 })
    expect(canEditIn(s, s.notebooks[0])).toBe(true)
  })

  it('aparelho novo vai para as boas-vindas', async () => {
    const { store } = await ready('new')
    expect(store.getState().phase).toBe('onboarding')
  })

  it('celular sem conexão fica só leitura, menos no bloco particular', async () => {
    const { store } = await ready('offline')
    const s = store.getState()
    expect(isReadOnlyOffline(s)).toBe(true)
    const shared = s.notebooks.find((n) => !n.local)!
    const local = s.notebooks.find((n) => n.local)!
    expect(canEditIn(s, shared)).toBe(false)
    expect(canEditIn(s, local)).toBe(true)
    expect(store.createNoteIn(shared.docId)).toBeNull()
    expect(store.createNoteIn(local.docId)).not.toBeNull()

    store.updateSettings({ offlineEditing: true })
    expect(canEditIn(store.getState(), shared)).toBe(true)
    store.updateSettings({ offlineEditing: false })
  })

  it('cria bloco e nota e grava no núcleo', async () => {
    const { bridge, store } = await ready('hub')
    const nb = await store.createNotebook({ name: 'Mercado', color: 'green', sharing: 'all' })
    const noteId = store.createNoteIn(nb)!
    store.setTitle(noteId, 'Feira de sábado')
    await store.docs.flushed()
    await tick()
    const s = store.getState()
    expect(s.selected).toBe(noteId)
    expect(s.notes.find((n) => n.docId === noteId)?.title).toBe('Feira de sábado')
    const saved = await coreDoc(bridge, nb)
    expect(saved.getMap('meta').get('name')).toBe('Mercado')
    expect(saved.getMap('meta').get('sharedWith')).toBe('all')
  })

  it('lixeira: mover, restaurar e apagar de vez', async () => {
    const { bridge, store } = await ready('hub')
    const note = store.getState().notes.find((n) => n.title === 'Contas de dezembro')!
    store.trashNote(note.docId)
    await tick()
    expect(store.getState().notes.find((n) => n.docId === note.docId)?.trashedAt).not.toBeNull()
    store.restoreNote(note.docId)
    await tick()
    expect(store.getState().notes.find((n) => n.docId === note.docId)?.trashedAt).toBeNull()

    await store.deleteForever([note.docId])
    await tick()
    expect(store.getState().notes.find((n) => n.docId === note.docId)).toBeUndefined()
    expect(await bridge.listDocs(note.docId)).toEqual([])
  })

  it('move a nota com o conteúdo para outro bloco', async () => {
    const { bridge, store } = await ready('hub')
    const s = store.getState()
    const note = s.notes.find((n) => n.title === 'Bolo de cenoura da vó')!
    const target = s.notebooks.find((n) => n.name === 'Casa')!
    store.selectNote(note.docId)
    await store.moveNote(note.docId, target.docId)
    await tick()
    const after = store.getState()
    const moved = after.notes.find((n) => n.title === 'Bolo de cenoura da vó')!
    expect(moved.notebookId).toBe(target.id)
    expect(after.selected).toBe(moved.docId)
    expect(await bridge.listDocs(note.docId)).toEqual([])
    expect(noteText(await coreDoc(bridge, moved.docId))).toContain('3 cenouras médias')
  })

  it('bloco removido em outro aparelho some da tela', async () => {
    const { bridge, store } = await ready('hub')
    const viagem = store.getState().notebooks.find((n) => n.name === 'Viagem de fim de ano')!
    store.showView({ kind: 'notebook', id: viagem.docId })
    await bridge.deleteDocs([viagem.docId])
    await tick()
    const s = store.getState()
    expect(s.notebooks.find((n) => n.docId === viagem.docId)).toBeUndefined()
    expect(s.view).toEqual({ kind: 'all' })
    expect(s.screen).toBe('home')
  })

  it('bloco padrão da nota nova segue a ordem da spec', async () => {
    const { store } = await ready('hub')
    const byName = (name: string) => store.getState().notebooks.find((n) => n.name === name)!
    expect(defaultNoteNotebook(store.getState())?.name).toBe('Casa')
    store.showView({ kind: 'notebook', id: byName('Receitas').docId })
    expect(defaultNoteNotebook(store.getState())?.name).toBe('Receitas')
    store.createNoteIn(byName('Viagem de fim de ano').docId)
    store.showView({ kind: 'all' })
    expect(defaultNoteNotebook(store.getState())?.name).toBe('Viagem de fim de ano')
  })

  it('sem conexão: nota nova só em bloco do celular', async () => {
    const { store } = await ready('offline')
    const s = store.getState()
    expect(canCreateNote(s)).toBe(true)
    expect(defaultNoteNotebook(s)?.name).toBe('Rascunhos')
    const casa = s.notebooks.find((n) => n.name === 'Casa')!
    store.showView({ kind: 'notebook', id: casa.docId })
    expect(canCreateNote(store.getState())).toBe(false)
    store.showView({ kind: 'trash' })
    expect(canCreateNote(store.getState())).toBe(false)
  })

  it('sem conexão e sem bloco do celular: "Nova nota" cria o bloco "Neste celular"', async () => {
    const { bridge, store } = await ready('offline&mobile=1')
    await bridge.deleteDocs(await bridge.listDocs('lnb:'))
    await tick()
    expect(store.getState().notebooks.some((n) => n.local)).toBe(false)
    expect(canCreateNote(store.getState())).toBe(true)
    expect(await store.createNoteAuto({ shared: false })).not.toBeNull()
    expect(store.getState().notebooks.find((n) => n.local)?.name).toBe('Neste celular')
  })

  it('voltar desfaz na ordem certa', async () => {
    const { store } = await ready('member')
    const s0 = store.getState()
    const casa = s0.notebooks.find((n) => n.name === 'Casa')!
    const nota = s0.notes.find((n) => n.title === 'Lista do mercado')!
    store.showView({ kind: 'notebook', id: casa.docId })
    store.selectNote(nota.docId)
    store.setFormatPanel(true)
    store.openDialog({ kind: 'move', noteDocId: nota.docId })

    expect(store.back()).toBe(true)
    expect(store.getState()).toMatchObject({ dialog: null, formatPanel: true, screen: 'note' })
    expect(store.back()).toBe(true)
    expect(store.getState()).toMatchObject({ formatPanel: false, screen: 'note' })
    expect(store.back()).toBe(true)
    expect(store.getState()).toMatchObject({ screen: 'home', selected: null, view: { kind: 'notebook', id: casa.docId } })

    store.openDrawer()
    expect(store.back()).toBe(true)
    expect(store.getState().drawer).toBe(false)
    store.setQuery('mercado')
    expect(store.back()).toBe(true)
    expect(store.getState().query).toBe('')
    expect(isAtRoot(store.getState())).toBe(false)
    expect(store.back()).toBe(true)
    expect(store.getState().view).toEqual({ kind: 'all' })
    expect(isAtRoot(store.getState())).toBe(true)
    expect(store.back()).toBe(false)
  })

  it('lixeira volta para o início em Todas', async () => {
    const { store } = await ready('hub')
    store.showView({ kind: 'trash' })
    expect(store.getState().screen).toBe('list')
    expect(store.back()).toBe(true)
    expect(store.getState()).toMatchObject({ screen: 'home', view: { kind: 'all' } })
  })

  it('lembra a barra recolhida', async () => {
    const { store } = await ready('hub')
    expect(store.getState().settings.sidebarCollapsed).toBe(false)
    store.toggleSidebar()
    expect(store.getState().settings.sidebarCollapsed).toBe(true)
    store.toggleSidebar()
    expect(store.getState().settings.sidebarCollapsed).toBe(false)
  })

  it('criar grupo deixa um bloco de boas-vindas', async () => {
    const { bridge, store } = await ready('new')
    await store.createGroup('Família', 'Lucas', 'Computador')
    await store.docs.flushed()
    await tick()
    const s = store.getState()
    expect(s.phase).toBe('ready')
    expect(s.notebooks.map((n) => n.name)).toEqual(['Geral'])
    const welcome = s.notes[0]
    expect(welcome.title).toBe('Bem-vindo ao Nosso Bloco')
    expect(welcome.tasksTotal).toBe(3)
    expect(noteText(await coreDoc(bridge, welcome.docId))).toContain('Primeiros passos')
  })

  it('busca chega pelo núcleo', async () => {
    const { store } = await ready('hub')
    store.setQuery('cenoura')
    await new Promise((r) => setTimeout(r, 300))
    expect(store.getState().hits.map((h) => h.doc)).toContain('note:receitas:bolo')
  })
})

describe('nota compartilhada ou pessoal', () => {
  const names = (list: { name: string }[]) => list.map((n) => n.name).sort()

  it('destinos da nota nova seguem a caixinha', async () => {
    const s = (await ready('hub')).store.getState()
    expect(names(noteTargets(s, true))).toEqual(['Casa', 'Receitas', 'Viagem de fim de ano'])
    expect(names(noteTargets(s, false))).toEqual(['Presentes de Natal', 'Rascunhos'])
    expect(canShare(s)).toBe(true)
  })

  it('caixinha começa como o bloco aberto', async () => {
    const { store } = await ready('hub')
    const byName = (name: string) => store.getState().notebooks.find((n) => n.name === name)!
    expect(defaultShared(store.getState())).toBe(true)
    store.showView({ kind: 'notebook', id: byName('Presentes de Natal').docId })
    expect(defaultShared(store.getState())).toBe(false)
    store.showView({ kind: 'notebook', id: byName('Receitas').docId })
    expect(defaultShared(store.getState())).toBe(true)
  })

  it('nota pessoal sem bloco pessoal cria "Minhas notas"', async () => {
    const { store, bridge } = await ready('hub')
    for (const name of ['Presentes de Natal', 'Rascunhos']) {
      await store.deleteNotebook(store.getState().notebooks.find((n) => n.name === name)!.docId)
    }
    await tick()
    expect(noteTargets(store.getState(), false)).toEqual([])
    const first = await store.createNoteAuto({ shared: false })
    await tick()
    const mine = store.getState().notebooks.filter((n) => n.name === 'Minhas notas')
    expect(mine).toHaveLength(1)
    expect(mine[0].local).toBe(false)
    expect(mine[0].sharedWith).toEqual([])
    expect(first).toContain(mine[0].id)
    await store.createNoteAuto({ shared: false })
    await tick()
    expect(store.getState().notebooks.filter((n) => n.name === 'Minhas notas')).toHaveLength(1)
    expect(store.getState().notes.filter((n) => n.notebookId === mine[0].id)).toHaveLength(2)
    expect((await bridge.listDocs('nb:')).some((id) => id.includes(mine[0].id))).toBe(true)
  })

  it('nota compartilhada vai para o bloco escolhido', async () => {
    const { store } = await ready('hub')
    const receitas = store.getState().notebooks.find((n) => n.name === 'Receitas')!
    const id = await store.createNoteAuto({ shared: true, nbDocId: receitas.docId })
    expect(id).toContain(receitas.id)
    const pessoal = store.getState().notebooks.find((n) => n.name === 'Presentes de Natal')!
    // Bloco que não combina com a caixinha não serve: vai para um compartilhado.
    const other = await store.createNoteAuto({ shared: true, nbDocId: pessoal.docId })
    expect(other).not.toContain(pessoal.id)
  })

  it('sem conexão: só pessoal, em bloco deste celular', async () => {
    const { store } = await ready('offline&mobile=1')
    const s = store.getState()
    expect(canShare(s)).toBe(false)
    expect(defaultShared(s)).toBe(false)
    expect(names(noteTargets(s, false))).toEqual(['Rascunhos'])
    expect(noteTargets(s, true)).toEqual([])
    await store.deleteNotebook(s.notebooks.find((n) => n.name === 'Rascunhos')!.docId)
    await tick()
    const id = await store.createNoteAuto({ shared: true })
    await tick()
    const here = store.getState().notebooks.find((n) => n.name === 'Neste celular')
    expect(here?.local).toBe(true)
    expect(id).toContain(here!.id)
  })

  it('quem vê', async () => {
    const hub = (await ready('hub')).store.getState()
    const byName = (name: string) => hub.notebooks.find((n) => n.name === name)!
    expect(shareLabel(hub)).toBe('Compartilhar com Ana')
    expect(whoSees(hub, byName('Casa'), true)).toBe('Ana também vê e edita.')
    expect(whoSees(hub, byName('Presentes de Natal'), false)).toBe('Só você vê.')
    const phone = (await ready('member&mobile=1')).store.getState()
    expect(whoSees(phone, phone.notebooks.find((n) => n.local)!, false)).toBe('Fica só neste celular.')
  })

  it('deixar só para mim move para um bloco pessoal', async () => {
    const { store } = await ready('hub')
    const mercado = store.getState().notes.find((n) => n.title === 'Lista do mercado')!
    const presentes = store.getState().notebooks.find((n) => n.name === 'Presentes de Natal')!
    await store.moveNote(mercado.docId, presentes.docId)
    const moved = store.getState().notes.find((n) => n.title === 'Lista do mercado')!
    expect(moved.notebookId).toBe(presentes.id)
  })
})

describe('palavras da interface', () => {
  it('textos de conexão sem "central"', async () => {
    const now = Date.now()
    const hub = statusSummary((await ready('hub')).store.getState(), now)
    const member = statusSummary((await ready('member')).store.getState(), now)
    const offline = statusSummary((await ready('offline')).store.getState(), now)
    expect(hub.text).toMatch(/^Ligado/)
    expect(member.text).toBe('Conectado ao computador')
    expect(offline.text).toMatch(/^Sem conexão/)
    expect(JSON.stringify([hub, member, offline])).not.toMatch(/central/i)
  })

  it('legendas de quem vê usam palavras simples', async () => {
    const pc = (await ready('hub')).store.getState()
    const byName = (name: string) => pc.notebooks.find((n) => n.name === name)!
    expect(sharingText(pc, byName('Casa'))).toBe('Para todos')
    expect(sharingText(pc, byName('Rascunhos'))).toBe('Só neste computador')
    const phone = (await ready('offline&mobile=1')).store.getState()
    expect(sharingText(phone, phone.notebooks.find((n) => n.local)!)).toBe('Só neste celular')
  })

  it('bloco de duas pessoas diz "Ana e você", com "você" no fim e minúsculo', async () => {
    const app = (await ready('member')).store.getState()
    const me = app.info!.me!.personId
    const ana = app.people.find((p) => p.name === 'Ana')!.id
    const base = app.notebooks.find((n) => n.name === 'Casa')!
    expect(sharingText(app, { ...base, createdBy: me, sharedWith: [ana] })).toBe('Ana e você')
    expect(sharingText(app, { ...base, createdBy: ana, sharedWith: [me] })).toBe('Ana e você')
  })

  it('aviso de bloco sem conexão diz o aparelho certo', async () => {
    const { store } = await ready('offline&mobile=1')
    await expect(store.createNotebook({ name: 'Pets', color: 'blue', sharing: 'all' })).rejects.toThrow(/só neste celular/i)
  })
})

describe('preferências', () => {
  it('guardam a barra recolhida e o último bloco, recusando valores estranhos', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    })
    try {
      saveSettings({ theme: 'dark', offlineEditing: false, sidebarCollapsed: true, lastNotebook: 'nb:casa' })
      expect(loadSettings()).toEqual({ theme: 'dark', offlineEditing: false, sidebarCollapsed: true, lastNotebook: 'nb:casa' })
      saved.set('nb.settings.v1', JSON.stringify({ sidebarCollapsed: 'sim', lastNotebook: 42 }))
      expect(loadSettings()).toMatchObject({ sidebarCollapsed: false, lastNotebook: null })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('bloqueio do app', () => {
  const saved = new Map<string, string>()
  beforeEach(() => {
    saved.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
      removeItem: (k: string) => void saved.delete(k),
    })
    AppStore.lockIter = 1000
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    AppStore.lockIter = PBKDF2_ITER
  })

  /** Finge o `document` do navegador para simular o app saindo de vista. */
  function fakeDocument() {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as 'visible' | 'hidden' })
    vi.stubGlobal('document', doc)
    const set = (v: 'visible' | 'hidden') => {
      doc.visibilityState = v
      doc.dispatchEvent(new Event('visibilitychange'))
    }
    return { hide: () => set('hidden'), show: () => set('visible') }
  }

  it('começa destrancado e sem bloqueio', async () => {
    const { store } = await ready('hub')
    expect(store.getState()).toMatchObject({ locked: false, lock: { enabled: false, biometric: false } })
  })

  it('ligado: começa trancado no próximo início', async () => {
    const { store } = await ready('hub')
    await expect(store.enableLock('12')).rejects.toThrow(/4 caracteres/)
    await store.enableLock('2468')
    expect(store.getState()).toMatchObject({ locked: false, lock: { enabled: true, numeric: true, biometric: false } })
    const again = new AppStore(MockBridge.fromUrl('?mock=hub'))
    expect(again.getState().locked).toBe(true)
    await again.init()
    expect(again.getState()).toMatchObject({ locked: true, phase: 'ready', lock: { enabled: true } })
  })

  it('tranca ao sair do app', async () => {
    const screen = fakeDocument()
    const { store, bridge } = await ready('member&mobile=1')
    screen.hide()
    expect(store.getState().locked).toBe(false) // sem bloqueio ligado, nada muda
    screen.show()
    await store.enableLock('2468')
    screen.hide()
    expect(store.getState().locked).toBe(true)
    // PC: a janela escondida na bandeja avisa pelo núcleo.
    expect(await store.unlockWithPassword('2468')).toBe('ok')
    bridge.simulate({ type: 'hidden' })
    expect(store.getState().locked).toBe(true)
  })

  it('senha certa destranca; errada não', async () => {
    const { store } = await ready('hub')
    await store.enableLock('2468')
    store.lockNow()
    expect(await store.unlockWithPassword('1111')).toBe('wrong')
    expect(store.getState().locked).toBe(true)
    expect(await store.unlockWithPassword('2468')).toBe('ok')
    expect(store.getState().locked).toBe(false)
  })

  it('cinco erros pedem espera, mesmo reabrindo o app', async () => {
    const { store } = await ready('hub')
    await store.enableLock('2468')
    store.lockNow()
    for (let i = 0; i < 5; i++) expect(await store.unlockWithPassword('0000')).toBe('wrong')
    expect(store.getState().lock.waitUntil).toBeGreaterThan(Date.now())
    expect(await store.unlockWithPassword('2468')).toBe('wait')
    const again = new AppStore(MockBridge.fromUrl('?mock=hub'))
    await again.init()
    expect(await again.unlockWithPassword('2468')).toBe('wait')
    expect(again.getState().locked).toBe(true)
  })

  it('senha certa não destranca se o app saiu de vista durante a conferência', async () => {
    const screen = fakeDocument()
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    store.lockNow()
    const pending = store.unlockWithPassword('2468')
    screen.hide()
    expect(await pending).toBe('hidden')
    expect(store.getState().locked).toBe(true)
    screen.show()
    expect(await store.unlockWithPassword('2468')).toBe('ok')
    expect(store.getState().locked).toBe(false)
  })

  it('relógio que voltou no tempo não congela a espera', async () => {
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    store.lockNow()
    const t0 = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0)
    try {
      for (let i = 0; i < 5; i++) await store.unlockWithPassword('0000')
      expect(store.lockWaitLeft()).toBe(30_000)
      clock.mockReturnValue(t0 - 86_400_000) // o relógio do celular volta um dia
      expect(store.lockWaitLeft()).toBe(30_000) // a tela mostra a espera
      clock.mockReturnValue(t0 - 86_400_000 + 31_000)
      expect(store.lockWaitLeft()).toBe(0)
      expect(await store.unlockWithPassword('2468')).toBe('ok')
      expect(store.getState().locked).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })

  it('digital destranca quando ligada; desligada não', async () => {
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    store.lockNow()
    expect(await store.unlockWithBiometric()).toBe(false)
    expect(store.getState().locked).toBe(true)
    expect(await store.unlockWithPassword('2468')).toBe('ok')
    expect(await store.setBiometricUnlock(true)).toBe(true)
    expect(store.getState().lock.biometric).toBe(true)
    store.lockNow()
    expect(await store.unlockWithBiometric()).toBe(true)
    expect(store.getState().locked).toBe(false)
  })

  it('digital que falha ou não existe não destranca', async () => {
    const failing = await ready('member&mobile=1&bio=fail')
    await failing.store.enableLock('2468')
    expect(await failing.store.setBiometricUnlock(true)).toBe(false)
    expect(failing.store.getState().lock.biometric).toBe(false)
    saved.clear() // outro celular, com o próprio armazenamento
    const none = await ready('member&mobile=1&bio=0')
    await none.store.enableLock('2468')
    expect(await none.store.setBiometricUnlock(true)).toBe(false)
    const pc = await ready('hub')
    expect(await pc.bridge.biometric.status()).toEqual({ available: false, reason: 'unsupported' })
  })

  it('prompt do sistema não tranca de novo', async () => {
    const screen = fakeDocument()
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    // Ligando a digital em Ajustes: a janela do Android tira o app de vista por um instante.
    const turningOn = store.setBiometricUnlock(true)
    screen.hide()
    screen.show()
    expect(await turningOn).toBe(true)
    expect(store.getState().locked).toBe(false)
    // O aviso pode chegar logo depois de a janela fechar: também não tranca.
    screen.hide()
    expect(store.getState().locked).toBe(false)
  })

  it('mudar e desligar pedem a senha atual ou a digital', async () => {
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    expect(await store.changeLockPassword('1357', { password: '0000' })).toBe('wrong')
    expect(await store.changeLockPassword('1357', 'biometric')).toBe('wrong') // digital ainda desligada
    expect(await store.changeLockPassword('1357', { password: '2468' })).toBe('ok')
    store.lockNow()
    expect(await store.unlockWithPassword('2468')).toBe('wrong')
    expect(await store.unlockWithPassword('1357')).toBe('ok')
    await store.setBiometricUnlock(true)
    expect(await store.changeLockPassword('abcd', 'biometric')).toBe('ok')
    expect(store.getState().lock).toMatchObject({ enabled: true, numeric: false, biometric: true })
    expect(await store.disableLock({ password: 'nada' })).toBe('wrong')
    expect(await store.disableLock({ password: 'abcd' })).toBe('ok')
    expect(store.getState().lock.enabled).toBe(false)
    expect(loadLock()).toBeNull()
  })

  it('esqueci a senha no celular sai do grupo e tira a trava', async () => {
    const { store } = await ready('member&mobile=1')
    await store.enableLock('2468')
    store.lockNow()
    await store.forgotLockReset()
    expect(store.getState()).toMatchObject({ locked: false, phase: 'onboarding', lock: { enabled: false } })
    expect(loadLock()).toBeNull()
  })

  it('esqueci a senha no celular apaga os blocos "Só neste celular"', async () => {
    const { bridge, store } = await ready('member&mobile=1')
    expect(await bridge.listDocs('lnb:')).not.toEqual([])
    await store.enableLock('2468')
    store.lockNow()
    await store.forgotLockReset()
    expect(await bridge.listDocs('lnb:')).toEqual([])
    expect(await bridge.listDocs('lnote:')).toEqual([])
    // Com um convite novo voltam as compartilhadas, mas nada do que era só daqui.
    await bridge.joinGroup('NB1-codigo-de-exemplo', 'Celular')
    expect(await bridge.listDocs('nb:')).not.toEqual([])
    expect(await bridge.listDocs('lnb:')).toEqual([])
  })

  it('esqueci a senha fora do grupo apaga os blocos "Só neste celular" que ficaram', async () => {
    const { bridge, store } = await ready('member&mobile=1')
    await store.leaveGroup()
    expect(await bridge.listDocs('lnb:')).not.toEqual([])
    await store.enableLock('2468')
    store.lockNow()
    await store.forgotLockReset()
    expect(await bridge.listDocs('lnb:')).toEqual([])
    expect(await bridge.listDocs('lnote:')).toEqual([])
    expect(store.getState()).toMatchObject({ locked: false, lock: { enabled: false } })
  })

  it('no computador, esqueci a senha não apaga nada', async () => {
    const { store } = await ready('hub')
    await store.enableLock('2468')
    store.lockNow()
    await expect(store.forgotLockReset()).rejects.toThrow()
    expect(store.getState()).toMatchObject({ locked: true, phase: 'ready', lock: { enabled: true } })
    expect(store.getState().notebooks.length).toBeGreaterThan(0)
  })
})
