// Desenho: os traços moram no próprio documento da nota (Yjs), então sincronizam como
// o texto. Aqui ficam o formato dos traços, a borracha, o desfazer, as contas de zoom
// e a miniatura que aparece na lista.
//
// Nota de desenho (`note:…`): Y.Array "strokes" de Y.Map
//   { id, by, tool, color, size, pr (pressão de verdade), pts: Y.Array<int> }
//   pts em décimos de unidade do mundo; caneta e marca-texto em trios (x, y, pressão × 100),
//   formas em (x1, y1, x2, y2).

import * as Y from 'yjs'

export const DRAWING_FIELD = 'strokes'

export const INK_COLORS = ['ink', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
export type InkColor = (typeof INK_COLORS)[number]

export const TOOLS = ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse'] as const
export type Tool = (typeof TOOLS)[number]
export type ShapeTool = Extract<Tool, 'line' | 'arrow' | 'rect' | 'ellipse'>
export type SizeKey = 1 | 2 | 3

export interface StrokeData {
  id: string
  by: string
  tool: Tool
  color: InkColor
  size: SizeKey
  /** Caneta stylus com pressão de verdade; senão a pressão é simulada. */
  pressure: boolean
  /** Unidades do mundo. Caneta e marca-texto: x, y, pressão (0–1) em trios. Formas: x1, y1, x2, y2. */
  pts: number[]
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** Mudanças feitas neste aparelho pela tela de desenho: o desfazer só olha estas. */
export const DRAW_ORIGIN = { source: 'desenho-local' }

export const isFreehand = (t: Tool): t is 'pen' | 'marker' => t === 'pen' || t === 'marker'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function randomId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID().replace(/-/g, '')
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export function strokesOf(doc: Y.Doc): Y.Array<Y.Map<unknown>> {
  return doc.getArray<Y.Map<unknown>>(DRAWING_FIELD)
}

function encodePts(tool: Tool, pts: number[]): number[] {
  const out: number[] = []
  if (isFreehand(tool)) {
    for (let i = 0; i + 2 < pts.length; i += 3) {
      out.push(Math.round(pts[i] * 10), Math.round(pts[i + 1] * 10), Math.round(clamp(pts[i + 2], 0, 1) * 100))
    }
  } else {
    for (let i = 0; i < 4 && i < pts.length; i++) out.push(Math.round(pts[i] * 10))
  }
  return out
}

function decodePts(tool: Tool, raw: number[]): number[] {
  const out: number[] = []
  if (isFreehand(tool)) {
    for (let i = 0; i + 2 < raw.length; i += 3) out.push(raw[i] / 10, raw[i + 1] / 10, raw[i + 2] / 100)
  } else {
    for (let i = 0; i < 4 && i < raw.length; i++) out.push(raw[i] / 10)
  }
  return out
}

/** Lê um traço do documento, recusando o que não tem cara de traço. */
export function readStroke(m: unknown): StrokeData | null {
  if (!(m instanceof Y.Map)) return null
  const map = m as Y.Map<unknown>
  const tool = map.get('tool')
  const id = map.get('id')
  if (typeof id !== 'string' || !(TOOLS as readonly unknown[]).includes(tool)) return null
  const t = tool as Tool
  const color = map.get('color')
  const size = map.get('size')
  const raw = map.get('pts')
  const list = raw instanceof Y.Array ? (raw as Y.Array<unknown>).toArray() : Array.isArray(raw) ? raw : []
  const nums = list.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
  const pts = decodePts(t, nums)
  if (pts.length < (isFreehand(t) ? 3 : 4)) return null
  const by = map.get('by')
  return {
    id,
    by: typeof by === 'string' ? by : '',
    tool: t,
    color: (INK_COLORS as readonly unknown[]).includes(color) ? (color as InkColor) : 'ink',
    size: size === 1 || size === 2 || size === 3 ? size : 2,
    pressure: map.get('pr') === true,
    pts,
  }
}

export function readStrokes(doc: Y.Doc): StrokeData[] {
  const out: StrokeData[] = []
  for (const m of strokesOf(doc).toArray()) {
    const s = readStroke(m)
    if (s) out.push(s)
  }
  return out
}

/** Começa um traço (já visível para os outros) e devolve o mapa para acrescentar pontos. */
export function beginStroke(
  doc: Y.Doc,
  s: { by: string; tool: Tool; color: InkColor; size: SizeKey; pressure: boolean },
  first: number[],
  origin: unknown = DRAW_ORIGIN,
): Y.Map<unknown> {
  const m = new Y.Map<unknown>()
  doc.transact(() => {
    const pts = new Y.Array<number>()
    pts.push(encodePts(s.tool, first))
    m.set('id', randomId())
    m.set('by', s.by)
    m.set('tool', s.tool)
    m.set('color', s.color)
    m.set('size', s.size)
    m.set('pr', s.pressure)
    m.set('pts', pts)
    strokesOf(doc).push([m])
  }, origin)
  return m
}

/** Caneta e marca-texto: mais pontos no fim do traço. */
export function appendPoints(doc: Y.Doc, m: Y.Map<unknown>, pts: number[], origin: unknown = DRAW_ORIGIN) {
  const arr = m.get('pts')
  const tool = m.get('tool') as Tool
  if (!(arr instanceof Y.Array) || pts.length === 0) return
  doc.transact(() => (arr as Y.Array<number>).push(encodePts(tool, pts)), origin)
}

/** Formas: troca os dois cantos (enquanto arrasta). */
export function setShape(doc: Y.Doc, m: Y.Map<unknown>, pts: [number, number, number, number], origin: unknown = DRAW_ORIGIN) {
  const arr = m.get('pts')
  const tool = m.get('tool') as Tool
  if (!(arr instanceof Y.Array)) return
  const a = arr as Y.Array<number>
  doc.transact(() => {
    a.delete(0, a.length)
    a.insert(0, encodePts(tool, pts))
  }, origin)
}

/** Apaga os traços com estes ids. Devolve quantos saíram. */
export function removeStrokes(doc: Y.Doc, ids: ReadonlySet<string>, origin: unknown = DRAW_ORIGIN): number {
  if (ids.size === 0) return 0
  const arr = strokesOf(doc)
  const hit: number[] = []
  arr.forEach((m, i) => {
    if (m instanceof Y.Map && ids.has(m.get('id') as string)) hit.push(i)
  })
  if (hit.length === 0) return 0
  doc.transact(() => {
    for (let k = hit.length - 1; k >= 0; k--) arr.delete(hit[k], 1)
  }, origin)
  return hit.length
}

/** Borracha: apaga o traço inteiro que passar a menos de `r` do ponto. */
export function eraseNear(doc: Y.Doc, x: number, y: number, r: number, origin: unknown = DRAW_ORIGIN): number {
  const ids = new Set(readStrokes(doc).filter((s) => hitStroke(s, x, y, r)).map((s) => s.id))
  return removeStrokes(doc, ids, origin)
}

export function clearDrawing(doc: Y.Doc, origin: unknown = DRAW_ORIGIN) {
  const arr = strokesOf(doc)
  if (arr.length) doc.transact(() => arr.delete(0, arr.length), origin)
}

/** Desfazer/refazer só das mudanças deste aparelho. Chame `stopCapturing()` a cada gesto. */
export function makeUndo(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager(strokesOf(doc), { trackedOrigins: new Set([DRAW_ORIGIN]), captureTimeout: 600_000 })
}

// ------------------------------------------------------------ medidas

const WIDTHS: Record<'pen' | 'marker' | 'shape', [number, number, number]> = {
  pen: [3, 6, 12],
  marker: [14, 24, 40],
  shape: [2, 4, 7],
}

/** Espessura do traço em unidades do mundo. */
export function strokeWidth(tool: Tool, size: SizeKey): number {
  const set = tool === 'pen' ? WIDTHS.pen : tool === 'marker' ? WIDTHS.marker : WIDTHS.shape
  return set[size - 1]
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / len, 0, 1)
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** Pontos do contorno de uma forma (o círculo vira um polígono). */
export function shapeOutline(tool: Tool, pts: number[], steps = 24): number[] {
  const [x1, y1, x2, y2] = pts
  if (tool === 'rect') return [x1, y1, x2, y1, x2, y2, x1, y2, x1, y1]
  if (tool === 'ellipse') {
    const cx = (x1 + x2) / 2
    const cy = (y1 + y2) / 2
    const rx = Math.abs(x2 - x1) / 2
    const ry = Math.abs(y2 - y1) / 2
    const out: number[] = []
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2
      out.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a))
    }
    return out
  }
  return [x1, y1, x2, y2]
}

/** As duas pontas da cabeça da seta, a partir da ponta (x2, y2). */
export function arrowHead(pts: number[], size: number): [number, number, number, number] {
  const [x1, y1, x2, y2] = pts
  const a = Math.atan2(y2 - y1, x2 - x1)
  const len = Math.max(10, size * 4)
  return [
    x2 - len * Math.cos(a - Math.PI / 7),
    y2 - len * Math.sin(a - Math.PI / 7),
    x2 - len * Math.cos(a + Math.PI / 7),
    y2 - len * Math.sin(a + Math.PI / 7),
  ]
}

/** Pontos (x, y) por onde o traço passa, em pares. */
function polyline(s: StrokeData): number[] {
  if (isFreehand(s.tool)) {
    const out: number[] = []
    for (let i = 0; i + 2 < s.pts.length; i += 3) out.push(s.pts[i], s.pts[i + 1])
    return out
  }
  return shapeOutline(s.tool, s.pts)
}

export function hitStroke(s: StrokeData, x: number, y: number, r: number): boolean {
  const tol = r + strokeWidth(s.tool, s.size) / 2
  const p = polyline(s)
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= tol
  for (let i = 0; i + 3 < p.length; i += 2) {
    if (segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= tol) return true
  }
  if (s.tool === 'arrow') {
    const [hx1, hy1, hx2, hy2] = arrowHead(s.pts, strokeWidth(s.tool, s.size))
    if (segDist(x, y, s.pts[2], s.pts[3], hx1, hy1) <= tol || segDist(x, y, s.pts[2], s.pts[3], hx2, hy2) <= tol) return true
  }
  return false
}

export function strokeBounds(s: StrokeData): Bounds {
  const p = polyline(s)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < p.length; i += 2) {
    minX = Math.min(minX, p[i])
    maxX = Math.max(maxX, p[i])
    minY = Math.min(minY, p[i + 1])
    maxY = Math.max(maxY, p[i + 1])
  }
  const half = strokeWidth(s.tool, s.size) / 2
  return { minX: minX - half, minY: minY - half, maxX: maxX + half, maxY: maxY + half }
}

export function boundsOf(strokes: StrokeData[]): Bounds | null {
  if (strokes.length === 0) return null
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const s of strokes) {
    const sb = strokeBounds(s)
    b.minX = Math.min(b.minX, sb.minX)
    b.minY = Math.min(b.minY, sb.minY)
    b.maxX = Math.max(b.maxX, sb.maxX)
    b.maxY = Math.max(b.maxY, sb.maxY)
  }
  return b
}

// ------------------------------------------------------------ zoom

/** Tela = mundo × scale + (x, y). */
export interface View {
  x: number
  y: number
  scale: number
}

export const MIN_SCALE = 0.1
export const MAX_SCALE = 8

export function toWorld(v: View, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale }
}

/** Zoom mantendo parado o ponto da tela (sx, sy). */
export function zoomAt(v: View, sx: number, sy: number, factor: number): View {
  const scale = clamp(v.scale * factor, MIN_SCALE, MAX_SCALE)
  const w = toWorld(v, sx, sy)
  return { scale, x: sx - w.x * scale, y: sy - w.y * scale }
}

/** Enquadra o desenho na área (margem de 40), sem passar do tamanho real. */
export function fitView(b: Bounds | null, w: number, h: number, pad = 40): View {
  if (!b) return { x: w / 2, y: h / 2, scale: 1 }
  const bw = Math.max(1, b.maxX - b.minX)
  const bh = Math.max(1, b.maxY - b.minY)
  const scale = clamp(Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh, 1), MIN_SCALE, MAX_SCALE)
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  return { scale, x: w / 2 - cx * scale, y: h / 2 - cy * scale }
}

// ------------------------------------------------------------ miniatura da lista

export const THUMB_W = 160
export const THUMB_H = 100
/** Soma máxima dos caminhos da miniatura (caracteres). */
export const THUMB_MAX = 6000
const THUMB_PATH = /^[MLZ0-9 .-]{1,4000}$/
const THUMB_POINTS = 24

export interface ThumbStroke {
  c: InkColor
  w: number
  d: string
  /** Opacidade (marca-texto). */
  o?: number
}

export interface DrawingThumb {
  w: number
  h: number
  s: ThumbStroke[]
}

/** Miniatura simplificada: caminhos curtos em 160 × 100; os traços mais antigos saem primeiro se passar do limite. */
export function makeThumb(strokes: StrokeData[]): DrawingThumb | null {
  const b = boundsOf(strokes)
  if (!b) return null
  const pad = 8
  const bw = Math.max(1, b.maxX - b.minX)
  const bh = Math.max(1, b.maxY - b.minY)
  const k = Math.min((THUMB_W - 2 * pad) / bw, (THUMB_H - 2 * pad) / bh, 2)
  const ox = (THUMB_W - bw * k) / 2 - b.minX * k
  const oy = (THUMB_H - bh * k) / 2 - b.minY * k
  const pt = (x: number, y: number) => `${Math.round(x * k + ox)} ${Math.round(y * k + oy)}`
  const out: ThumbStroke[] = []
  let total = 0
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i]
    const d = thumbPath(s, pt)
    if (!d) continue
    if (total + d.length > THUMB_MAX) break
    total += d.length
    const w = Math.round(clamp(strokeWidth(s.tool, s.size) * k, 0.6, 12) * 10) / 10
    out.push(s.tool === 'marker' ? { c: s.color, w, d, o: 0.4 } : { c: s.color, w, d })
  }
  out.reverse()
  return { w: THUMB_W, h: THUMB_H, s: out }
}

function thumbPath(s: StrokeData, pt: (x: number, y: number) => string): string {
  if (isFreehand(s.tool)) {
    const n = Math.floor(s.pts.length / 3)
    if (n === 0) return ''
    const step = Math.max(1, Math.ceil(n / THUMB_POINTS))
    const parts: string[] = []
    for (let i = 0; i < n; i += step) parts.push(pt(s.pts[i * 3], s.pts[i * 3 + 1]))
    const last = pt(s.pts[(n - 1) * 3], s.pts[(n - 1) * 3 + 1])
    if (parts[parts.length - 1] !== last) parts.push(last)
    if (parts.length === 1) parts.push(parts[0])
    return `M${parts.join('L')}`
  }
  if (s.tool === 'line') return `M${pt(s.pts[0], s.pts[1])}L${pt(s.pts[2], s.pts[3])}`
  if (s.tool === 'arrow') {
    const [hx1, hy1, hx2, hy2] = arrowHead(s.pts, strokeWidth(s.tool, s.size))
    const tip = pt(s.pts[2], s.pts[3])
    return `M${pt(s.pts[0], s.pts[1])}L${tip}M${pt(hx1, hy1)}L${tip}L${pt(hx2, hy2)}`
  }
  const o = shapeOutline(s.tool, s.pts, 16)
  const parts: string[] = []
  for (let i = 0; i + 1 < o.length; i += 2) parts.push(pt(o[i], o[i + 1]))
  return `M${parts.join('L')}Z`
}

const numIn = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null

/** Lê a miniatura gravada na nota, descartando o que não for caminho simples ou cor da paleta. */
export function readThumb(v: unknown): DrawingThumb | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (!Array.isArray(o.s)) return null
  const s: ThumbStroke[] = []
  let total = 0
  for (const it of o.s.slice(0, 400)) {
    if (!it || typeof it !== 'object') continue
    const t = it as Record<string, unknown>
    if (typeof t.d !== 'string' || !THUMB_PATH.test(t.d)) continue
    total += t.d.length
    if (total > THUMB_MAX * 2) break
    const c = (INK_COLORS as readonly unknown[]).includes(t.c) ? (t.c as InkColor) : 'ink'
    const op = numIn(t.o, 0, 1)
    const stroke: ThumbStroke = { c, w: numIn(t.w, 0.1, 40) ?? 1, d: t.d }
    if (op !== null) stroke.o = op
    s.push(stroke)
  }
  return { w: numIn(o.w, 1, 400) ?? THUMB_W, h: numIn(o.h, 1, 400) ?? THUMB_H, s }
}
