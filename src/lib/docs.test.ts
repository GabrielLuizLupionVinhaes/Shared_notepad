import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { DocManager } from './docs'
import { toB64 } from './b64'
import { MockBridge } from './mock-bridge'

function recordingBridge() {
  const bridge = MockBridge.fromUrl('?mock=hub')
  const sent: Array<{ doc: string; update: Uint8Array }> = []
  const awareness: string[] = []
  const original = bridge.applyUpdate.bind(bridge)
  bridge.applyUpdate = async (doc, update) => {
    sent.push({ doc, update })
    await original(doc, update)
  }
  bridge.sendAwareness = async (doc) => {
    awareness.push(doc)
  }
  return { bridge, sent, awareness }
}

describe('DocManager', () => {
  it('carrega o estado do núcleo sem reenviar nada', async () => {
    const { bridge, sent } = recordingBridge()
    const docs = new DocManager(bridge)
    const { doc, ready } = docs.open('nb:casa')
    await ready
    expect(doc.getMap('meta').get('name')).toBe('Casa')
    await docs.flushed()
    expect(sent).toHaveLength(0)
  })

  it('envia edições locais e não devolve as remotas', async () => {
    const { bridge, sent } = recordingBridge()
    const docs = new DocManager(bridge)
    const { doc, ready } = docs.open('nb:casa')
    await ready

    doc.getMap('meta').set('name', 'Casa nova')
    await docs.flushed()
    expect(sent).toHaveLength(1)
    expect(sent[0].doc).toBe('nb:casa')

    // Edição de outro aparelho chegando por evento.
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const sv = Y.encodeStateVector(other)
    other.getMap('meta').set('color', 'blue')
    docs.applyRemote('nb:casa', toB64(Y.encodeStateAsUpdate(other, sv)))
    await docs.flushed()
    expect(doc.getMap('meta').get('color')).toBe('blue')
    expect(sent).toHaveLength(1)
  })

  it('mantém a ordem entre documentos diferentes', async () => {
    const { bridge, sent } = recordingBridge()
    const docs = new DocManager(bridge)
    const a = docs.open('nb:novo')
    const b = docs.open('note:novo:n1')
    await Promise.all([a.ready, b.ready])
    a.doc.getMap('meta').set('name', 'Novo')
    b.doc.getXmlFragment('default').insert(0, [new Y.XmlElement('paragraph')])
    a.doc.getMap('meta').set('color', 'green')
    await docs.flushed()
    expect(sent.map((s) => s.doc)).toEqual(['nb:novo', 'note:novo:n1', 'nb:novo'])
  })

  it('conta referências e só descarta quando ninguém usa', async () => {
    const { bridge } = recordingBridge()
    const docs = new DocManager(bridge)
    const first = docs.open('nb:casa')
    const second = docs.open('nb:casa')
    expect(first.doc).toBe(second.doc)
    docs.close('nb:casa')
    expect(docs.isOpen('nb:casa')).toBe(true)
    docs.close('nb:casa')
    expect(docs.isOpen('nb:casa')).toBe(false)
  })

  it('responde com a própria presença quando alguém novo chega', async () => {
    const { bridge, awareness } = recordingBridge()
    const docs = new DocManager(bridge)
    const { ready } = docs.open('note:casa:mercado')
    await ready
    const aw = docs.awareness('note:casa:mercado')
    aw.setLocalStateField('user', { name: 'Lucas', color: '#c2562a' })
    expect(awareness).toHaveLength(1)

    const ana = new Awareness(new Y.Doc())
    ana.setLocalStateField('user', { name: 'Ana', color: '#2b7a78' })
    docs.applyRemoteAwareness('note:casa:mercado', toB64(encodeAwarenessUpdate(ana, [ana.clientID])))
    expect(awareness).toHaveLength(2)
    // De novo a mesma pessoa: nada a responder.
    ana.setLocalStateField('cursor', null)
    docs.applyRemoteAwareness('note:casa:mercado', toB64(encodeAwarenessUpdate(ana, [ana.clientID])))
    expect(awareness).toHaveLength(2)
    ana.destroy()
    aw.destroy()
  })
})
