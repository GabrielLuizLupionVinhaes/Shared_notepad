import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { deviceWord, onlyHere } from './words'

describe('palavras', () => {
  it('chama o aparelho pelo que ele é', () => {
    expect(deviceWord('android')).toBe('celular')
    expect(deviceWord('ios')).toBe('celular')
    expect(deviceWord('windows')).toBe('computador')
    expect(deviceWord('web')).toBe('computador')
  })

  it('bloco local diz onde fica', () => {
    expect(onlyHere('android')).toBe('Só neste celular')
    expect(onlyHere('windows')).toBe('Só neste computador')
  })
})

// O núcleo em Rust ainda não compila neste PC; estes textos chegam à tela como estão escritos.
describe('textos do núcleo que aparecem na tela', () => {
  const rust = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  const first = (src: string, re: RegExp) => src.match(re)?.[1]

  it('criar o grupo, entrar com convite e a dica da bandeja não dizem "central"', () => {
    const node = rust('src-tauri/core/src/node.rs')
    const tray = rust('src-tauri/src/tray.rs')
    const shown = [
      first(node, /e\.context\("([^"]*)"\)/), // erro ao criar o grupo
      first(node, /timeout\(PAIR_RESPONSE_TIMEOUT[\s\S]*?anyhow!\("([^"]*)"\)/), // convite sem resposta
      first(node, /hub_id != invite\.hub\.id[\s\S]*?bail!\("([^"]*)"\)/), // convite de outro computador
      first(tray, /\.tooltip\("([^"]*)"\)/), // dica do ícone na bandeja
    ]
    expect(shown.every(Boolean)).toBe(true)
    expect(shown.filter((t) => /central/i.test(t!))).toEqual([])
  })
})
