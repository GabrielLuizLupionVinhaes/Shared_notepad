import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  appendPoints,
  beginStroke,
  eraseNear,
  fitView,
  makeThumb,
  makeUndo,
  readStrokes,
  readThumb,
  THUMB_MAX,
  toWorld,
  zoomAt,
  type StrokeData,
} from './drawing'

const pen = (by = 'eu') => ({ by, tool: 'pen' as const, color: 'blue' as const, size: 2 as const, pressure: false })

/** Dois documentos ligados como dois aparelhos conectados. */
function pair() {
  const a = new Y.Doc()
  const b = new Y.Doc()
  a.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remoto') Y.applyUpdate(b, u, 'remoto')
  })
  b.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remoto') Y.applyUpdate(a, u, 'remoto')
  })
  return { a, b }
}

describe('desenho: traços', () => {
  it('traço novo com pontos acrescentados aos poucos', () => {
    const doc = new Y.Doc()
    const m = beginStroke(doc, pen(), [1.04, 2.06, 0.5])
    appendPoints(doc, m, [3, 4, 0.5])
    appendPoints(doc, m, [5.56, 6.44, 1])
    const [s] = readStrokes(doc)
    expect(s).toMatchObject({ by: 'eu', tool: 'pen', color: 'blue', size: 2, pressure: false })
    expect(s.pts).toEqual([1, 2.1, 0.5, 3, 4, 0.5, 5.6, 6.4, 1])
    expect(typeof s.id).toBe('string')
  })

  it('borracha apaga só o traço tocado', () => {
    const doc = new Y.Doc()
    beginStroke(doc, pen(), [0, 0, 0.5, 10, 0, 0.5])
    beginStroke(doc, pen(), [500, 500, 0.5, 510, 500, 0.5])
    expect(eraseNear(doc, 5, 1, 4)).toBe(1)
    const left = readStrokes(doc)
    expect(left).toHaveLength(1)
    expect(left[0].pts[0]).toBe(500)
    expect(eraseNear(doc, 5, 1, 4)).toBe(0)
  })

  it('desfazer só desfaz os meus traços', () => {
    const { a, b } = pair()
    const undoA = makeUndo(a)
    beginStroke(a, pen('a'), [0, 0, 0.5])
    undoA.stopCapturing()
    beginStroke(b, pen('b'), [100, 100, 0.5])
    undoA.undo()
    expect(readStrokes(a).map((s) => s.by)).toEqual(['b'])
    expect(readStrokes(b).map((s) => s.by)).toEqual(['b'])
    undoA.redo()
    expect(readStrokes(b).map((s) => s.by).sort()).toEqual(['a', 'b'])
  })

  it('edições simultâneas convergem', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const x = beginStroke(a, pen('a'), [0, 0, 0.5, 10, 10, 0.5])
    const xid = x.get('id')
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    // Sem conexão: A apaga X; B continua X e começa Y.
    eraseNear(a, 5, 5, 3)
    const xb = readStrokes(b)[0]
    const bx = b.getArray<Y.Map<unknown>>('strokes').get(0)
    expect(bx.get('id')).toBe(xid)
    appendPoints(b, bx, [20, 20, 0.5])
    beginStroke(b, pen('b'), [300, 300, 0.5])
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
    expect(readStrokes(a)).toEqual(readStrokes(b))
    expect(readStrokes(a).map((s) => s.id)).not.toContain(xb.id)
    expect(readStrokes(a).map((s) => s.by)).toEqual(['b'])
  })
})

describe('desenho: zoom', () => {
  it('zoom no ponto mantém o ponto parado', () => {
    const v = { x: 10, y: 20, scale: 1 }
    const before = toWorld(v, 200, 150)
    const v2 = zoomAt(v, 200, 150, 2)
    const after = toWorld(v2, 200, 150)
    expect(v2.scale).toBe(2)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    expect(zoomAt(v, 0, 0, 1000).scale).toBe(8)
    expect(zoomAt(v, 0, 0, 0.0001).scale).toBe(0.1)
  })

  it('ajustar à tela enquadra tudo', () => {
    const big = fitView({ minX: 0, minY: 0, maxX: 1000, maxY: 500 }, 400, 300)
    const left = 0 * big.scale + big.x
    const right = 1000 * big.scale + big.x
    const top = 0 * big.scale + big.y
    const bottom = 500 * big.scale + big.y
    expect(left).toBeGreaterThanOrEqual(40 - 1e-6)
    expect(right).toBeLessThanOrEqual(360 + 1e-6)
    expect(top).toBeGreaterThanOrEqual(40 - 1e-6)
    expect(bottom).toBeLessThanOrEqual(260 + 1e-6)
    expect(fitView({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 400, 300).scale).toBe(1)
    expect(fitView(null, 400, 300)).toEqual({ x: 200, y: 150, scale: 1 })
  })
})

describe('desenho: miniatura', () => {
  it('miniatura cabe no limite e recusa dados estranhos', () => {
    const many: StrokeData[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `s${i}`,
      by: 'eu',
      tool: 'pen',
      color: 'red',
      size: 2,
      pressure: false,
      pts: Array.from({ length: 60 }, (_, k) => [i + k * 7, (i * 13 + k * 5) % 900, 0.5]).flat(),
    }))
    const t = makeThumb(many)!
    expect(t.w).toBe(160)
    expect(t.h).toBe(100)
    expect(t.s.reduce((n, s) => n + s.d.length, 0)).toBeLessThanOrEqual(THUMB_MAX)
    expect(t.s.length).toBeGreaterThan(0)
    expect(makeThumb([])).toBeNull()

    const read = readThumb({
      w: 160,
      h: 100,
      s: [
        { c: 'neon', w: 2, d: 'M1 2L3 4' },
        { c: 'red', w: 1, d: '<script>alert(1)</script>' },
        { c: 'red', w: 1, d: 'M1 2 C 3 4 5 6' },
        { c: 'red', w: 1, d: 'M0 0L5 5', o: 0.4 },
      ],
    })!
    expect(read.s).toEqual([
      { c: 'ink', w: 2, d: 'M1 2L3 4' },
      { c: 'red', w: 1, d: 'M0 0L5 5', o: 0.4 },
    ])
    expect(readThumb({ w: 1 })).toBeNull()
    expect(readThumb('x')).toBeNull()
    expect(readThumb(null)).toBeNull()
  })
})
