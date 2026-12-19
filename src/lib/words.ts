// Palavras do dia a dia: "celular" ou "computador" no lugar de "aparelho" quando se sabe qual é.
import type { Platform } from './types'

export type DeviceWord = 'celular' | 'computador'

export function deviceWord(p: Platform): DeviceWord {
  return p === 'android' || p === 'ios' ? 'celular' : 'computador'
}

/** "30 s", "1 min", "1 min 30 s": quanto falta da espera depois de muitos erros de senha. */
export function waitText(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r ? `${m} min ${r} s` : `${m} min`
}

/** Legenda de um bloco que não sai deste aparelho. */
export function onlyHere(p: Platform): string {
  return `Só neste ${deviceWord(p)}`
}
