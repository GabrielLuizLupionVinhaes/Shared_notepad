// Preferências deste aparelho (ficam só aqui).

export type Theme = 'system' | 'light' | 'dark'

export interface Settings {
  theme: Theme
  /** Permitir editar sem conexão com a central (junta tudo ao reconectar). */
  offlineEditing: boolean
  /** PC: barra lateral recolhida na faixa de ícones. */
  sidebarCollapsed: boolean
  /** Último bloco usado para criar nota (id do doc do bloco). */
  lastNotebook: string | null
}

const KEY = 'nb.settings.v1'
const DEFAULTS: Settings = { theme: 'system', offlineEditing: false, sidebarCollapsed: false, lastNotebook: null }

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as Partial<Settings>
    return {
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
      offlineEditing: parsed.offlineEditing === true,
      sidebarCollapsed: parsed.sidebarCollapsed === true,
      lastNotebook: typeof parsed.lastNotebook === 'string' ? parsed.lastNotebook : null,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    // sem armazenamento: só não persiste
  }
}
