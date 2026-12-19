// Espelho dos documentos do núcleo na interface: cada doc aberto é um Y.Doc.
// Edições locais vão para o núcleo em ordem (uma fila só, para que a nota nunca
// chegue antes do bloco dela); edições remotas chegam por evento.

import * as Y from 'yjs'
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'
import type { Bridge } from './bridge'
import { fromB64 } from './b64'

/** Origem das atualizações que vieram de outro aparelho (não reenviar). */
export const REMOTE = 'nb-remote'
/** Origem do carregamento inicial (também não reenviar). */
const LOAD = 'nb-load'

interface Entry {
  doc: Y.Doc
  refs: number
  ready: Promise<void>
  awareness: Awareness | null
  onUpdate: (update: Uint8Array, origin: unknown) => void
}

export class DocManager {
  private entries = new Map<string, Entry>()
  private queue: Promise<void> = Promise.resolve()
  private errorHandler: (err: unknown) => void = (e) => console.error(e)

  constructor(private readonly bridge: Bridge) {}

  setErrorHandler(fn: (err: unknown) => void) {
    this.errorHandler = fn
  }

  /** Abre (ou reaproveita) o doc. Chame `close` quando não precisar mais. */
  open(id: string): { doc: Y.Doc; ready: Promise<void> } {
    let e = this.entries.get(id)
    if (!e) {
      e = this.create(id)
      this.entries.set(id, e)
    }
    e.refs++
    return { doc: e.doc, ready: e.ready }
  }

  get(id: string): Y.Doc | undefined {
    return this.entries.get(id)?.doc
  }

  isOpen(id: string): boolean {
    return this.entries.has(id)
  }

  openIds(): string[] {
    return [...this.entries.keys()]
  }

  /** Espera todas as edições locais já entregues ao núcleo. */
  flushed(): Promise<void> {
    return this.queue
  }

  /** Envia uma operação ao núcleo na mesma fila das edições. */
  enqueue(fn: () => Promise<void>): Promise<void> {
    const p = this.queue.then(fn)
    this.queue = p.catch((err) => this.errorHandler(err))
    return p
  }

  close(id: string) {
    const e = this.entries.get(id)
    if (!e) return
    e.refs--
    if (e.refs > 0) return
    this.entries.delete(id)
    if (e.awareness) {
      removeAwarenessStates(e.awareness, [e.doc.clientID], 'local')
      e.awareness.destroy()
    }
    e.doc.off('update', e.onUpdate)
    // Deixa as últimas edições saírem antes de descartar.
    void this.queue.then(() => e.doc.destroy())
  }

  /** Doc apagado (por outro aparelho ou por nós): descarta sem reenviar nada. */
  drop(id: string) {
    const e = this.entries.get(id)
    if (!e) return
    this.entries.delete(id)
    e.doc.off('update', e.onUpdate)
    e.awareness?.destroy()
    e.doc.destroy()
  }

  dropAll() {
    for (const id of [...this.entries.keys()]) this.drop(id)
  }

  applyRemote(id: string, updateB64: string) {
    const e = this.entries.get(id)
    if (!e) return
    Y.applyUpdate(e.doc, fromB64(updateB64), REMOTE)
  }

  /** Presença de quem está na mesma nota. */
  awareness(id: string): Awareness {
    const e = this.entries.get(id)
    if (!e) throw new Error(`doc ${id} não está aberto`)
    if (!e.awareness) {
      const aw = new Awareness(e.doc)
      aw.on(
        'update',
        (
          { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
          origin: unknown,
        ) => {
          if (origin === 'local') {
            // A nossa presença sai daqui.
            const data = encodeAwarenessUpdate(aw, added.concat(updated, removed))
            this.bridge.sendAwareness(id, data).catch(() => {})
          } else if (added.length > 0 && aw.getLocalState() !== null) {
            // Chegou alguém novo na nota: mostra a nossa presença sem esperar.
            const data = encodeAwarenessUpdate(aw, [e.doc.clientID])
            this.bridge.sendAwareness(id, data).catch(() => {})
          }
        },
      )
      e.awareness = aw
    }
    return e.awareness
  }

  applyRemoteAwareness(id: string, dataB64: string) {
    const e = this.entries.get(id)
    if (!e?.awareness) return
    applyAwarenessUpdate(e.awareness, fromB64(dataB64), 'remote')
  }

  private create(id: string): Entry {
    const doc = new Y.Doc({ gc: true })
    const entry: Entry = {
      doc,
      refs: 0,
      ready: Promise.resolve(),
      awareness: null,
      onUpdate: () => {},
    }
    entry.onUpdate = (update, origin) => {
      if (origin === REMOTE || origin === LOAD) return
      void this.enqueue(() => this.bridge.applyUpdate(id, update))
    }
    doc.on('update', entry.onUpdate)
    entry.ready = this.bridge
      .loadDoc(id)
      .then((state) => {
        Y.applyUpdate(doc, state, LOAD)
      })
      .catch((err) => this.errorHandler(err))
    return entry
  }
}
