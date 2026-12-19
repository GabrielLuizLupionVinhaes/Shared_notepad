import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import type { AppState, AppStore } from './store'

export const StoreContext = createContext<AppStore | null>(null)

export function useStore(): AppStore {
  const s = useContext(StoreContext)
  if (!s) throw new Error('StoreContext ausente')
  return s
}

export function useApp(): AppState {
  const s = useStore()
  return useSyncExternalStore(s.subscribe, s.getState)
}

/** Relógio que avança sozinho (para "há 5 min" se atualizar). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setMatch(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return match
}

/** Layout de celular: Android/iOS ou janela estreita. */
export function useIsMobile(): boolean {
  const app = useApp()
  const narrow = useMediaQuery('(max-width: 899px)')
  return narrow || app.platform === 'android' || app.platform === 'ios'
}
