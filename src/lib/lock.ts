// Bloqueio do app: a senha nunca é guardada, só a impressão dela (PBKDF2-SHA256
// com sal). O bloqueio tranca a entrada do app; não criptografa as notas que
// ficam guardadas no aparelho.

import { fromB64, toB64 } from './b64'

export const LOCK_KEY = 'nb.lock.v1'
export const PBKDF2_ITER = 600_000
export const MIN_PASSWORD = 4
/** A cada quantos erros seguidos o app pede uma espera. */
export const FAILS_PER_WAIT = 5
export const FIRST_WAIT_MS = 30_000
/** A espera dobra a cada 5 erros, mas nunca passa de 1 hora. */
export const MAX_WAIT_MS = 60 * 60_000

export interface LockRecord {
  v: 1
  salt: string
  hash: string
  iter: number
  /** Senha só de números: a tela de bloqueio abre o teclado numérico. */
  numeric: boolean
  biometric: boolean
  /** Erros seguidos (sobrevive a fechar o app). */
  fails: number
  /** Até quando a senha não é aceita (ms desde 1970), ou null. */
  waitUntil: number | null
}

export type PasswordHash = Pick<LockRecord, 'salt' | 'hash' | 'iter'>

/** Tamanho da senha em caracteres (um emoji conta como um). */
export function passwordLength(password: string): number {
  return [...password].length
}

export function isNumericPassword(password: string): boolean {
  return /^\d+$/.test(password)
}

async function derive(password: string, salt: Uint8Array, iter: number): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('Não foi possível proteger a senha aqui: a criptografia do navegador está bloqueada.')
  const key = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: iter },
    key,
    256,
  )
  return toB64(new Uint8Array(bits))
}

export async function hashPassword(password: string, iter = PBKDF2_ITER): Promise<PasswordHash> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { salt: toB64(salt), hash: await derive(password, salt, iter), iter }
}

export async function verifyPassword(password: string, rec: PasswordHash): Promise<boolean> {
  if (!password) return false
  return (await derive(password, fromB64(rec.salt), rec.iter)) === rec.hash
}

/** O bloqueio guardado neste aparelho; registro ausente ou estragado conta como sem bloqueio. */
export function loadLock(): LockRecord | null {
  try {
    const raw = localStorage.getItem(LOCK_KEY)
    if (!raw) return null
    const r = JSON.parse(raw) as Record<string, unknown> | null
    if (!r || typeof r !== 'object' || r.v !== 1) return null
    if (typeof r.salt !== 'string' || !r.salt || typeof r.hash !== 'string' || !r.hash) return null
    if (typeof r.iter !== 'number' || !Number.isInteger(r.iter) || r.iter < 1) return null
    fromB64(r.salt)
    return {
      v: 1,
      salt: r.salt,
      hash: r.hash,
      iter: r.iter,
      numeric: r.numeric === true,
      biometric: r.biometric === true,
      fails: typeof r.fails === 'number' && Number.isInteger(r.fails) && r.fails > 0 ? r.fails : 0,
      waitUntil: typeof r.waitUntil === 'number' && Number.isFinite(r.waitUntil) ? r.waitUntil : null,
    }
  } catch {
    return null
  }
}

/** Guarda (ou apaga, com null). Devolve false se o aparelho não deixou guardar. */
export function saveLock(r: LockRecord | null): boolean {
  try {
    if (r) localStorage.setItem(LOCK_KEY, JSON.stringify(r))
    else localStorage.removeItem(LOCK_KEY)
    return true
  } catch {
    return false
  }
}

/** Espera depois de `fails` erros: 30 s no 5º, e dobra a cada 5 erros, até 1 hora. */
function waitFor(fails: number): number {
  const level = Math.floor(fails / FAILS_PER_WAIT)
  if (level < 1) return 0
  return Math.min(FIRST_WAIT_MS * 2 ** (level - 1), MAX_WAIT_MS)
}

export function registerFailure(r: LockRecord, now: number): LockRecord {
  const fails = r.fails + 1
  if (fails % FAILS_PER_WAIT !== 0) return { ...r, fails }
  return { ...r, fails, waitUntil: now + waitFor(fails) }
}

/**
 * Relógio que voltou no tempo deixaria a espera parada por horas: ela
 * recomeça agora, do tamanho do nível atual. Sem mudança, volta o mesmo registro.
 */
export function clampWait(r: LockRecord, now: number): LockRecord {
  if (r.waitUntil == null) return r
  const max = waitFor(r.fails)
  return r.waitUntil - now > max ? { ...r, waitUntil: now + max } : r
}

/** Quanto falta da espera (ms). Nunca passa da espera do nível atual, mesmo se o relógio voltar. */
export function waitLeft(r: LockRecord, now: number): number {
  if (r.waitUntil == null) return 0
  const left = r.waitUntil - now
  if (left <= 0) return 0
  return Math.min(left, waitFor(r.fails))
}
