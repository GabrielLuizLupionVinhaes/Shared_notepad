import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCK_KEY,
  MIN_PASSWORD,
  clampWait,
  hashPassword,
  isNumericPassword,
  loadLock,
  registerFailure,
  saveLock,
  verifyPassword,
  waitLeft,
  type LockRecord,
} from './lock'

// Nos testes a impressão é calculada com poucas voltas (o app usa 600 000).
const ITER = 1000

function memoryStorage() {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
    removeItem: (k: string) => void saved.delete(k),
  })
  return saved
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('bloqueio: senha', () => {
  it('guarda só a impressão e confere a senha', async () => {
    const saved = memoryStorage()
    const a = await hashPassword('2468', ITER)
    const rec: LockRecord = { v: 1, ...a, numeric: true, biometric: false, fails: 0, waitUntil: null }
    saveLock(rec)
    expect(saved.get(LOCK_KEY)).toBeTruthy()
    expect(saved.get(LOCK_KEY)).not.toContain('2468')
    expect(loadLock()).toEqual(rec)
    expect(await verifyPassword('2468', rec)).toBe(true)
    expect(await verifyPassword('2469', rec)).toBe(false)
    expect(await verifyPassword('', rec)).toBe(false)
    // A mesma senha com outro sal vira outra impressão.
    const b = await hashPassword('2468', ITER)
    expect(b.salt).not.toBe(a.salt)
    expect(b.hash).not.toBe(a.hash)
    expect(a.iter).toBe(ITER)
    saveLock(null)
    expect(saved.has(LOCK_KEY)).toBe(false)
  })

  it('senha só de números', () => {
    expect(MIN_PASSWORD).toBe(4)
    expect(isNumericPassword('0123')).toBe(true)
    expect(isNumericPassword('12a4')).toBe(false)
    expect(isNumericPassword('12 34')).toBe(false)
    expect(isNumericPassword('')).toBe(false)
  })

  it('cinco erros: espera 30 s e depois dobra', () => {
    let r: LockRecord = { v: 1, salt: 's', hash: 'h', iter: ITER, numeric: true, biometric: false, fails: 0, waitUntil: null }
    const t0 = 1_000_000
    for (let i = 0; i < 4; i++) r = registerFailure(r, t0)
    expect(waitLeft(r, t0)).toBe(0)
    r = registerFailure(r, t0)
    expect(r.fails).toBe(5)
    expect(waitLeft(r, t0)).toBe(30_000)
    expect(waitLeft(r, t0 + 10_000)).toBe(20_000)
    expect(waitLeft(r, t0 + 30_000)).toBe(0)
    for (let i = 0; i < 5; i++) r = registerFailure(r, t0 + 40_000)
    expect(waitLeft(r, t0 + 40_000)).toBe(60_000)
    for (let i = 0; i < 5; i++) r = registerFailure(r, t0 + 200_000)
    expect(waitLeft(r, t0 + 200_000)).toBe(120_000)
    // Relógio voltado para trás não prende a pessoa por mais tempo que o devido.
    expect(waitLeft(r, t0 - 86_400_000)).toBe(120_000)
  })

  it('relógio que voltou no tempo: a espera recomeça do tamanho do nível', () => {
    let r: LockRecord = { v: 1, salt: 's', hash: 'h', iter: ITER, numeric: true, biometric: false, fails: 0, waitUntil: null }
    const t0 = 1_000_000_000
    for (let i = 0; i < 5; i++) r = registerFailure(r, t0)
    const back = t0 - 86_400_000
    const fixed = clampWait(r, back)
    expect(fixed.waitUntil).toBe(back + 30_000)
    expect(waitLeft(fixed, back + 10_000)).toBe(20_000)
    expect(waitLeft(fixed, back + 30_000)).toBe(0)
    // Relógio certo: nada muda (o mesmo registro volta).
    expect(clampWait(fixed, back + 10_000)).toBe(fixed)
    expect(clampWait(r, t0 + 5_000)).toBe(r)
  })

  it('registro estragado conta como sem bloqueio', () => {
    const saved = memoryStorage()
    expect(loadLock()).toBeNull()
    saved.set(LOCK_KEY, '{não é json')
    expect(loadLock()).toBeNull()
    saved.set(LOCK_KEY, JSON.stringify({ v: 1, salt: 'abc', hash: 42, iter: 1000 }))
    expect(loadLock()).toBeNull()
    saved.set(LOCK_KEY, JSON.stringify({ v: 2, salt: 'abc', hash: 'def', iter: 1000 }))
    expect(loadLock()).toBeNull()
    saved.set(LOCK_KEY, JSON.stringify({ v: 1, salt: 'abc', hash: 'def', iter: 0 }))
    expect(loadLock()).toBeNull()
  })
})
