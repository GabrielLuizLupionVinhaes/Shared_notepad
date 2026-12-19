// Conteúdo de exemplo da simulação (navegador e capturas de tela).

import * as Y from 'yjs'
import { countTasks, noteText, writeBlocks, type Block } from './content'
import { beginStroke, makeThumb, readStrokes, type InkColor, type SizeKey, type Tool } from './drawing'
import {
  makePreview,
  noteDocId,
  notebookDocId,
  type NoteColor,
  type NotebookColor,
  type SharedWith,
} from './model'
import type { PersonInfo } from './types'

const MIN = 60_000
const H = 60 * MIN
const D = 24 * H

export const ME = { id: 'p-lucas', name: 'Lucas' }
export const ANA = { id: 'p-ana', name: 'Ana' }

export const DEVICES = {
  pc: 'd-pc',
  myPhone: 'd-lucas-cel',
  anaPhone: 'd-ana-cel',
}

export function samplePeople(now: number, online: { anaPhone: boolean; myPhone: boolean }): PersonInfo[] {
  return [
    {
      id: ME.id,
      name: ME.name,
      devices: [
        { id: DEVICES.pc, name: 'Computador', online: true, lastSeen: now, isHub: true },
        {
          id: DEVICES.myPhone,
          name: 'Celular do Lucas',
          online: online.myPhone,
          lastSeen: online.myPhone ? now : now - 2 * H,
          isHub: false,
        },
      ],
    },
    {
      id: ANA.id,
      name: ANA.name,
      devices: [
        {
          id: DEVICES.anaPhone,
          name: 'Celular da Ana',
          online: online.anaPhone,
          lastSeen: online.anaPhone ? now : now - 35 * MIN,
          isHub: false,
        },
      ],
    },
  ]
}

interface SampleNote {
  id: string
  title: string
  pinned?: boolean
  color?: NoteColor
  by: typeof ME | typeof ANA
  createdAgo: number
  updatedAgo: number
  trashedAgo?: number
  blocks: Block[]
  /** Nota de desenho: os traços no lugar do texto. */
  drawing?: SampleStroke[]
}

export interface SampleStroke {
  tool: Tool
  color: InkColor
  size: SizeKey
  /** Caneta e marca-texto: x, y, pressão em trios. Formas: x1, y1, x2, y2. */
  pts: number[]
}

/** Traço à mão livre ao longo de uma curva, com um tremido leve de mão. */
function hand(n: number, f: (t: number) => [number, number]): number[] {
  const out: number[] = []
  for (let i = 0; i <= n; i++) {
    const [x, y] = f(i / n)
    const wobble = Math.sin(i * 1.7) * 0.6
    out.push(Math.round((x + wobble) * 10) / 10, Math.round((y - wobble) * 10) / 10, 0.5)
  }
  return out
}

const curve = (x1: number, y1: number, cx: number, cy: number, x2: number, y2: number, n = 16) =>
  hand(n, (t) => [(1 - t) ** 2 * x1 + 2 * (1 - t) * t * cx + t * t * x2, (1 - t) ** 2 * y1 + 2 * (1 - t) * t * cy + t * t * y2])

const heart = (cx: number, cy: number, k: number) =>
  hand(48, (t) => {
    const a = t * Math.PI * 2
    return [cx + k * 16 * Math.sin(a) ** 3, cy - k * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))]
  })

const ring = (cx: number, cy: number, r: number) => hand(40, (t) => [cx + r * Math.cos(t * Math.PI * 2), cy + r * Math.sin(t * Math.PI * 2)])

function star(cx: number, cy: number, r: number): number[] {
  const corners: Array<[number, number]> = []
  for (let k = 0; k <= 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5
    const rr = k % 2 === 0 ? r : r * 0.45
    corners.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)])
  }
  return hand(40, (t) => {
    const pos = t * 10
    const i = Math.min(9, Math.floor(pos))
    const f = pos - i
    return [corners[i][0] + (corners[i + 1][0] - corners[i][0]) * f, corners[i][1] + (corners[i + 1][1] - corners[i][1]) * f]
  })
}

/** "Planta da sala": o primeiro traço é o contorno (a checagem da borracha passa na parede da esquerda). */
const PLANTA: SampleStroke[] = [
  { tool: 'rect', color: 'ink', size: 3, pts: [0, 0, 640, 420] },
  { tool: 'marker', color: 'yellow', size: 2, pts: curve(150, 0, 255, 1, 360, 0, 12) },
  { tool: 'rect', color: 'purple', size: 3, pts: [410, 16, 600, 32] },
  { tool: 'ellipse', color: 'orange', size: 2, pts: [90, 125, 350, 275] },
  { tool: 'rect', color: 'ink', size: 2, pts: [170, 170, 270, 230] },
  { tool: 'rect', color: 'blue', size: 2, pts: [40, 300, 300, 392] },
  { tool: 'line', color: 'blue', size: 1, pts: [127, 300, 127, 392] },
  { tool: 'line', color: 'blue', size: 1, pts: [213, 300, 213, 392] },
  { tool: 'ellipse', color: 'green', size: 2, pts: [555, 325, 615, 385] },
  { tool: 'pen', color: 'green', size: 2, pts: curve(585, 355, 555, 300, 525, 292) },
  { tool: 'pen', color: 'green', size: 2, pts: curve(585, 355, 590, 292, 612, 270) },
  { tool: 'arrow', color: 'red', size: 2, pts: [730, 210, 660, 210] },
  { tool: 'pen', color: 'pink', size: 2, pts: heart(470, 222, 2.2) },
]

/** O que a "Ana" desenha sozinha na "Planta da sala" (modo ao vivo). */
export const LIVE_STROKES: SampleStroke[] = [
  { tool: 'pen', color: 'orange', size: 2, pts: ring(345, 352, 20) },
  { tool: 'pen', color: 'red', size: 2, pts: star(470, 112, 30) },
  { tool: 'pen', color: 'pink', size: 2, pts: hand(30, (t) => [430 + t * 80, 282 + Math.sin(t * Math.PI * 4) * 5]) },
]

interface SampleNotebook {
  id: string
  local?: boolean
  name: string
  color: NotebookColor
  sharedWith: SharedWith | null
  owner: typeof ME | typeof ANA
  createdAgo: number
  notes: SampleNote[]
}

const NOTEBOOKS: SampleNotebook[] = [
  {
    id: 'casa',
    name: 'Casa',
    color: 'orange',
    sharedWith: 'all',
    owner: ME,
    createdAgo: 60 * D,
    notes: [
      {
        id: 'mercado',
        title: 'Lista do mercado',
        pinned: true,
        color: 'yellow',
        by: ANA,
        createdAgo: 9 * D,
        updatedAgo: 4 * MIN,
        blocks: [
          {
            type: 'tasks',
            items: [
              ['Arroz 5 kg', true],
              ['Feijão carioca', false],
              ['Café', true],
              ['Leite (6 caixas)', false],
              ['Pão de queijo congelado', false],
              ['Frutas da semana: banana, maçã e mamão', false],
              ['Detergente', true],
            ],
          },
          { type: 'p', content: ['Se tiver promoção de ', { text: 'azeite', bold: true }, ', pegar 2.'] },
        ],
      },
      {
        id: 'contas',
        title: 'Contas de dezembro',
        by: ME,
        createdAgo: 17 * D,
        updatedAgo: 20 * H,
        blocks: [
          { type: 'h', level: 2, text: 'Vencimentos' },
          {
            type: 'tasks',
            items: [
              ['Condomínio — dia 5', true],
              ['Luz — dia 10', true],
              ['Internet — dia 15 (débito automático)', false],
              ['Cartão — dia 20', false],
            ],
          },
          {
            type: 'p',
            content: [{ text: 'Lembrete:', bold: true }, ' separar o 13º para o IPVA de janeiro.'],
          },
        ],
      },
      {
        id: 'planta',
        title: 'Planta da sala',
        by: ANA,
        createdAgo: 6 * D,
        updatedAgo: 50 * MIN,
        blocks: [],
        drawing: PLANTA,
      },
      {
        id: 'fds',
        title: 'Ideias para o fim de semana',
        color: 'green',
        by: ANA,
        createdAgo: 3 * D,
        updatedAgo: 2 * D,
        blocks: [
          {
            type: 'bullets',
            items: [
              'Feira de artesanato na praça (sábado de manhã)',
              'Ver o que está em cartaz no cinema',
              'Almoço de domingo na casa da sua mãe',
              'Arrumar o quarto de hóspedes',
            ],
          },
        ],
      },
      {
        id: 'reforma',
        title: 'Orçamentos — reforma do banheiro',
        color: 'blue',
        by: ME,
        createdAgo: 12 * D,
        updatedAgo: 6 * D,
        blocks: [
          { type: 'p', content: 'Pedreiro (Sr. João): R$ 3.800, uns 12 dias de obra.' },
          { type: 'p', content: 'Loja de pisos: porcelanato 60×60 a R$ 79/m².' },
          {
            type: 'p',
            content: [{ text: 'Falta:', highlight: true }, ' orçamento do vidraceiro para o box.'],
          },
        ],
      },
      {
        id: 'rascunho',
        title: 'Rascunho',
        by: ME,
        createdAgo: 5 * D,
        updatedAgo: 4 * D,
        trashedAgo: 3 * D,
        blocks: [{ type: 'p', content: 'Ligar para o técnico da máquina de lavar.' }],
      },
    ],
  },
  {
    id: 'viagem',
    name: 'Viagem de fim de ano',
    color: 'blue',
    sharedWith: 'all',
    owner: ANA,
    createdAgo: 30 * D,
    notes: [
      {
        id: 'roteiro',
        title: 'Roteiro — Serra Gaúcha',
        by: ANA,
        createdAgo: 20 * D,
        updatedAgo: 70 * MIN,
        blocks: [
          { type: 'h', level: 2, text: 'Dia 1 — Gramado' },
          { type: 'bullets', items: ['Check-in na pousada às 14h', 'Rua Coberta e Lago Negro', 'Jantar: fondue'] },
          { type: 'h', level: 2, text: 'Dia 2 — Canela' },
          { type: 'bullets', items: ['Cascata do Caracol', 'Catedral de Pedra'] },
        ],
      },
      {
        id: 'mala',
        title: 'Mala',
        by: ME,
        createdAgo: 6 * D,
        updatedAgo: 26 * H,
        blocks: [
          {
            type: 'tasks',
            items: [
              ['Casacos', true],
              ['Carregadores', false],
              ['Remédios', true],
              ['Documentos', false],
              ['Protetor solar', false],
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'receitas',
    name: 'Receitas',
    color: 'green',
    sharedWith: 'all',
    owner: ANA,
    createdAgo: 90 * D,
    notes: [
      {
        id: 'bolo',
        title: 'Bolo de cenoura da vó',
        color: 'orange',
        by: ANA,
        createdAgo: 40 * D,
        updatedAgo: 11 * D,
        blocks: [
          { type: 'h', level: 3, text: 'Massa' },
          {
            type: 'bullets',
            items: [
              '3 cenouras médias',
              '4 ovos',
              '1 xícara de óleo',
              '2 xícaras de açúcar',
              '2 xícaras de farinha de trigo',
              '1 colher (sopa) de fermento',
            ],
          },
          { type: 'h', level: 3, text: 'Cobertura' },
          { type: 'p', content: '1 caixa de leite condensado, 4 colheres de chocolate em pó e 1 colher de manteiga.' },
          {
            type: 'numbers',
            items: [
              'Bater cenoura, ovos e óleo no liquidificador.',
              'Misturar com o açúcar e a farinha; por último, o fermento.',
              'Forno a 180 °C por uns 40 minutos.',
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'presentes',
    name: 'Presentes de Natal',
    color: 'purple',
    sharedWith: [],
    owner: ME,
    createdAgo: 15 * D,
    notes: [
      {
        id: 'ideias',
        title: 'Ideias de presente',
        by: ME,
        createdAgo: 15 * D,
        updatedAgo: 3 * D,
        blocks: [
          {
            type: 'tasks',
            items: [
              ['Livro que a Ana comentou', true],
              ['Vale-massagem', false],
              ['Lembrancinha para os sobrinhos', false],
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'rascunhos',
    local: true,
    name: 'Rascunhos',
    color: 'gray',
    sharedWith: null,
    owner: ME,
    createdAgo: 8 * D,
    notes: [
      {
        id: 'rapidas',
        title: 'Anotações rápidas',
        by: ME,
        createdAgo: 8 * D,
        updatedAgo: 5 * H,
        blocks: [{ type: 'p', content: 'Esta nota fica só neste aparelho e não vai para ninguém.' }],
      },
    ],
  },
]

/** Monta todos os documentos de exemplo. */
export function sampleDocs(now: number, opts: { includeLocal: boolean }): Map<string, Y.Doc> {
  const docs = new Map<string, Y.Doc>()
  for (const nb of NOTEBOOKS) {
    if (nb.local && !opts.includeLocal) continue
    const local = nb.local === true
    const nbDoc = new Y.Doc()
    nbDoc.transact(() => {
      const meta = nbDoc.getMap('meta')
      meta.set('name', nb.name)
      meta.set('color', nb.color)
      if (nb.sharedWith !== null) meta.set('sharedWith', nb.sharedWith)
      meta.set('createdAt', now - nb.createdAgo)
      meta.set('createdBy', nb.owner.id)
    })
    for (const n of nb.notes) {
      const noteDoc = new Y.Doc()
      if (n.drawing) {
        for (const st of n.drawing) {
          beginStroke(noteDoc, { by: n.by.id, tool: st.tool, color: st.color, size: st.size, pressure: false }, st.pts, null)
        }
      } else writeBlocks(noteDoc, n.blocks)
      const [done, total] = n.drawing ? [0, 0] : countTasks(noteDoc)
      nbDoc.transact(() => {
        const e = new Y.Map<unknown>()
        e.set('title', n.title)
        e.set('preview', n.drawing ? '' : makePreview(noteText(noteDoc)))
        if (n.drawing) {
          e.set('kind', 'drawing')
          e.set('thumb', makeThumb(readStrokes(noteDoc)))
        }
        e.set('pinned', n.pinned === true)
        e.set('color', n.color ?? 'none')
        e.set('createdAt', now - n.createdAgo)
        e.set('createdBy', n.by.name)
        e.set('createdById', n.by.id)
        e.set('updatedAt', now - n.updatedAgo)
        e.set('updatedBy', n.by.name)
        e.set('updatedById', n.by.id)
        e.set('trashedAt', n.trashedAgo === undefined ? null : now - n.trashedAgo)
        e.set('tasksDone', done)
        e.set('tasksTotal', total)
        nbDoc.getMap('notes').set(n.id, e)
      })
      docs.set(noteDocId(nb.id, n.id, local), noteDoc)
    }
    docs.set(notebookDocId(nb.id, local), nbDoc)
  }
  return docs
}

/** Itens que a "Ana" vai acrescentando na lista do mercado (modo ao vivo). */
export const LIVE_ITEMS = ['Requeijão', 'Biscoito de polvilho', 'Ovos (2 dúzias)', 'Sabão em pó', 'Tomate e cebola']
