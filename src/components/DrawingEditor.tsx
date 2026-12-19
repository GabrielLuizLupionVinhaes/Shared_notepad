// Tela do desenho: traços em SVG com zoom e mover, ferramentas, presença ao vivo e a
// miniatura da lista. Os traços moram no documento da nota (ver lib/drawing.ts).
//
// Gestos: um ponteiro desenha (ou move, com a Mão, espaço ou botão do meio); dois dedos
// fazem pinça e arraste. Com o dedo, o traço só vai para o documento depois de 200 ms e
// 8 pontos: um segundo dedo antes disso cancela o traço e vira gesto (sem rabisco).
// Depois que uma caneta stylus encosta, o dedo só move e dá zoom (descanso da palma).

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import getStroke from 'perfect-freehand'
import * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import {
  ChevronDown,
  Circle,
  Eraser,
  Hand,
  Highlighter,
  Maximize,
  Minus,
  MoveUpRight,
  Pen,
  Plus,
  Redo2,
  Shapes,
  Slash,
  Square,
  Undo2,
} from 'lucide-react'
import { useApp, useStore } from '../state/hooks'
import { meOf } from '../state/store'
import { personColor } from '../lib/colors'
import type { NoteEntry } from '../lib/model'
import {
  INK_COLORS,
  appendPoints,
  arrowHead,
  beginStroke,
  fitView,
  hitStroke,
  isFreehand,
  makeThumb,
  makeUndo,
  readStroke,
  readStrokes,
  removeStrokes,
  setShape,
  strokeBounds,
  strokeWidth,
  strokesOf,
  toWorld,
  zoomAt,
  DRAW_ORIGIN,
  type Bounds,
  type InkColor,
  type ShapeTool,
  type SizeKey,
  type StrokeData,
  type View,
} from '../lib/drawing'

type ToolChoice = 'pen' | 'marker' | 'eraser' | 'hand' | ShapeTool

interface Tools {
  tool: ToolChoice
  color: InkColor
  size: SizeKey
  /** Última forma escolhida (o botão "Formas" volta para ela). */
  shape: ShapeTool
}

const isShape = (t: ToolChoice): t is ShapeTool => t === 'line' || t === 'arrow' || t === 'rect' || t === 'ellipse'

// Ficam iguais de um desenho para o outro enquanto o app está aberto.
let lastTools: Tools = { tool: 'pen', color: 'ink', size: 2, shape: 'rect' }
let penSeen = false

const COLOR_LABEL: Record<InkColor, string> = {
  ink: 'Tinta',
  red: 'Vermelho',
  orange: 'Laranja',
  yellow: 'Amarelo',
  green: 'Verde',
  blue: 'Azul',
  purple: 'Roxo',
  pink: 'Rosa',
}
const SIZES: readonly SizeKey[] = [1, 2, 3]
const SIZE_LABEL: Record<SizeKey, string> = { 1: 'Fino', 2: 'Médio', 3: 'Grosso' }
const SHAPES: ReadonlyArray<{ tool: ShapeTool; label: string; icon: ReactNode }> = [
  { tool: 'line', label: 'Linha', icon: <Slash size={17} /> },
  { tool: 'arrow', label: 'Seta', icon: <MoveUpRight size={17} /> },
  { tool: 'rect', label: 'Retângulo', icon: <Square size={17} /> },
  { tool: 'ellipse', label: 'Círculo', icon: <Circle size={17} /> },
]

const ERASER_PX = 10 // raio da borracha, na tela
const FLUSH_MS = 50 // o traço vai para os outros em lotes
const CURSOR_MS = 80 // presença ~12 vezes por segundo
const THUMB_MS = 800 // miniatura da lista
const CONFIRM_MS = 200 // dedo: até aqui (ou 8 pontos) um segundo dedo vira gesto
const CONFIRM_SAMPLES = 8
const MIN_SHAPE_PX = 3
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/

interface Drawn {
  s: StrokeData
  d: string
  b: Bounds
}

interface Peer {
  id: number
  name: string
  color: string
  x: number
  y: number
}

interface ToolBase {
  id: number
  touch: boolean
  /** Ainda não foi para o documento. */
  pending: boolean
  start: number
  samples: number
  /** Tamanho da pilha de desfazer quando o gesto foi para o documento. */
  undoMark: number
}
interface DrawGesture extends ToolBase {
  kind: 'draw'
  tool: 'pen' | 'marker'
  color: InkColor
  size: SizeKey
  pressure: boolean
  pts: number[]
  sent: number
  map: Y.Map<unknown> | null
}
interface ShapeGesture extends ToolBase {
  kind: 'shape'
  tool: ShapeTool
  color: InkColor
  size: SizeKey
  p: [number, number, number, number]
  sentKey: string
  map: Y.Map<unknown> | null
}
interface EraseGesture extends ToolBase {
  kind: 'erase'
  queue: number[]
  lx: number
  ly: number
}
type ToolGesture = DrawGesture | ShapeGesture | EraseGesture
type Gesture =
  | { kind: 'none' }
  | { kind: 'pan'; id: number; x: number; y: number }
  | { kind: 'pinch'; a: number; b: number; dist: number; mx: number; my: number }
  | ToolGesture

const isToolGesture = (g: Gesture): g is ToolGesture => g.kind === 'draw' || g.kind === 'shape' || g.kind === 'erase'

// ------------------------------------------------------------ caminhos

const r2 = (n: number) => Math.round(n * 100) / 100

/** Contorno do perfect-freehand → caminho SVG com curvas suaves. */
function outlinePath(pts: number[][]): string {
  const n = pts.length
  if (n < 4) return ''
  let a = pts[0]
  let b = pts[1]
  const c = pts[2]
  let d = `M${r2(a[0])},${r2(a[1])} Q${r2(b[0])},${r2(b[1])} ${r2((b[0] + c[0]) / 2)},${r2((b[1] + c[1]) / 2)} T`
  for (let i = 2; i < n - 1; i++) {
    a = pts[i]
    b = pts[i + 1]
    d += `${r2((a[0] + b[0]) / 2)},${r2((a[1] + b[1]) / 2)} `
  }
  return d + 'Z'
}

function freehandPath(tool: 'pen' | 'marker', size: SizeKey, pressure: boolean, flat: number[], last: boolean): string {
  const input: number[][] = []
  for (let i = 0; i + 2 < flat.length; i += 3) input.push([flat[i], flat[i + 1], pressure ? flat[i + 2] : 0.5])
  return outlinePath(
    getStroke(input, {
      size: strokeWidth(tool, size),
      thinning: tool === 'pen' ? 0.6 : 0,
      smoothing: 0.5,
      streamline: 0.4,
      simulatePressure: tool === 'pen' && !pressure,
      last,
    }),
  )
}

function shapePath(tool: ShapeTool, p: readonly number[], size: SizeKey): string {
  const [x1, y1, x2, y2] = p.map(r2)
  if (tool === 'line') return `M${x1} ${y1}L${x2} ${y2}`
  if (tool === 'arrow') {
    const [a, b, c, d] = arrowHead([x1, y1, x2, y2], strokeWidth(tool, size)).map(r2)
    return `M${x1} ${y1}L${x2} ${y2}M${a} ${b}L${x2} ${y2}L${c} ${d}`
  }
  if (tool === 'rect') return `M${x1} ${y1}L${x2} ${y1}L${x2} ${y2}L${x1} ${y2}Z`
  const cx = (x1 + x2) / 2
  const cy = (y1 + y2) / 2
  const rx = r2(Math.max(0.5, Math.abs(x2 - x1) / 2))
  const ry = r2(Math.max(0.5, Math.abs(y2 - y1) / 2))
  return `M${r2(cx - rx)} ${r2(cy)}A${rx} ${ry} 0 1 0 ${r2(cx + rx)} ${r2(cy)}A${rx} ${ry} 0 1 0 ${r2(cx - rx)} ${r2(cy)}Z`
}

function drawStroke(s: StrokeData): Drawn {
  const d = isFreehand(s.tool) ? freehandPath(s.tool, s.size, s.pressure, s.pts, true) : shapePath(s.tool, s.pts, s.size)
  return { s, d, b: strokeBounds(s) }
}

function unionBounds(items: readonly Drawn[]): Bounds | null {
  if (items.length === 0) return null
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const { b: s } of items) {
    b.minX = Math.min(b.minX, s.minX)
    b.minY = Math.min(b.minY, s.minY)
    b.maxX = Math.max(b.maxX, s.maxX)
    b.maxY = Math.max(b.maxY, s.maxY)
  }
  return b
}

const pressureOf = (e: PointerEvent) => (e.pressure > 0 ? Math.min(1, e.pressure) : 0.5)

/** Eventos que o navegador juntou num só (traço mais liso); toques sintéticos não têm. */
function coalesced(e: React.PointerEvent): PointerEvent[] {
  const n = e.nativeEvent
  const list = typeof n.getCoalescedEvents === 'function' ? n.getCoalescedEvents() : []
  return list.length ? list : [n]
}

const StrokePath = memo(function StrokePath({ s, d }: { s: StrokeData; d: string }) {
  if (isFreehand(s.tool)) return <path d={d} className={`ink ink-${s.color}${s.tool === 'marker' ? ' marker' : ''}`} />
  return <path d={d} className={`ink-line ink-${s.color}`} strokeWidth={strokeWidth(s.tool, s.size)} />
})

// ------------------------------------------------------------ a tela

export function DrawingBody(props: {
  entry: NoteEntry
  doc: Y.Doc
  awareness: Awareness
  canEdit: boolean
  dockSlot: HTMLElement | null
  mobile: boolean
}) {
  const { entry, doc, awareness, canEdit, dockSlot, mobile } = props
  const app = useApp()
  const store = useStore()
  const me = meOf(app)
  const panelOpen = app.formatPanel && canEdit

  const canvasRef = useRef<HTMLDivElement>(null)
  const liveRef = useRef<SVGPathElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)

  const [tools, setToolsState] = useState<Tools>(lastTools)
  const setTools = (patch: Partial<Tools>) => setToolsState((prev) => (lastTools = { ...prev, ...patch }))

  const [view, setViewState] = useState<View>({ x: 0, y: 0, scale: 1 })
  const viewRef = useRef(view)
  const setView = (v: View) => {
    viewRef.current = v
    setViewState(v)
  }
  const [ready, setReady] = useState(false)
  const [version, setVersion] = useState(0)
  const [liveId, setLiveId] = useState<string | null>(null)
  const [hist, setHist] = useState({ undo: false, redo: false })
  const [peers, setPeers] = useState<Peer[]>([])
  const [space, setSpace] = useState(false)
  const [panning, setPanning] = useState(false)
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null)

  const cache = useRef(new WeakMap<Y.Map<unknown>, Drawn>())
  const undoRef = useRef<Y.UndoManager | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>())
  const gesture = useRef<Gesture>({ kind: 'none' })
  const rect = useRef<DOMRect | null>(null)
  const touched = useRef(false)
  const mountedAt = useRef(0)
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveRaf = useRef(0)
  const clearWhenShown = useRef<string | null>(null)
  const thumbTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cursorNext = useRef<{ x: number; y: number } | null | undefined>(undefined)

  // Traços do documento. Cada traço é recalculado só quando ele muda.
  const items = useMemo(() => {
    const out: Drawn[] = []
    for (const m of strokesOf(doc).toArray()) {
      if (!(m instanceof Y.Map)) continue
      let c = cache.current.get(m)
      if (!c) {
        const s = readStroke(m)
        if (!s) continue
        c = drawStroke(s)
        cache.current.set(m, c)
      }
      out.push(c)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, version])
  const itemsRef = useRef(items)
  useLayoutEffect(() => {
    itemsRef.current = items
  })
  // O traço que este aparelho está desenhando aparece pelo caminho "ao vivo", não pela lista.
  const shown = liveId ? items.filter((c) => c.s.id !== liveId) : items

  // ---------------------------------------------------------- documento, desfazer, miniatura

  useEffect(() => {
    const um = makeUndo(doc)
    undoRef.current = um
    const sync = () => setHist({ undo: um.canUndo(), redo: um.canRedo() })
    um.on('stack-item-added', sync)
    um.on('stack-item-popped', sync)
    um.on('stack-cleared', sync)
    sync()
    return () => {
      um.destroy()
      if (undoRef.current === um) undoRef.current = null
    }
  }, [doc])

  const flushThumb = () => {
    if (thumbTimer.current) clearTimeout(thumbTimer.current)
    thumbTimer.current = null
    store.noteEdited(entry.docId, { preview: '', tasksDone: 0, tasksTotal: 0, thumb: makeThumb(readStrokes(doc)) })
  }
  const flushThumbRef = useRef(flushThumb)
  const cancelLiveRef = useRef(() => {})
  useLayoutEffect(() => {
    flushThumbRef.current = flushThumb
    cancelLiveRef.current = () => {
      cancelTool()
      setLiveId(null)
    }
  })

  useEffect(() => {
    const arr = strokesOf(doc)
    let raf = 0
    const onDeep = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>, txn: Y.Transaction) => {
      for (const ev of events) {
        const t = ev.target
        if (t instanceof Y.Map) cache.current.delete(t)
        else if (t !== arr && t.parent instanceof Y.Map) cache.current.delete(t.parent)
      }
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          setVersion((v) => v + 1)
        })
      }
      // Mudança feita aqui (gesto, desfazer, apagar tudo): a miniatura da lista acompanha.
      if (txn.origin === DRAW_ORIGIN || (undoRef.current !== null && txn.origin === undoRef.current)) {
        if (thumbTimer.current) clearTimeout(thumbTimer.current)
        thumbTimer.current = setTimeout(() => flushThumbRef.current(), THUMB_MS)
      }
      // Alguém apagou o traço que está sendo feito aqui: ele some desta tela também.
      const g = gesture.current
      if ((g.kind === 'draw' || g.kind === 'shape') && g.map && g.map.get('id') === undefined) cancelLiveRef.current()
    }
    arr.observeDeep(onDeep)
    return () => {
      arr.unobserveDeep(onDeep)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [doc])

  useEffect(
    () => () => {
      if (thumbTimer.current) flushThumbRef.current()
    },
    [],
  )

  // ---------------------------------------------------------- enquadrar, roda

  const fitNow = () => {
    const el = canvasRef.current
    if (el) setView(fitView(unionBounds(itemsRef.current), el.clientWidth, el.clientHeight))
  }

  useLayoutEffect(() => {
    const el = canvasRef.current
    if (!el) return
    mountedAt.current = performance.now()
    fitNow()
    setReady(true)
    if (typeof ResizeObserver === 'undefined') return
    let w = el.clientWidth
    let h = el.clientHeight
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w && el.clientHeight === h) return
      w = el.clientWidth
      h = el.clientHeight
      // Só enquanto a tela assenta; depois, o que a pessoa ajustou fica como está.
      if (!touched.current && performance.now() - mountedAt.current < 800) fitNow()
    })
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      touched.current = true
      const r = el.getBoundingClientRect()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1
      const dx = e.deltaX * unit
      const dy = e.deltaY * unit
      const v = viewRef.current
      // Ctrl + roda (e a pinça do touchpad, que chega assim) dá zoom no ponteiro; sem Ctrl, move.
      if (e.ctrlKey || e.metaKey) setView(zoomAt(v, e.clientX - r.left, e.clientY - r.top, Math.exp(-dy * 0.0022)))
      else if (e.shiftKey && dx === 0) setView({ ...v, x: v.x - dy })
      else setView({ ...v, x: v.x - dx, y: v.y - dy })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const zoomBy = (f: number) => {
    const el = canvasRef.current
    if (!el) return
    touched.current = true
    setView(zoomAt(viewRef.current, el.clientWidth / 2, el.clientHeight / 2, f))
  }

  // ---------------------------------------------------------- presença

  useEffect(() => {
    awareness.setLocalStateField('user', { name: me.name, color: personColor(me.id || me.name) })
  }, [awareness, me.name, me.id])

  useEffect(() => {
    const update = () => {
      const out: Peer[] = []
      awareness.getStates().forEach((st, id) => {
        if (id === awareness.clientID) return
        const s = st as { user?: { name?: unknown; color?: unknown }; cursor?: { x?: unknown; y?: unknown } | null }
        const c = s.cursor
        if (!s.user || typeof s.user.name !== 'string' || !c) return
        if (typeof c.x !== 'number' || typeof c.y !== 'number' || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return
        const color = typeof s.user.color === 'string' && SAFE_COLOR.test(s.user.color) ? s.user.color : '#8c877d'
        out.push({ id, name: s.user.name.slice(0, 40), color, x: c.x, y: c.y })
      })
      setPeers(out)
    }
    update()
    awareness.on('change', update)
    return () => {
      awareness.off('change', update)
      if (cursorTimer.current) clearTimeout(cursorTimer.current)
      awareness.setLocalStateField('cursor', null)
    }
  }, [awareness])

  const sendCursor = (p: { x: number; y: number } | null) => {
    if (p) {
      const w = toWorld(viewRef.current, p.x, p.y)
      cursorNext.current = { x: Math.round(w.x), y: Math.round(w.y) }
    } else cursorNext.current = null
    if (cursorTimer.current) return
    cursorTimer.current = setTimeout(() => {
      cursorTimer.current = null
      const next = cursorNext.current
      cursorNext.current = undefined
      if (next !== undefined) awareness.setLocalStateField('cursor', next)
    }, CURSOR_MS)
  }

  // ---------------------------------------------------------- desfazer e atalhos

  const doUndo = () => {
    const um = undoRef.current
    if (!um || !canEdit || isToolGesture(gesture.current)) return
    um.undo()
    um.stopCapturing()
  }
  const doRedo = () => {
    const um = undoRef.current
    if (!um || !canEdit || isToolGesture(gesture.current)) return
    um.redo()
    um.stopCapturing()
  }
  const keys = useRef({ undo: doUndo, redo: doRedo, dialog: false })
  useLayoutEffect(() => {
    keys.current = { undo: doUndo, redo: doRedo, dialog: app.dialog !== null }
  })

  useEffect(() => {
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')
    const onKey = (e: KeyboardEvent) => {
      if (keys.current.dialog || typing(e.target)) return
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault()
          keys.current.undo()
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault()
          keys.current.redo()
        }
        return
      }
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault()
        setSpace(true)
      }
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpace(false)
    }
    const onBlur = () => setSpace(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Painel "Cor": Esc ou tocar fora da barra e do painel fecha.
  useEffect(() => {
    if (!panelOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.setFormatPanel(false)
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (t && dockRef.current?.contains(t)) return
      store.setFormatPanel(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [panelOpen, store])
  useEffect(() => () => store.setFormatPanel(false), [store])

  // ---------------------------------------------------------- traço ao vivo

  useLayoutEffect(() => {
    const id = clearWhenShown.current
    if (!id || liveId === id || !items.some((c) => c.s.id === id)) return
    clearWhenShown.current = null
    const g = gesture.current
    if (g.kind !== 'draw' && g.kind !== 'shape') liveRef.current?.setAttribute('d', '')
  })

  const styleLive = (g: DrawGesture | ShapeGesture) => {
    const el = liveRef.current
    if (!el) return
    if (g.kind === 'draw') {
      el.setAttribute('class', `ink ink-${g.color}${g.tool === 'marker' ? ' marker' : ''}`)
      el.removeAttribute('stroke-width')
    } else {
      el.setAttribute('class', `ink-line ink-${g.color}`)
      el.setAttribute('stroke-width', String(strokeWidth(g.tool, g.size)))
    }
  }

  const scheduleLive = () => {
    if (liveRaf.current) return
    liveRaf.current = requestAnimationFrame(() => {
      liveRaf.current = 0
      const g = gesture.current
      const el = liveRef.current
      if (!el) return
      if (g.kind === 'draw') el.setAttribute('d', freehandPath(g.tool, g.size, g.pressure, g.pts, false))
      else if (g.kind === 'shape') el.setAttribute('d', shapePath(g.tool, g.p, g.size))
    })
  }
  useEffect(
    () => () => {
      if (liveRaf.current) cancelAnimationFrame(liveRaf.current)
      if (flushTimer.current) clearTimeout(flushTimer.current)
    },
    [],
  )

  // ---------------------------------------------------------- gestos

  const local = (e: { clientX: number; clientY: number }, fresh = false) => {
    let r = rect.current
    if (fresh || !r) {
      r = canvasRef.current?.getBoundingClientRect() ?? null
      rect.current = r
    }
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 }
  }

  const shapeSize = (g: ShapeGesture) => Math.max(Math.abs(g.p[2] - g.p[0]), Math.abs(g.p[3] - g.p[1])) * viewRef.current.scale

  const eraseQueue = (g: EraseGesture) => {
    if (g.queue.length === 0) return
    const r = ERASER_PX / viewRef.current.scale
    const q = g.queue
    g.queue = []
    const ids = new Set<string>()
    for (const c of itemsRef.current) {
      const b = c.b
      for (let i = 0; i + 1 < q.length; i += 2) {
        const x = q[i]
        const y = q[i + 1]
        if (x < b.minX - r || x > b.maxX + r || y < b.minY - r || y > b.maxY + r) continue
        if (hitStroke(c.s, x, y, r)) {
          ids.add(c.s.id)
          break
        }
      }
    }
    if (ids.size) removeStrokes(doc, ids)
  }

  const commitStart = (g: ToolGesture) => {
    g.pending = false
    undoRef.current?.stopCapturing()
    g.undoMark = undoRef.current?.undoStack.length ?? 0
    const by = me.id || me.name
    if (g.kind === 'draw') {
      g.map = beginStroke(doc, { by, tool: g.tool, color: g.color, size: g.size, pressure: g.pressure }, g.pts)
      g.sent = g.pts.length
      setLiveId(g.map.get('id') as string)
    } else if (g.kind === 'shape') {
      g.map = beginStroke(doc, { by, tool: g.tool, color: g.color, size: g.size, pressure: false }, g.p)
      g.sentKey = g.p.join(',')
      setLiveId(g.map.get('id') as string)
    } else eraseQueue(g)
  }

  const canCommit = (g: ToolGesture) => {
    if (g.touch && (g.samples < CONFIRM_SAMPLES || performance.now() - g.start < CONFIRM_MS)) return false
    return g.kind !== 'shape' || shapeSize(g) >= MIN_SHAPE_PX
  }

  const flushGesture = (g: ToolGesture) => {
    if (g.pending) return
    if (g.kind === 'draw') {
      if (g.map && g.sent < g.pts.length) {
        appendPoints(doc, g.map, g.pts.slice(g.sent))
        g.sent = g.pts.length
      }
    } else if (g.kind === 'shape') {
      const key = g.p.join(',')
      if (g.map && key !== g.sentKey) {
        setShape(doc, g.map, g.p)
        g.sentKey = key
      }
    } else eraseQueue(g)
  }

  const scheduleFlush = () => {
    if (flushTimer.current) return
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null
      const g = gesture.current
      if (isToolGesture(g)) flushGesture(g)
    }, FLUSH_MS)
  }

  const stopFlush = () => {
    if (flushTimer.current) clearTimeout(flushTimer.current)
    flushTimer.current = null
  }

  /** Gesto que ainda não foi para o documento: some sem deixar rastro. */
  const cancelTool = () => {
    stopFlush()
    gesture.current = { kind: 'none' }
    liveRef.current?.setAttribute('d', '')
    setRing(null)
  }

  const finishTool = (g: ToolGesture) => {
    stopFlush()
    if (g.pending) {
      if (g.kind === 'shape' && shapeSize(g) < MIN_SHAPE_PX) return cancelTool()
      commitStart(g)
    } else flushGesture(g)
    undoRef.current?.stopCapturing()
    gesture.current = { kind: 'none' }
    if (g.kind === 'erase') setRing(null)
    else if (g.map) clearWhenShown.current = g.map.get('id') as string
    else liveRef.current?.setAttribute('d', '')
    setLiveId(null)
  }

  const startPan = (id: number, p: { x: number; y: number }) => {
    gesture.current = { kind: 'pan', id, x: p.x, y: p.y }
    touched.current = true
    setPanning(true)
  }

  const startPinch = (a: number, b: number) => {
    const pa = pointers.current.get(a)
    const pb = pointers.current.get(b)
    if (!pa || !pb) return
    gesture.current = {
      kind: 'pinch',
      a,
      b,
      dist: Math.max(1, Math.hypot(pb.x - pa.x, pb.y - pa.y)),
      mx: (pa.x + pb.x) / 2,
      my: (pa.y + pb.y) / 2,
    }
    touched.current = true
    setPanning(false)
  }

  const startTool = (e: React.PointerEvent, p: { x: number; y: number }) => {
    const t = tools
    const w = toWorld(viewRef.current, p.x, p.y)
    const touch = e.pointerType === 'touch'
    const base: ToolBase = { id: e.pointerId, touch, pending: true, start: performance.now(), samples: 0, undoMark: 0 }
    if (t.tool === 'eraser') {
      const g: EraseGesture = { ...base, kind: 'erase', queue: [w.x, w.y], lx: w.x, ly: w.y }
      gesture.current = g
      if (e.pointerType !== 'mouse') setRing(p)
      if (canCommit(g)) commitStart(g)
      return
    }
    let g: DrawGesture | ShapeGesture
    if (t.tool === 'pen' || t.tool === 'marker') {
      const pressure = e.pointerType === 'pen'
      g = {
        ...base,
        kind: 'draw',
        tool: t.tool,
        color: t.color,
        size: t.size,
        pressure,
        pts: [w.x, w.y, pressure ? pressureOf(e.nativeEvent) : 0.5],
        sent: 0,
        map: null,
      }
    } else if (isShape(t.tool)) {
      g = { ...base, kind: 'shape', tool: t.tool, color: t.color, size: t.size, p: [w.x, w.y, w.x, w.y], sentKey: '', map: null }
    } else return
    gesture.current = g
    styleLive(g)
    if (canCommit(g)) commitStart(g)
    scheduleLive()
  }

  /** A palma (ou um dedo) encostou antes da caneta: o que ela fez some, e a caneta assume. */
  const dropTouchGesture = (g: Gesture) => {
    cancelTool()
    setLiveId(null)
    setPanning(false)
    const um = undoRef.current
    if (isToolGesture(g) && !g.pending && um) {
      um.stopCapturing()
      while (um.undoStack.length > g.undoMark) um.undo()
      um.clear(false, true)
    }
    for (const [id, p] of pointers.current) if (p.type === 'touch') pointers.current.delete(id)
  }

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return
    const el = canvasRef.current
    if (!el) return
    if (e.pointerType === 'pen') penSeen = true
    if (app.formatPanel) store.setFormatPanel(false)
    let g = gesture.current
    if (e.pointerType === 'pen' && g.kind !== 'none' && (g.kind === 'pinch' || pointers.current.get(g.id)?.type === 'touch')) {
      dropTouchGesture(g)
      g = gesture.current
    }
    if (g.kind === 'none') {
      e.preventDefault()
      const ae = document.activeElement
      if (ae instanceof HTMLElement && ae !== document.body) ae.blur()
      const p = local(e, true)
      pointers.current.set(e.pointerId, { ...p, type: e.pointerType })
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // toque sintético (testes) não tem captura
      }
      const nav = !canEdit || tools.tool === 'hand' || space || e.button === 1 || (e.pointerType === 'touch' && penSeen)
      if (nav) startPan(e.pointerId, p)
      else startTool(e, p)
      return
    }
    // Mais um ponteiro: só um segundo dedo conta, e vira pinça.
    if (e.pointerType !== 'touch' || g.kind === 'pinch') return
    const first = pointers.current.get(g.id)
    if (!first || first.type !== 'touch') return // caneta desenhando: a palma não conta
    const p = local(e)
    pointers.current.set(e.pointerId, { ...p, type: e.pointerType })
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // idem
    }
    if (isToolGesture(g)) {
      if (g.pending) cancelTool()
      else finishTool(g)
    }
    startPinch(g.id, e.pointerId)
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const tracked = pointers.current.get(e.pointerId)
    if (!tracked) {
      if (e.pointerType === 'mouse') sendCursor(local(e, true))
      return
    }
    const list = coalesced(e)
    const p = local(list[list.length - 1])
    tracked.x = p.x
    tracked.y = p.y
    const g = gesture.current
    if (g.kind === 'pan') {
      if (g.id !== e.pointerId) return
      const v = viewRef.current
      setView({ ...v, x: v.x + (p.x - g.x), y: v.y + (p.y - g.y) })
      g.x = p.x
      g.y = p.y
      return
    }
    if (g.kind === 'pinch') {
      const pa = pointers.current.get(g.a)
      const pb = pointers.current.get(g.b)
      if (!pa || !pb) return
      const dist = Math.max(1, Math.hypot(pb.x - pa.x, pb.y - pa.y))
      const mx = (pa.x + pb.x) / 2
      const my = (pa.y + pb.y) / 2
      const v = viewRef.current
      setView(zoomAt({ ...v, x: v.x + (mx - g.mx), y: v.y + (my - g.my) }, mx, my, dist / g.dist))
      g.dist = dist
      g.mx = mx
      g.my = my
      return
    }
    if (!isToolGesture(g) || g.id !== e.pointerId) return
    const scale = viewRef.current.scale
    if (g.kind === 'draw') {
      for (const ev of list) {
        const q = local(ev)
        const w = toWorld(viewRef.current, q.x, q.y)
        const n = g.pts.length
        const dx = w.x - g.pts[n - 3]
        const dy = w.y - g.pts[n - 2]
        if ((dx * dx + dy * dy) * scale * scale < 1) continue // menos de 1 px na tela
        g.pts.push(w.x, w.y, g.pressure ? pressureOf(ev) : 0.5)
        g.samples++
      }
      scheduleLive()
    } else if (g.kind === 'shape') {
      const w = toWorld(viewRef.current, p.x, p.y)
      let x2 = w.x
      let y2 = w.y
      if (e.shiftKey) {
        const dx = x2 - g.p[0]
        const dy = y2 - g.p[1]
        if (g.tool === 'rect' || g.tool === 'ellipse') {
          const m = Math.max(Math.abs(dx), Math.abs(dy))
          x2 = g.p[0] + (dx < 0 ? -m : m)
          y2 = g.p[1] + (dy < 0 ? -m : m)
        } else {
          const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
          const len = Math.hypot(dx, dy)
          x2 = g.p[0] + Math.cos(a) * len
          y2 = g.p[1] + Math.sin(a) * len
        }
      }
      g.p = [g.p[0], g.p[1], x2, y2]
      g.samples++
      scheduleLive()
    } else {
      const r = ERASER_PX / scale
      for (const ev of list) {
        const q = local(ev)
        const w = toWorld(viewRef.current, q.x, q.y)
        const dx = w.x - g.lx
        const dy = w.y - g.ly
        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (r * 0.7)))
        for (let i = 1; i <= steps; i++) g.queue.push(g.lx + (dx * i) / steps, g.ly + (dy * i) / steps)
        g.lx = w.x
        g.ly = w.y
        g.samples++
      }
      if (e.pointerType !== 'mouse') setRing(p)
    }
    if (g.pending && canCommit(g)) commitStart(g)
    else if (!g.pending) {
      if (g.kind === 'erase') eraseQueue(g)
      else scheduleFlush()
    }
    sendCursor(p)
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.delete(e.pointerId)
    const g = gesture.current
    if (isToolGesture(g) && g.id === e.pointerId) {
      if (e.type === 'pointercancel' && g.pending) cancelTool()
      else finishTool(g)
    } else if (g.kind === 'pan' && g.id === e.pointerId) {
      gesture.current = { kind: 'none' }
      setPanning(false)
    } else if (g.kind === 'pinch' && (g.a === e.pointerId || g.b === e.pointerId)) {
      // O dedo que ficou só move: nunca começa um traço.
      const other = g.a === e.pointerId ? g.b : g.a
      const o = pointers.current.get(other)
      if (o) startPan(other, o)
      else gesture.current = { kind: 'none' }
    }
    if (e.pointerType !== 'mouse') sendCursor(null)
  }

  // ---------------------------------------------------------- barra e painel

  const closeIfPc = () => {
    if (!mobile) store.setFormatPanel(false)
  }
  const drawingTool = (t: ToolChoice): ToolChoice => (t === 'eraser' || t === 'hand' ? 'pen' : t)
  const openShapes = () => {
    if (isShape(tools.tool) && panelOpen) store.setFormatPanel(false)
    else {
      setTools({ tool: tools.shape })
      store.setFormatPanel(true)
    }
  }

  // aria-label: no PC estreito os nomes somem e fica só o ícone (o nome continua na dica e no leitor de tela).
  const toolBtn = (label: string, icon: ReactNode, active: boolean, run: () => void) => (
    <button
      type="button"
      className={`fbar-btn ${active ? 'active' : ''}`}
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={run}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
  const actBtn = (label: string, icon: ReactNode, run: () => void, disabled: boolean) => (
    <button type="button" className="fbar-btn act" disabled={disabled} aria-label={label} title={label} onClick={run}>
      {icon}
      <span>{label}</span>
    </button>
  )

  const bar = (
    <div className="fbar" role="toolbar" aria-label="Ferramentas do desenho">
      {toolBtn('Caneta', <Pen size={19} />, tools.tool === 'pen', () => setTools({ tool: 'pen' }))}
      {toolBtn('Marca-texto', <Highlighter size={19} />, tools.tool === 'marker', () => setTools({ tool: 'marker' }))}
      {toolBtn('Borracha', <Eraser size={19} />, tools.tool === 'eraser', () => setTools({ tool: 'eraser' }))}
      {toolBtn('Formas', <Shapes size={19} />, isShape(tools.tool), openShapes)}
      {!mobile && toolBtn('Mão', <Hand size={19} />, tools.tool === 'hand', () => setTools({ tool: 'hand' }))}
      <button
        type="button"
        className={`fbar-btn ${panelOpen ? 'active' : ''}`}
        aria-expanded={panelOpen}
        aria-controls="draw-panel"
        aria-label="Cor"
        title={`Cor: ${COLOR_LABEL[tools.color]} · ${SIZE_LABEL[tools.size]}`}
        onClick={() => store.setFormatPanel(!panelOpen)}
      >
        <span className={`color-dot ink-${tools.color}`} aria-hidden="true" />
        <span>Cor</span>
        {!mobile && <ChevronDown size={14} className="fbar-chevron" />}
      </button>
      {!mobile && <span className="draw-sep" aria-hidden="true" />}
      {actBtn('Desfazer', <Undo2 size={19} />, doUndo, !hist.undo)}
      {!mobile && actBtn('Refazer', <Redo2 size={19} />, doRedo, !hist.redo)}
    </div>
  )

  const panel = panelOpen && (
    <div id="draw-panel" className="draw-panel" role="group" aria-label="Cor e espessura">
      <div className="draw-colors" role="group" aria-label="Cor">
        {INK_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`draw-swatch ink-${c} ${tools.color === c ? 'selected' : ''}`}
            aria-label={COLOR_LABEL[c]}
            title={COLOR_LABEL[c]}
            aria-pressed={tools.color === c}
            onClick={() => {
              setTools({ color: c, tool: drawingTool(tools.tool) })
              closeIfPc()
            }}
          />
        ))}
      </div>
      <div className="draw-row" role="group" aria-label="Espessura">
        {SIZES.map((s) => (
          <button
            key={s}
            type="button"
            className={`draw-opt ${tools.size === s ? 'selected' : ''}`}
            aria-pressed={tools.size === s}
            onClick={() => {
              setTools({ size: s, tool: drawingTool(tools.tool) })
              closeIfPc()
            }}
          >
            <span className={`size-dot s${s} ink-${tools.color}`} aria-hidden="true" />
            {SIZE_LABEL[s]}
          </button>
        ))}
        {mobile && (
          <button type="button" className="draw-opt" disabled={!hist.redo} onClick={doRedo}>
            <Redo2 size={16} /> Refazer
          </button>
        )}
      </div>
      {isShape(tools.tool) && (
        <div className="draw-row" role="group" aria-label="Forma">
          {SHAPES.map((sh) => (
            <button
              key={sh.tool}
              type="button"
              className={`draw-opt ${tools.tool === sh.tool ? 'selected' : ''}`}
              aria-pressed={tools.tool === sh.tool}
              onClick={() => {
                setTools({ tool: sh.tool, shape: sh.tool })
                closeIfPc()
              }}
            >
              {sh.icon}
              {sh.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )

  // ---------------------------------------------------------- desenho

  let dot = 24 * view.scale
  while (dot < 12) dot *= 2
  while (dot > 48) dot /= 2
  const dots: CSSProperties = {
    backgroundSize: `${dot}px ${dot}px`,
    backgroundPosition: `${r2(view.x % dot)}px ${r2(view.y % dot)}px`,
  }
  const pct = Math.round(view.scale * 100)
  const canvasClass = [
    'drawing-canvas',
    canEdit ? `tool-${tools.tool}` : 'readonly',
    space ? 'space' : '',
    panning ? 'panning' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="drawing-body">
      {canEdit && !mobile && (
        <div className="draw-top" ref={dockRef}>
          {bar}
          {panel}
        </div>
      )}
      <div
        ref={canvasRef}
        className={canvasClass}
        role="application"
        aria-label="Área de desenho"
        style={dots}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse' && !pointers.current.has(e.pointerId)) sendCursor(null)
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <svg className="drawing-svg" aria-hidden="true">
          <g transform={`translate(${r2(view.x)} ${r2(view.y)}) scale(${view.scale})`}>
            <g className="strokes">
              {shown.map((c) => (
                <StrokePath key={c.s.id} s={c.s} d={c.d} />
              ))}
            </g>
            <path ref={liveRef} />
          </g>
        </svg>
        {ready && items.length === 0 && liveId === null && (
          <div className="draw-hint">
            {canEdit
              ? mobile
                ? 'Desenhe aqui com o dedo · dois dedos movem e dão zoom'
                : 'Desenhe aqui com o mouse · Ctrl + roda dá zoom'
              : 'Este desenho ainda está vazio.'}
          </div>
        )}
        {peers.map((pe) => (
          <div
            key={pe.id}
            className="peer-cursor"
            style={
              {
                transform: `translate(${r2(pe.x * view.scale + view.x)}px, ${r2(pe.y * view.scale + view.y)}px)`,
                '--peer': pe.color,
              } as CSSProperties
            }
          >
            <span className="peer-dot" />
            <span className="peer-name">{pe.name}</span>
          </div>
        ))}
        {ring && <div className="eraser-ring" style={{ transform: `translate(${r2(ring.x)}px, ${r2(ring.y)}px)` }} />}
      </div>
      <div className="draw-zoom" role="group" aria-label="Zoom">
        <button type="button" className="zoom-btn" aria-label="Diminuir zoom" title="Diminuir zoom" onClick={() => zoomBy(1 / 1.25)}>
          <Minus size={16} />
        </button>
        <button
          type="button"
          className="zoom-btn zoom-pct"
          aria-label={`Zoom em ${pct}%. Voltar para 100%`}
          title="Voltar para 100%"
          onClick={() => zoomBy(1 / viewRef.current.scale)}
        >
          {pct}%
        </button>
        <button type="button" className="zoom-btn" aria-label="Aumentar zoom" title="Aumentar zoom" onClick={() => zoomBy(1.25)}>
          <Plus size={16} />
        </button>
        <button
          type="button"
          className="zoom-btn"
          aria-label="Ajustar à tela"
          title="Ajustar à tela"
          onClick={() => {
            touched.current = true
            fitNow()
          }}
        >
          <Maximize size={16} />
        </button>
      </div>
      {canEdit &&
        mobile &&
        dockSlot &&
        createPortal(
          <div className="format-dock format-bottom draw-dock" ref={dockRef}>
            {panel}
            {bar}
          </div>,
          dockSlot,
        )}
    </div>
  )
}
