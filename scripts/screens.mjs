// Capturas de tela da interface usando a simulação (sem o núcleo Rust).
// Uso: npm run screens   → salva em ./screens/*.png
//      ONLY=nome1,nome2 npm run screens   → roda só essas capturas/checagens
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from '@playwright/test'

const OUT = new URL('../screens/', import.meta.url)
await mkdir(OUT, { recursive: true })

// Porta própria: o servidor de desenvolvimento (1420) pode continuar ligado ao mesmo tempo.
const PORT = Number(process.env.SCREENS_PORT ?? 1421)
const server = await createServer({ server: { port: PORT, strictPort: true }, logLevel: 'error' })
await server.listen()
const base = `http://localhost:${PORT}/`

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' })
const desktop = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'pt-BR' }
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'light',
  locale: 'pt-BR',
}

async function shot(name, opts, query, steps = async () => {}) {
  if (skip(name)) return
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  try {
    await page.goto(base + query)
    await page.waitForSelector('.app, .onboarding, .lock-screen', { timeout: 15000 })
    await steps(page)
    await page.waitForTimeout(400)
    if (errors.length) console.log(`  ${name}: erros no console:\n   - ${errors.join('\n   - ')}`)
    else console.log(`  ${name}: ok`)
  } catch (err) {
    // Uma captura que falha não derruba as outras: fica registrada e a foto mostra onde parou.
    const msg = err instanceof Error ? err.message.split('\n')[0] : String(err)
    failures.push(`${name}: ${msg}`)
    console.log(`  ${name}: FALHOU`)
  }
  await page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, OUT)) })
  await ctx.close()
}

const failures = []
const only = process.env.ONLY ? process.env.ONLY.split(',').map((x) => x.trim()) : null
const skip = (name) => only !== null && !only.includes(name)

// Igual a shot(), mas sem foto: só confere a tela e registra o que deu errado.
async function check(name, opts, query, steps) {
  if (skip(name)) return
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  try {
    await page.goto(base + query)
    await page.waitForSelector('.app, .onboarding, .lock-screen', { timeout: 15000 })
    await steps(page)
    if (errors.length) throw new Error(`erros na página: ${errors.join(' | ')}`)
    console.log(`  ${name}: ok`)
  } catch (err) {
    const msg = err instanceof Error ? err.message.split('\n')[0] : String(err)
    failures.push(`${name}: ${msg}`)
    console.log(`  ${name}: FALHOU`)
  } finally {
    await ctx.close()
  }
}

/** Espera o elemento aparecer (ignora cópias escondidas, como opções de uma lista); se não aparecer, explica o que faltou. */
async function must(locator, what) {
  try {
    await locator.filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 4000 })
  } catch {
    throw new Error(`não achei ${what}`)
  }
}

/** O elemento não pode estar visível agora (espera a tela assentar antes de olhar). */
async function mustNot(locator, what) {
  await locator.page().waitForTimeout(250)
  if ((await locator.filter({ visible: true }).count()) > 0) throw new Error(`não devia aparecer ${what}`)
}

// ---- bloqueio do app
const lockScreen = (page) => page.locator('.lock-screen')
/** Ajustes → "Pedir senha para abrir" → cria a senha. */
async function enableLock(page, pw) {
  await page.evaluate(() => window.__store.openSettings())
  await page.getByRole('switch', { name: 'Pedir senha para abrir' }).click()
  const d = page.getByRole('dialog', { name: 'Criar a senha do app' })
  await d.getByLabel('Senha', { exact: true }).fill(pw)
  await d.getByLabel('Repita a senha', { exact: true }).fill(pw)
  await d.getByRole('button', { name: 'Ligar o bloqueio' }).click()
  await must(page.getByRole('switch', { name: 'Pedir senha para abrir', checked: true }), 'o bloqueio ligado em Ajustes')
}
/** Fecha e abre o app de novo (a senha fica guardada no aparelho; as notas de exemplo voltam). */
async function relaunch(page) {
  await page.reload()
  await page.waitForSelector('.app, .onboarding, .lock-screen', { timeout: 15000 })
  await page.waitForFunction(() => window.__store?.getState().phase !== 'loading')
}
async function typePassword(page, pw) {
  await lockScreen(page).getByLabel('Senha', { exact: true }).fill(pw)
  await lockScreen(page).getByRole('button', { name: 'Entrar', exact: true }).click()
}
/** Simulação da janela de digital do Android: toca no botão pedido e espera a janela fechar. */
async function fakeBio(page, button) {
  const d = page.getByRole('dialog', { name: 'Digital (simulação)' })
  await must(d, 'a janela da digital')
  await d.getByRole('button', { name: button }).click()
  await d.waitFor({ state: 'detached' })
}
const setVisibility = (page, v) =>
  page.evaluate((v) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
    document.dispatchEvent(new Event('visibilitychange'))
  }, v)

const shortcut = (page, name) => page.getByRole('tablist', { name: 'Blocos' }).getByRole('tab', { name })

const openDialog = (page, dialog) => page.evaluate((d) => window.__store.openDialog(d), dialog)
const notebookId = (page, name) =>
  page.evaluate((n) => window.__store.getState().notebooks.find((b) => b.name === n)?.docId ?? null, name)

const openNote = (title) => async (page) => {
  await page.getByRole('button', { name: new RegExp(title) }).first().click()
  await page.waitForSelector('.tiptap')
}

// Desenho
const drawArea = (page) => page.locator('[aria-label="Área de desenho"]')
const openDrawing = (title) => async (page) => {
  await page.getByRole('button', { name: new RegExp(title) }).first().click()
  await drawArea(page).waitFor({ state: 'visible' })
  await page.waitForTimeout(150)
}
const strokeCount = (page) => page.locator('.strokes path').count()
async function waitStrokes(page, ok, what, timeout = 4000) {
  const end = Date.now() + timeout
  let n = await strokeCount(page)
  while (!ok(n)) {
    if (Date.now() > end) throw new Error(`não vi ${what} (traços: ${n})`)
    await page.waitForTimeout(100)
    n = await strokeCount(page)
  }
}
/** O número do botão de zoom (ex.: "76%" → 76). */
const zoomPct = async (page) => Number((await page.locator('.zoom-pct').innerText()).replace(/\D/g, ''))
/** Toques sintéticos na área de desenho: [tipo, dedo, x, y, ponteiro = 'touch'] a partir do centro da área. */
const touches = (page, build) =>
  page.evaluate((src) => {
    const el = document.querySelector('[aria-label="Área de desenho"]')
    const r = el.getBoundingClientRect()
    const list = new Function('cx', 'cy', `return (${src})(cx, cy)`)(r.left + r.width / 2, r.top + r.height / 2)
    for (const [type, id, x, y, kind = 'touch'] of list) {
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 100 + id,
          pointerType: kind,
          isPrimary: id === 1,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
          buttons: type === 'pointerup' ? 0 : 1,
          pressure: type === 'pointerup' ? 0 : 0.5,
        }),
      )
    }
  }, build.toString())

try {
  // ---- PC
  await shot('01-pc-central', desktop, '?mock=hub&live=1', async (page) => {
    await page.locator('.sidebar').getByRole('button', { name: /^Casa/ }).click()
    await openNote('Lista do mercado')(page)
    await page.waitForTimeout(6500) // a "Ana" acrescenta itens
  })
  await shot('02-pc-recolhida', desktop, '?mock=hub', async (page) => {
    await page.getByRole('button', { name: 'Recolher barra' }).click()
    await page.getByRole('button', { name: 'Casa', exact: true }).click()
    await openNote('Lista do mercado')(page)
  })
  await shot('03-pc-novo-bloco', desktop, '?mock=hub', async (page) => {
    await page.getByRole('button', { name: 'Novo bloco' }).first().click()
    await page.getByPlaceholder(/Casa, Viagem/).fill('Pets')
  })
  await shot('04-pc-convite', desktop, '?mock=hub', async (page) => {
    await page.getByRole('button', { name: 'Convidar alguém' }).first().click()
    await page.getByPlaceholder('Ex.: Ana').fill('Ana')
    await page.getByRole('button', { name: 'Gerar convite' }).click()
    await page.waitForSelector('.qr img')
  })
  await shot('05-pc-ajustes', desktop, '?mock=hub', async (page) => {
    await page.getByRole('button', { name: 'Ajustes' }).first().click()
  })
  await shot('06-pc-escuro', { ...desktop, colorScheme: 'dark' }, '?mock=hub', async (page) => {
    await page.locator('.sidebar').getByRole('button', { name: /^Receitas/ }).click()
    await openNote('Bolo de cenoura')(page)
    // Só abrir a nota não pode contar como edição.
    await page.waitForTimeout(1200)
    const meta = await page.locator('.note-meta').innerText()
    if (/Editado por você/i.test(meta)) failures.push(`abrir a nota mudou quem editou: "${meta}"`)
  })

  // ---- Celular
  await shot('07-cel-inicio', phone, '?mock=member&mobile=1')
  await shot('08-cel-atalho', phone, '?mock=member&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
  })
  await shot('09-cel-menu', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
  })
  await shot('10-cel-nota-texto', phone, '?mock=member&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openNote('Lista do mercado')(page)
    await page.locator('.tiptap').click()
    await page.getByRole('button', { name: 'Texto', exact: true }).tap()
  })
  await shot('11-cel-nova-nota', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Nova nota' }).click()
  })
  await shot('12-cel-novo-bloco', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Novo bloco' }).click()
    await page.getByPlaceholder(/Casa, Viagem/).fill('Pets')
  })
  await shot('13-cel-sem-conexao', phone, '?mock=offline&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openNote('Lista do mercado')(page)
  })
  await shot('14-cel-ajustes', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Ajustes' }).click()
  })

  // ---- Boas-vindas
  await shot('15-pc-boas-vindas', desktop, '?mock=new')
  await shot('16-cel-entrar', phone, '?mock=new&mobile=1')
  await shot('17-cel-nota-pessoal', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Nova nota' }).click()
    await page.getByRole('dialog', { name: 'Nova nota' }).getByText('Compartilhar com Ana').click()
  })
  await shot('18-cel-desenho', phone, '?mock=member&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openDrawing('Planta da sala')(page)
    await touches(page, (cx, cy) => [
      ['pointerdown', 1, cx - 60, cy + 40],
      ...Array.from({ length: 14 }, (_, i) => ['pointermove', 1, cx - 60 + (i + 1) * 9, cy + 40 + Math.sin(i / 2) * 14]),
      ['pointerup', 1, cx + 66, cy + 40],
    ])
    await page.getByRole('toolbar', { name: 'Ferramentas do desenho' }).getByRole('button', { name: 'Cor', exact: true }).click()
  })
  await shot('19-pc-desenho', desktop, '?mock=hub&live=1', async (page) => {
    await openDrawing('Planta da sala')(page)
    await page.locator('.peer-cursor').waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(700)
  })

  // ---- Checagens (sem foto)
  await shot('20-cel-bloqueio', phone, '?mock=member&mobile=1', async (page) => {
    await enableLock(page, '2580')
    await page.getByRole('switch', { name: 'Entrar com a digital' }).click()
    await fakeBio(page, 'Tocar no sensor')
    await relaunch(page)
    await fakeBio(page, 'Digitar a senha')
    await must(lockScreen(page).getByRole('button', { name: 'Usar a digital' }), 'o botão "Usar a digital"')
  })
  await shot('21-pc-ajustes-bloqueio', desktop, '?mock=hub', async (page) => {
    await enableLock(page, '4321')
    await page.locator('#lock').scrollIntoViewIfNeeded()
  })

  await check('nova-nota-celular', phone, '?mock=member&mobile=1', async (page) => {
    await openDialog(page, { kind: 'newNote' })
    const dlg = page.getByRole('dialog')
    await must(dlg.getByRole('button', { name: 'Nota', exact: true }), 'o botão "Nota"')
    await must(dlg.getByRole('button', { name: 'Lista de tarefas', exact: true }), 'o botão "Lista de tarefas"')
    await must(dlg.getByLabel('No bloco'), 'o seletor "No bloco"')
    await dlg.getByRole('button', { name: 'Lista de tarefas', exact: true }).click()
    await must(page.locator('.tiptap ul[data-type="taskList"]'), 'a lista de tarefas na nota nova')
  })
  await check('nova-nota-offline', phone, '?mock=offline&mobile=1', async (page) => {
    await openDialog(page, { kind: 'newNote' })
    await must(page.getByRole('dialog').getByText(/só neste celular/i), 'o aviso "Só neste celular" na escolha')
  })
  await check('novo-bloco', desktop, '?mock=hub', async (page) => {
    await page.getByRole('button', { name: 'Novo bloco' }).first().click()
    const dlg = page.getByRole('dialog')
    await must(dlg.getByRole('radio', { name: /^Todos/ }), 'a escolha "Todos"')
    await must(dlg.getByRole('radio', { name: /^Só eu/ }), 'a escolha "Só eu"')
    await mustNot(dlg.getByRole('radio', { name: /^Escolher pessoas/ }), '"Escolher pessoas" antes de "Mais opções"')
    await mustNot(dlg.getByRole('radio', { name: /^Só neste computador/ }), '"Só neste computador" antes de "Mais opções"')
    await dlg.getByRole('button', { name: 'Mais opções' }).click()
    await must(dlg.getByRole('radio', { name: /^Escolher pessoas/ }), '"Escolher pessoas" em "Mais opções"')
    await must(dlg.getByRole('radio', { name: /^Só neste computador/ }), '"Só neste computador" em "Mais opções"')
  })
  await check('editar-bloco-pessoas', desktop, '?mock=hub', async (page) => {
    // Bloco que usa "Escolher pessoas": "Mais opções" já vem aberto.
    const id = await page.evaluate(async () => {
      const s = window.__store
      const ana = s.getState().people.find((p) => p.name === 'Ana')
      return s.createNotebook({ name: 'Surpresa', color: 'blue', sharing: [ana.id] })
    })
    await openDialog(page, { kind: 'notebook', docId: id })
    const dlg = page.getByRole('dialog')
    await must(dlg.getByRole('radio', { name: /^Escolher pessoas/, checked: true }), '"Escolher pessoas" marcado sem abrir "Mais opções"')
  })
  await check('inicio-celular', phone, '?mock=member&mobile=1', async (page) => {
    await must(page.getByRole('button', { name: /Lista do mercado/ }), 'o cartão "Lista do mercado" na tela inicial')
    await shortcut(page, 'Receitas').click()
    await must(page.getByRole('button', { name: /Bolo de cenoura/ }), 'o cartão "Bolo de cenoura" no atalho Receitas')
    await mustNot(page.getByRole('button', { name: /Lista do mercado/ }), '"Lista do mercado" no atalho Receitas')
    await must(page.getByRole('button', { name: 'Editar bloco' }), 'o botão "Editar bloco"')
  })
  await check('menu-celular', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    const menu = page.getByRole('dialog', { name: 'Menu' })
    await must(menu, 'o menu ☰ aberto')
    await menu.getByRole('button', { name: /Viagem de fim de ano/ }).click()
    await mustNot(page.getByRole('dialog', { name: 'Menu' }), 'o menu depois de escolher um bloco')
    await must(page.getByRole('tab', { name: /Viagem de fim de ano/, selected: true }), 'o atalho "Viagem de fim de ano" escolhido')
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: /Lixeira/ }).click()
    await must(page.getByRole('heading', { name: 'Lixeira' }), 'a tela da Lixeira')
    await page.getByRole('button', { name: 'Voltar' }).click()
    await must(page.getByRole('tablist', { name: 'Blocos' }), 'a tela inicial depois de voltar')
  })
  await check('muitos-blocos', phone, '?mock=hub&mobile=1', async (page) => {
    await page.evaluate(async () => {
      for (let i = 1; i <= 6; i++) {
        await window.__store.createNotebook({ name: `Bloco ${i} ${'x'.repeat(22)}`, color: 'green', sharing: 'all' })
      }
    })
    await must(shortcut(page, 'Bloco 6'), 'o atalho do sexto bloco')
    const m = await page.evaluate(() => {
      const el = document.querySelector('.shortcuts')
      return { sw: el?.scrollWidth ?? 0, cw: el?.clientWidth ?? 0, doc: document.documentElement.scrollWidth, win: window.innerWidth }
    })
    if (!(m.sw > m.cw)) throw new Error(`os atalhos não rolam para o lado (scrollWidth ${m.sw}, clientWidth ${m.cw})`)
    if (m.doc > m.win) throw new Error(`a página rola na horizontal (${m.doc} > ${m.win})`)
  })
  await check('offline-sem-nova-nota', phone, '?mock=offline&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await mustNot(page.getByRole('button', { name: 'Nova nota' }), '"Nova nota" no atalho Casa sem conexão')
    await shortcut(page, 'Todas').click()
    await must(page.getByRole('button', { name: 'Nova nota' }), '"Nova nota" em Todas sem conexão')
  })
  await check('painel-texto', phone, '?mock=hub&mobile=1', async (page) => {
    await openNote('Contas de dezembro')(page)
    await page.locator('.tiptap').click()
    await page.keyboard.press('Control+End')
    // Toques de verdade (touch), como no celular: o editor não pode perder o foco.
    await page.getByRole('button', { name: 'Texto', exact: true }).tap()
    const panel = page.getByRole('group', { name: 'Formatação' })
    await must(panel, 'o painel "Texto"')
    await panel.getByRole('button', { name: 'Negrito', exact: true }).tap()
    await page.keyboard.type('xyz')
    const r = await page.evaluate(() => ({
      bold: [...document.querySelectorAll('.tiptap strong')].some((el) => (el.textContent ?? '').includes('xyz')),
      focus: !!document.activeElement?.closest('.tiptap'),
    }))
    if (!r.focus) throw new Error('o editor perdeu o foco ao tocar no painel')
    if (!r.bold) throw new Error('"Negrito" não foi aplicado ao texto digitado')
    // Saiu do editor: o painel fecha.
    await page.getByLabel('Título da nota').tap()
    await mustNot(panel, 'o painel depois que o editor perdeu o foco')
  })
  await check('barra-pc', desktop, '?mock=hub', async (page) => {
    await openNote('Contas de dezembro')(page)
    const pane = page.locator('.editor-pane')
    for (const name of ['Tarefas', 'Lista', 'Texto', 'Desfazer']) {
      await must(pane.getByRole('button', { name, exact: true }), `o botão "${name}" na barra do editor`)
    }
  })
  await check('recolher-pc', desktop, '?mock=hub', async (page) => {
    const rail = page.getByRole('complementary', { name: 'Barra lateral recolhida' })
    await page.getByRole('button', { name: 'Recolher barra' }).click()
    await must(rail, 'a faixa da barra recolhida')
    await mustNot(page.getByLabel('Buscar nas notas'), 'o campo de busca com a barra recolhida')
    await page.reload()
    await page.waitForSelector('.app')
    await must(rail, 'a faixa depois de recarregar a página')
    await page.getByRole('button', { name: 'Buscar', exact: true }).click()
    await must(page.getByLabel('Buscar nas notas'), 'o campo de busca depois de "Buscar"')
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null)
    if (focused !== 'Buscar nas notas') throw new Error(`o cursor não foi para a busca (foco em "${focused}")`)
  })
  await check('pc-estreito', { ...desktop, viewport: { width: 950, height: 700 } }, '?mock=hub', async (page) => {
    await openNote('Contas de dezembro')(page)
    const measure = () =>
      page.evaluate(() => {
        const bar = document.querySelector('.fbar')
        return { doc: document.documentElement.scrollWidth, bar: bar ? bar.scrollWidth - bar.clientWidth : 0 }
      })
    let m = await measure()
    if (m.doc > 950) throw new Error(`com a barra aberta a página rola na horizontal (${m.doc} px)`)
    if (m.bar > 0) throw new Error(`com a barra aberta a barra da nota não cabe (${m.bar} px a mais)`)
    // Nome longo de bloco: os botões do cabeçalho não podem engolir o título.
    await page.locator('.sidebar').getByRole('button', { name: /^Viagem de fim de ano/ }).click()
    const cut = await page.evaluate(() => {
      const h = document.querySelector('.note-list .pane-title h2')
      return h ? h.scrollWidth - h.clientWidth : -1
    })
    if (cut !== 0) throw new Error(`o título do bloco ficou cortado no cabeçalho (${cut} px)`)
    await page.getByRole('button', { name: 'Recolher barra' }).click()
    m = await measure()
    if (m.doc > 950) throw new Error(`com a barra recolhida a página rola na horizontal (${m.doc} px)`)
  })
  await check('cabecalho-pc', desktop, '?mock=hub', async (page) => {
    await page.locator('.sidebar').getByRole('button', { name: /^Casa/ }).click()
    const list = page.locator('.note-list')
    await must(list.getByRole('button', { name: 'Nova nota' }), 'o botão "Nova nota" no cabeçalho')
    await must(list.getByRole('button', { name: 'Editar bloco' }), 'o botão "Editar bloco" no cabeçalho')
    await mustNot(list.getByRole('button', { name: 'Opções do bloco' }), 'o menu "⋯" antigo do bloco')
    await list.getByRole('button', { name: 'Nova nota' }).click()
    await must(page.getByRole('dialog', { name: 'Nova nota' }), 'a escolha "Nova nota"')
  })
  await check('menu-da-nota', phone, '?mock=member&mobile=1', async (page) => {
    await openNote('Lista do mercado')(page)
    const bar = page.getByRole('toolbar', { name: 'Ferramentas da nota' })
    for (const name of ['Tarefas', 'Lista', 'Texto', 'Desfazer']) {
      await must(bar.getByRole('button', { name, exact: true }), `o botão "${name}" na barra da nota`)
    }
    await page.getByRole('button', { name: 'Opções da nota' }).click()
    await must(page.getByRole('menuitem', { name: /Fixar no topo|Desafixar/ }), '"Fixar no topo" no menu ⋯')
    await must(page.getByRole('group', { name: 'Cor da nota' }), 'as cores no menu ⋯')
    await must(page.getByRole('menuitem', { name: /Mover para outro bloco/ }), '"Mover para outro bloco…" no menu ⋯')
    await must(page.getByRole('menuitem', { name: /Mover para a lixeira/ }), '"Mover para a lixeira" no menu ⋯')
  })
  await check('painel-completo', desktop, '?mock=hub', async (page) => {
    await openNote('Contas de dezembro')(page)
    await must(page.getByRole('button', { name: /Fixar no topo|Desafixar/ }), 'o botão de fixar no cabeçalho do PC')
    await page.locator('.tiptap').click()
    await page.locator('.editor-pane').getByRole('button', { name: 'Texto', exact: true }).click()
    const panel = page.getByRole('group', { name: 'Formatação' })
    for (const name of ['Título', 'Subtítulo', 'Numerada', 'Negrito', 'Itálico', 'Riscado', 'Marca-texto', 'Citação', 'Refazer']) {
      await must(panel.getByRole('button', { name, exact: true }), `"${name}" no painel "Texto"`)
    }
  })
  await check('busca-celular', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByLabel('Buscar nas notas').fill('cafe')
    await must(page.getByRole('heading', { name: 'Busca' }), 'os resultados da busca')
    await must(page.getByRole('button', { name: /Lista do mercado/ }), '"Lista do mercado" nos resultados')
    await page.getByRole('button', { name: 'Limpar busca' }).click()
    await must(page.getByRole('tablist', { name: 'Blocos' }), 'os atalhos depois de limpar a busca')
  })
  await check('busca-pc', desktop, '?mock=hub', async (page) => {
    await page.getByLabel('Buscar nas notas').fill('cafe')
    await must(page.getByRole('heading', { name: 'Busca' }), 'os resultados da busca')
    await must(page.locator('.note-list').getByRole('button', { name: /Lista do mercado/ }), '"Lista do mercado" nos resultados')
  })
  await check('palavras-ajustes', phone, '?mock=member&mobile=1', async (page) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Ajustes' }).click()
    await must(page.getByText('este celular', { exact: true }), 'a etiqueta "este celular" no próprio aparelho')
    await mustNot(page.getByText('este aparelho', { exact: true }), '"este aparelho" (a regra das palavras pede "este celular")')
  })
  // O que ela digita nunca pode ficar escondido atrás da barra ou do painel.
  const typedBelowDock = (page, word) =>
    page.evaluate((w) => {
      const root = document.querySelector('.tiptap')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node = null
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').includes(w)) node = n
      if (!node) return { found: false, hidden: 0 }
      const range = document.createRange()
      const at = (node.textContent ?? '').indexOf(w)
      range.setStart(node, at)
      range.setEnd(node, at + w.length)
      const word = range.getBoundingClientRect()
      const dock = document.querySelector('.format-dock')?.getBoundingClientRect()
      return { found: true, hidden: dock ? Math.max(0, Math.round(word.bottom - dock.top)) : 0 }
    }, word)
  await check('texto-visivel-celular', { ...phone, viewport: { width: 360, height: 420 } }, '?mock=member&mobile=1', async (page) => {
    // 420 px de altura: como fica a tela com o teclado do Android aberto.
    await openNote('Lista do mercado')(page)
    await page.locator('.tiptap').click()
    await page.keyboard.press('Control+End')
    await page.getByRole('button', { name: 'Texto', exact: true }).tap()
    await must(page.getByRole('group', { name: 'Formatação' }), 'o painel "Texto"')
    for (let i = 1; i <= 6; i++) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`painel${i}`)
    }
    let r = await typedBelowDock(page, 'painel6')
    if (!r.found) throw new Error('o texto digitado não apareceu na nota')
    if (r.hidden > 0) throw new Error(`com o painel aberto, o texto digitado ficou ${r.hidden} px escondido`)
    await page.getByRole('button', { name: 'Texto', exact: true }).tap()
    for (let i = 1; i <= 6; i++) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`barra${i}`)
    }
    r = await typedBelowDock(page, 'barra6')
    if (r.hidden > 0) throw new Error(`só com a barra, o texto digitado ficou ${r.hidden} px escondido`)
  })
  await check('texto-visivel-pc', desktop, '?mock=hub', async (page) => {
    await openNote('Contas de dezembro')(page)
    await page.locator('.tiptap').click()
    await page.keyboard.press('Control+Home')
    const pane = page.locator('.editor-pane')
    const panel = page.getByRole('group', { name: 'Formatação' })
    await pane.getByRole('button', { name: 'Texto', exact: true }).click()
    await panel.getByRole('button', { name: 'Negrito', exact: true }).click()
    // Caixa suspensa: fecha depois da escolha, para não cobrir o texto.
    await mustNot(panel, 'a caixa "Texto" depois de escolher "Negrito"')
    await page.keyboard.type('abc')
    const bold = await page.evaluate(() => [...document.querySelectorAll('.tiptap strong')].some((el) => (el.textContent ?? '').includes('abc')))
    if (!bold) throw new Error('"Negrito" não foi aplicado ao texto digitado')
    // Clicar fora também fecha.
    await pane.getByRole('button', { name: 'Texto', exact: true }).click()
    await must(panel, 'a caixa "Texto" aberta de novo')
    await page.locator('.note-list .pane-title').click()
    await mustNot(panel, 'a caixa "Texto" depois de clicar fora')
  })
  await check('toques-44', phone, '?mock=member&mobile=1', async (page) => {
    const small = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('button.icon-btn:not(.small)')]
          .filter((b) => b.offsetParent !== null)
          .map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '?', r: b.getBoundingClientRect() }))
          .filter(({ r }) => r.width < 44 || r.height < 44)
          .map(({ name, r }) => `${name} (${Math.round(r.width)}×${Math.round(r.height)})`),
      )
    let bad = await small()
    if (bad.length) throw new Error(`botões menores que 44 px no início: ${bad.join(', ')}`)
    await openNote('Lista do mercado')(page)
    bad = await small()
    if (bad.length) throw new Error(`botões menores que 44 px na nota: ${bad.join(', ')}`)
  })
  await check('folha-estreita', { ...phone, viewport: { width: 320, height: 640 } }, '?mock=hub&mobile=1', async (page) => {
    await openDialog(page, { kind: 'notebook', docId: await notebookId(page, 'Casa') })
    await must(page.getByRole('button', { name: 'Apagar bloco' }), 'o botão "Apagar bloco"')
    const out = await page.evaluate(() => {
      const sheet = document.querySelector('.modal').getBoundingClientRect()
      return [...document.querySelectorAll('.modal-footer button')]
        .map((b) => ({ name: b.textContent?.trim() ?? '?', r: b.getBoundingClientRect() }))
        .filter(({ r }) => r.left < sheet.left + 8 || r.right > sheet.right - 8)
        .map(({ name }) => name)
    })
    if (out.length) throw new Error(`botões cortados ou colados na borda da folha: ${out.join(', ')}`)
  })
  // ---- Compartilhada ou pessoal
  await check('nota-pessoal', desktop, '?mock=hub', async (page) => {
    await openDialog(page, { kind: 'newNote' })
    const dlg = page.getByRole('dialog', { name: 'Nova nota' })
    const box = dlg.getByRole('checkbox', { name: 'Compartilhar com Ana' })
    await must(box, 'a caixinha "Compartilhar com Ana"')
    if (!(await box.isChecked())) throw new Error('em "Todas" a caixinha devia começar marcada')
    await must(dlg.getByText('Ana também vê e edita.'), 'a dica "Ana também vê e edita."')
    await box.uncheck()
    await must(dlg.getByText('Só você vê.'), 'a dica "Só você vê."')
    const options = await dlg.locator('#newnote-nb option').allTextContents()
    if (options.some((o) => /Casa|Receitas|Viagem/.test(o))) throw new Error(`destino com bloco compartilhado: ${options.join(', ')}`)
    if (!options.some((o) => o.includes('Presentes de Natal'))) throw new Error(`faltou bloco pessoal: ${options.join(', ')}`)
    await dlg.getByRole('button', { name: 'Nota', exact: true }).click()
    await page.waitForSelector('.tiptap')
    await must(page.locator('.note-meta').getByText('Só você vê'), 'a linha "Só você vê" no editor')
    await must(page.locator('.note-card').filter({ hasText: 'Só você' }), 'o cartão com "Só você"')
  })
  await check('nota-pessoal-sem-bloco', phone, '?mock=hub&mobile=1', async (page) => {
    for (const name of ['Presentes de Natal', 'Rascunhos']) {
      const id = await notebookId(page, name)
      await page.evaluate((d) => window.__store.deleteNotebook(d), id)
    }
    await openDialog(page, { kind: 'newNote' })
    const dlg = page.getByRole('dialog', { name: 'Nova nota' })
    await dlg.getByText('Compartilhar com Ana').click()
    await must(dlg.getByText(/bloco novo.*Minhas notas/), 'o aviso do bloco novo "Minhas notas"')
    await dlg.getByRole('button', { name: 'Lista de tarefas' }).click()
    await page.waitForSelector('.tiptap')
    const has = await page.evaluate(() => window.__store.getState().notebooks.some((b) => b.name === 'Minhas notas'))
    if (!has) throw new Error('o bloco "Minhas notas" não foi criado')
  })
  await check('deixar-so-para-mim', desktop, '?mock=hub', async (page) => {
    await openNote('Lista do mercado')(page)
    await page.locator('.editor-header').getByRole('button', { name: 'Opções da nota' }).click()
    await page.getByRole('menuitem', { name: /Deixar só para mim/ }).click()
    const dlg = page.getByRole('dialog', { name: 'Deixar só para você' })
    await must(dlg, 'a janela "Deixar só para você"')
    await mustNot(dlg.getByRole('button', { name: /Casa|Receitas|Viagem/ }), 'bloco compartilhado na lista')
    await dlg.getByRole('button', { name: /Presentes de Natal/ }).click()
    await page.waitForFunction(() => {
      const s = window.__store.getState()
      const n = s.notes.find((x) => x.title === 'Lista do mercado')
      const nb = s.notebooks.find((b) => b.name === 'Presentes de Natal')
      return Boolean(n && nb && n.notebookId === nb.id)
    })
    await must(page.locator('.note-meta').getByText('Só você vê'), 'a linha "Só você vê"')
  })
  await check('compartilhar-nota', desktop, '?mock=hub', async (page) => {
    await openNote('Ideias de presente')(page)
    await page.locator('.editor-header').getByRole('button', { name: 'Opções da nota' }).click()
    await page.getByRole('menuitem', { name: /^Compartilhar/ }).click()
    const dlg = page.getByRole('dialog', { name: 'Compartilhar a nota' })
    await must(dlg, 'a janela "Compartilhar a nota"')
    await mustNot(dlg.getByRole('button', { name: /Rascunhos/ }), 'bloco pessoal na lista')
    await dlg.getByRole('button', { name: /Casa/ }).click()
    await must(page.locator('.note-meta').getByText('Ana e você'), 'a linha de quem vê com "Ana e você"')
  })
  await check('nova-nota-sem-conexao', phone, '?mock=offline&mobile=1', async (page) => {
    await openDialog(page, { kind: 'newNote' })
    const dlg = page.getByRole('dialog', { name: 'Nova nota' })
    const box = dlg.getByRole('checkbox', { name: /Compartilhar/ })
    await must(box, 'a caixinha "Compartilhar"')
    if (await box.isEnabled()) throw new Error('sem conexão a caixinha devia estar desligada')
    if (await box.isChecked()) throw new Error('sem conexão a caixinha devia estar desmarcada')
    await must(dlg.getByText(/Sem conexão com o computador/), 'o aviso de sem conexão')
  })
  // ---- Desenho
  await check('desenho-criar', desktop, '?mock=hub', async (page) => {
    await openDialog(page, { kind: 'newNote' })
    await page.getByRole('dialog', { name: 'Nova nota' }).getByRole('button', { name: 'Desenho', exact: true }).click()
    const area = drawArea(page)
    await must(area, 'a área de desenho')
    const bar = page.getByRole('toolbar', { name: 'Ferramentas do desenho' })
    await must(bar, 'a barra "Ferramentas do desenho"')
    if ((await strokeCount(page)) !== 0) throw new Error('o desenho novo devia começar vazio')
    const box = await area.boundingBox()
    await page.mouse.move(box.x + 120, box.y + 120)
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 120 + i * 14, box.y + 120 + i * 9)
    await page.mouse.up()
    await waitStrokes(page, (n) => n === 1, 'o traço desenhado com o mouse')
    await bar.getByRole('button', { name: 'Desfazer', exact: true }).click()
    await waitStrokes(page, (n) => n === 0, '"Desfazer" tirar o traço')
    await bar.getByRole('button', { name: 'Refazer', exact: true }).click()
    await waitStrokes(page, (n) => n === 1, '"Refazer" devolver o traço')
    await must(page.locator('.note-card').filter({ hasText: 'Sem título' }).locator('svg.note-thumb'), 'a miniatura no cartão do desenho novo')
  })
  await check('desenho-zoom', desktop, '?mock=hub', async (page) => {
    await openDrawing('Planta da sala')(page)
    const p0 = await zoomPct(page)
    const box = await drawArea(page).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -400)
    await page.keyboard.up('Control')
    await page.waitForTimeout(200)
    const p1 = await zoomPct(page)
    if (!(p1 > p0)) throw new Error(`Ctrl + roda para cima não aumentou o zoom (${p0}% → ${p1}%)`)
    await page.getByRole('button', { name: 'Diminuir zoom' }).click()
    const p2 = await zoomPct(page)
    if (!(p2 < p1)) throw new Error(`"−" não diminuiu o zoom (${p1}% → ${p2}%)`)
    await page.getByRole('button', { name: 'Ajustar à tela' }).click()
    const p3 = await zoomPct(page)
    if (p3 !== p0) throw new Error(`"Ajustar" não enquadrou o desenho como ao abrir (${p0}% ≠ ${p3}%)`)
  })
  await check('desenho-pinca', phone, '?mock=member&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openDrawing('Planta da sala')(page)
    const p0 = await zoomPct(page)
    const n0 = await strokeCount(page)
    // Dois dedos de verdade: o primeiro mexe um pouco antes do segundo encostar.
    await touches(page, (cx, cy) => [
      ['pointerdown', 1, cx - 30, cy],
      ['pointermove', 1, cx - 34, cy + 2],
      ['pointermove', 1, cx - 38, cy + 4],
      ['pointerdown', 2, cx + 30, cy],
      ...Array.from({ length: 10 }, (_, i) => [
        ['pointermove', 1, cx - 38 - (i + 1) * 8, cy + 4],
        ['pointermove', 2, cx + 30 + (i + 1) * 8, cy],
      ]).flat(),
      ['pointerup', 1, cx - 118, cy + 4],
      ['pointerup', 2, cx + 110, cy],
    ])
    await page.waitForTimeout(300)
    const p1 = await zoomPct(page)
    if (!(p1 > p0)) throw new Error(`a pinça não aumentou o zoom (${p0}% → ${p1}%)`)
    const n1 = await strokeCount(page)
    if (n1 !== n0) throw new Error(`a pinça deixou rabisco (${n0} → ${n1} traços)`)
    // Caneta stylus desenha; depois dela, o dedo (a palma) só move.
    await touches(page, (cx, cy) => [
      ['pointerdown', 5, cx - 40, cy - 60, 'pen'],
      ...Array.from({ length: 12 }, (_, i) => ['pointermove', 5, cx - 40 + (i + 1) * 7, cy - 60 + (i + 1) * 3, 'pen']),
      ['pointerup', 5, cx + 44, cy - 24, 'pen'],
    ])
    await waitStrokes(page, (n) => n === n1 + 1, 'o traço da caneta stylus')
    await touches(page, (cx, cy) => [
      ['pointerdown', 6, cx, cy + 80],
      ...Array.from({ length: 12 }, (_, i) => ['pointermove', 6, cx + (i + 1) * 9, cy + 80 + (i + 1) * 4]),
      ['pointerup', 6, cx + 108, cy + 128],
    ])
    await page.waitForTimeout(400)
    const n2 = await strokeCount(page)
    if (n2 !== n1 + 1) throw new Error(`com a caneta em uso, o dedo desenhou (${n1 + 1} → ${n2} traços)`)
  })
  await check('desenho-palma-antes-da-caneta', phone, '?mock=member&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openDrawing('Planta da sala')(page)
    const n0 = await strokeCount(page)
    const area = await drawArea(page).boundingBox()
    const cx = area.x + area.width / 2
    const cy = area.y + area.height / 2
    const undo = page.getByRole('toolbar', { name: 'Ferramentas do desenho' }).getByRole('button', { name: 'Desfazer', exact: true })
    // A palma encosta antes da caneta (que o app ainda não viu) e se arrasta o bastante para virar traço.
    await touches(page, (cx, cy) => [
      ['pointerdown', 1, cx + 60, cy + 90],
      ...Array.from({ length: 9 }, (_, i) => ['pointermove', 1, cx + 60 + (i + 1) * 3, cy + 90 + (i + 1) * 2]),
    ])
    await page.waitForTimeout(300)
    await touches(page, (cx, cy) => [['pointermove', 1, cx + 92, cy + 112]])
    if (await undo.isDisabled()) throw new Error('o traço da palma nem chegou ao desenho (a checagem não reproduz o caso)')
    // A caneta encosta com a palma ainda apoiada: o traço é dela, e o da palma some.
    await touches(page, (cx, cy) => [
      ['pointerdown', 5, cx - 80, cy - 70, 'pen'],
      ...Array.from({ length: 12 }, (_, i) => ['pointermove', 5, cx - 80 + (i + 1) * 6, cy - 70 + (i + 1) * 2, 'pen']),
      ['pointerup', 5, cx - 8, cy - 46, 'pen'],
      ['pointerup', 1, cx + 92, cy + 112],
    ])
    await waitStrokes(page, (n) => n === n0 + 1, 'só o traço da caneta')
    const last = await page.locator('.strokes path').last().boundingBox()
    if (!(last.x + last.width / 2 < cx && last.y + last.height / 2 < cy)) {
      throw new Error('o traço que ficou é o da palma, não o da caneta')
    }
    await undo.click()
    await waitStrokes(page, (n) => n === n0, '"Desfazer" tirar o traço da caneta')
    if (!(await undo.isDisabled())) throw new Error('"Desfazer" ainda tem o que desfazer: o traço da palma pode voltar')
    // Com a caneta já vista, a palma move a tela; a caneta que encosta depois desenha mesmo assim.
    await touches(page, (cx, cy) => [
      ['pointerdown', 1, cx + 60, cy + 90],
      ...Array.from({ length: 6 }, (_, i) => ['pointermove', 1, cx + 60 + (i + 1) * 3, cy + 90 + (i + 1) * 2]),
      ['pointerdown', 5, cx - 80, cy - 70, 'pen'],
      ...Array.from({ length: 12 }, (_, i) => ['pointermove', 5, cx - 80 + (i + 1) * 6, cy - 70 + (i + 1) * 2, 'pen']),
      ['pointerup', 5, cx - 8, cy - 46, 'pen'],
      ['pointerup', 1, cx + 78, cy + 102],
    ])
    await waitStrokes(page, (n) => n === n0 + 1, 'o traço da caneta com a palma apoiada')
  })
  await check('desenho-apagado-por-outro', desktop, '?mock=hub', async (page) => {
    await openDrawing('Planta da sala')(page)
    const area = await drawArea(page).boundingBox()
    const x = area.x + area.width / 2 - 60
    const y = area.y + area.height / 2 - 40
    const live = page.locator('.drawing-svg > g > path')
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 6; i++) await page.mouse.move(x + i * 8, y + i * 3)
    await page.waitForTimeout(300)
    // Enquanto este traço é feito, a outra pessoa apaga o desenho todo.
    await page.evaluate(() =>
      window.__store.bridge.remoteEdit('note:casa:planta', (d) => {
        const a = d.getArray('strokes')
        a.delete(0, a.length)
      }),
    )
    for (let i = 7; i <= 12; i++) await page.mouse.move(x + i * 8, y + i * 3)
    await page.waitForTimeout(200)
    if (await live.getAttribute('d')) throw new Error('o traço apagado pela outra pessoa continuou na tela')
    await page.mouse.up()
    await page.waitForTimeout(300)
    const n = await strokeCount(page)
    if (n !== 0) throw new Error(`o desenho apagado voltou com ${n} traço(s)`)
    if (await live.getAttribute('d')) throw new Error('ficou um traço fantasma depois de soltar')
  })
  await check('desenho-borracha', desktop, '?mock=hub', async (page) => {
    await openDrawing('Planta da sala')(page)
    const n0 = await strokeCount(page)
    await page.getByRole('toolbar', { name: 'Ferramentas do desenho' }).getByRole('button', { name: 'Borracha', exact: true }).click()
    // Passa a borracha pela parede da esquerda (o primeiro traço é o contorno da sala).
    const wall = await page.locator('.strokes path').first().boundingBox()
    const y = wall.y + wall.height / 2
    await page.mouse.move(wall.x - 20, y)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) await page.mouse.move(wall.x - 20 + i * 5, y)
    await page.mouse.up()
    await waitStrokes(page, (n) => n < n0, 'a borracha apagar o traço')
    await page.getByRole('toolbar', { name: 'Ferramentas do desenho' }).getByRole('button', { name: 'Desfazer', exact: true }).click()
    await waitStrokes(page, (n) => n === n0, '"Desfazer" devolver o que a borracha apagou')
  })
  await check('desenho-leitura', phone, '?mock=offline&mobile=1', async (page) => {
    await shortcut(page, 'Casa').click()
    await openDrawing('Planta da sala')(page)
    await mustNot(page.getByRole('toolbar', { name: 'Ferramentas do desenho' }), 'a barra de ferramentas sem conexão')
    const n0 = await strokeCount(page)
    await touches(page, (cx, cy) => [
      ['pointerdown', 1, cx, cy],
      ...Array.from({ length: 12 }, (_, i) => ['pointermove', 1, cx + (i + 1) * 10, cy + (i + 1) * 6]),
      ['pointerup', 1, cx + 120, cy + 72],
    ])
    await page.waitForTimeout(400)
    const n1 = await strokeCount(page)
    if (n1 !== n0) throw new Error(`sem conexão o dedo desenhou (${n0} → ${n1} traços)`)
  })
  await check('desenho-ao-vivo', desktop, '?mock=hub&live=1', async (page) => {
    await openDrawing('Planta da sala')(page)
    const n0 = await strokeCount(page)
    await waitStrokes(page, (n) => n > n0, 'o traço da Ana aparecer sozinho', 12000)
    await must(page.locator('.peer-cursor').filter({ hasText: 'Ana' }), 'o ponto com o nome "Ana" no desenho')
  })
  await check('bloqueio-pc', desktop, '?mock=hub', async (page) => {
    await enableLock(page, '4321')
    await relaunch(page)
    await must(lockScreen(page).getByRole('heading', { name: 'Nosso Bloco está trancado' }), 'a tela "Nosso Bloco está trancado"')
    await page.waitForFunction(() => window.__store.getState().phase === 'ready')
    const leaked = await page.locator('.note-card, .note-list, .ProseMirror, .sidebar, .home').count()
    if (leaked > 0) throw new Error(`com o app trancado, ${leaked} pedaço(s) das notas estavam na página`)
    await typePassword(page, '1111')
    await must(lockScreen(page).getByText('Senha errada.'), 'o aviso "Senha errada."')
    await typePassword(page, '4321')
    await must(page.locator('.note-card').first(), 'as notas depois da senha certa')
    await mustNot(lockScreen(page), 'a tela de bloqueio depois da senha certa')
  })
  await check('bloqueio-cel-digital', phone, '?mock=member&mobile=1', async (page) => {
    await enableLock(page, '2580')
    await page.getByRole('switch', { name: 'Entrar com a digital' }).click()
    await fakeBio(page, 'Tocar no sensor')
    await must(page.getByRole('switch', { name: 'Entrar com a digital', checked: true }), 'a digital ligada em Ajustes')
    await relaunch(page)
    // A janela da digital abre sozinha uma vez; quem prefere a senha toca em "Digitar a senha".
    await fakeBio(page, 'Digitar a senha')
    await must(lockScreen(page).getByRole('button', { name: 'Usar a digital' }), 'o botão "Usar a digital"')
    const mode = await lockScreen(page).getByLabel('Senha', { exact: true }).getAttribute('inputmode')
    if (mode !== 'numeric') throw new Error(`senha só de números sem teclado numérico (inputmode=${mode})`)
    await mustNot(page.getByRole('dialog', { name: 'Digital (simulação)' }), 'a janela da digital abrindo de novo sozinha')
    await lockScreen(page).getByRole('button', { name: 'Usar a digital' }).click()
    await fakeBio(page, 'Tocar no sensor')
    await must(page.locator('.app'), 'o app depois da digital')
    await relaunch(page)
    await fakeBio(page, 'Digitar a senha')
    await typePassword(page, '2580')
    await must(page.locator('.app'), 'o app depois da senha')
  })
  await check('bloqueio-ao-sair', desktop, '?mock=hub', async (page) => {
    await enableLock(page, '4321')
    await mustNot(lockScreen(page), 'a tela de bloqueio logo depois de ligar')
    await setVisibility(page, 'hidden')
    await must(lockScreen(page), 'a tela de bloqueio ao sair de vista')
    await setVisibility(page, 'visible')
    await typePassword(page, '4321')
    await must(page.locator('.app'), 'o app depois da senha')
    // PC: fechar a janela manda o app para a bandeja; o núcleo avisa e o app tranca.
    await page.evaluate(() => window.__store.bridge.simulate({ type: 'hidden' }))
    await must(lockScreen(page), 'a tela de bloqueio ao ir para a bandeja')
  })
  await check('bloqueio-cinco-erros', desktop, '?mock=hub', async (page) => {
    await enableLock(page, '4321')
    await relaunch(page)
    for (let i = 0; i < 5; i++) await typePassword(page, '0000')
    await must(lockScreen(page).getByText(/Muitas tentativas erradas/), 'o aviso de espera')
    if (!(await lockScreen(page).getByRole('button', { name: 'Entrar', exact: true }).isDisabled())) {
      throw new Error('"Entrar" continua ativo durante a espera')
    }
    await relaunch(page)
    await must(lockScreen(page).getByText(/Muitas tentativas erradas/), 'o aviso de espera depois de reabrir o app')
  })
  await check('esqueci-senha', phone, '?mock=member&mobile=1&bio=0', async (page) => {
    await enableLock(page, '2580')
    await relaunch(page)
    await lockScreen(page).getByRole('button', { name: 'Esqueci a senha' }).click()
    await lockScreen(page).getByRole('button', { name: 'Sair do grupo neste celular' }).click()
    await lockScreen(page).getByRole('button', { name: 'Sair do grupo e apagar' }).click()
    await must(page.locator('.onboarding'), 'a tela de entrar num grupo depois de sair')
    await mustNot(lockScreen(page), 'a tela de bloqueio depois de sair do grupo')
    // No computador o app não apaga nada: só explica como tirar a senha sem perder as notas.
    const ctx = await browser.newContext(desktop)
    try {
      const pc = await ctx.newPage()
      pc.setDefaultTimeout(10000)
      await pc.goto(base + '?mock=hub')
      await pc.waitForSelector('.app', { timeout: 15000 })
      await enableLock(pc, '4321')
      await relaunch(pc)
      await lockScreen(pc).getByRole('button', { name: 'Esqueci a senha' }).click()
      await must(lockScreen(pc).getByText('EBWebView'), 'a instrução da pasta EBWebView')
      await mustNot(lockScreen(pc).getByRole('button', { name: /Sair do grupo|Apagar|Tirar o bloqueio/ }), 'botão que apaga dados no computador')
    } finally {
      await ctx.close()
    }
  })
  await check('ajustes-sem-digital-no-pc', desktop, '?mock=hub', async (page) => {
    await enableLock(page, '4321')
    await must(page.getByRole('button', { name: 'Mudar a senha' }), 'o botão "Mudar a senha"')
    await mustNot(page.getByText('Entrar com a digital'), '"Entrar com a digital" no computador')
  })
  // Botão vermelho com o mouse (ou o dedo) em cima continua vermelho, com o texto branco legível.
  await check('botao-perigo-hover', desktop, '?mock=hub', async (page) => {
    await openDialog(page, { kind: 'notebook', docId: await notebookId(page, 'Casa') })
    await page.getByRole('dialog').getByRole('button', { name: 'Apagar bloco' }).click()
    const btn = page.getByRole('dialog', { name: 'Apagar o bloco "Casa"?' }).getByRole('button', { name: 'Apagar bloco' })
    await btn.hover()
    await page.waitForTimeout(250)
    const bg = await btn.evaluate((b) => getComputedStyle(b).backgroundColor)
    const [r, g, b, a = 1] = bg.match(/[\d.]+/g).map(Number)
    const mix = (c) => c * a + 255 * (1 - a) // fundo translúcido sobre a folha clara
    const lum = (0.2126 * mix(r) + 0.7152 * mix(g) + 0.0722 * mix(b)) / 255
    if (lum > 0.6) throw new Error(`com o mouse em cima, o botão vermelho fica claro (${bg}) e o texto branco some`)
  })
  await check('editar-bloco-apagar', desktop, '?mock=hub', async (page) => {
    await openDialog(page, { kind: 'notebook', docId: await notebookId(page, 'Casa') })
    await page.getByRole('dialog').getByRole('button', { name: 'Apagar bloco' }).click()
    await must(page.getByRole('dialog', { name: 'Apagar o bloco "Casa"?' }), 'a confirmação de apagar o bloco')
  })
} finally {
  await browser.close()
  await server.close()
}
if (failures.length) {
  console.log(`\nFALHAS:\n - ${failures.join('\n - ')}`)
  process.exitCode = 1
}
