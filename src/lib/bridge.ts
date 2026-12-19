// Ponte entre a interface e o núcleo. No app é o Tauri; no navegador (para
// desenvolver e tirar capturas) é uma simulação em memória.

import type {
  AppInfo,
  BiometricStatus,
  CoreEvent,
  InviteInfo,
  InvitePerson,
  PersonInfo,
  Platform,
  SearchHit,
  Status,
} from './types'

export interface Bridge {
  readonly kind: 'tauri' | 'mock'
  platform(): Promise<Platform>
  appInfo(): Promise<AppInfo>
  status(): Promise<Status>
  members(): Promise<PersonInfo[]>
  createGroup(groupName: string, personName: string, deviceName: string): Promise<AppInfo>
  joinGroup(code: string, deviceName: string): Promise<AppInfo>
  leaveGroup(): Promise<void>
  loadDoc(doc: string): Promise<Uint8Array>
  applyUpdate(doc: string, update: Uint8Array): Promise<void>
  listDocs(prefix: string): Promise<string[]>
  deleteDocs(docs: string[]): Promise<void>
  sendAwareness(doc: string, data: Uint8Array): Promise<void>
  search(query: string): Promise<SearchHit[]>
  nudge(): Promise<void>
  createInvite(person: InvitePerson): Promise<InviteInfo>
  revokeDevice(deviceId: string): Promise<void>
  renameDevice(deviceId: string, name: string): Promise<void>
  renamePerson(personId: string, name: string): Promise<void>
  setMyName(name: string): Promise<void>
  /** Todos os eventos do núcleo. Devolve a função para parar de ouvir. */
  onEvent(handler: (e: CoreEvent) => void): () => void
  /** Lê um QR code com a câmera (só no celular). `null` se cancelado. */
  scanQr(): Promise<string | null>
  canScanQr(): boolean
  autostart: {
    supported(): boolean
    isEnabled(): Promise<boolean>
    set(enabled: boolean): Promise<void>
  }
  /** Digital cadastrada no celular (para o bloqueio do app). */
  biometric: {
    status(): Promise<BiometricStatus>
    /** Abre a janela da digital do sistema. `false` se cancelada ou não reconhecida. */
    authenticate(reason: string): Promise<boolean>
  }
  /** Botão voltar do Android. Devolve a função para remover. */
  onBackButton(handler: () => void): Promise<() => void>
}

let current: Bridge | null = null

export function setBridge(b: Bridge) {
  current = b
}

export function bridge(): Bridge {
  if (!current) throw new Error('ponte não inicializada')
  return current
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function createBridge(): Promise<Bridge> {
  if (isTauri()) {
    const { TauriBridge } = await import('./tauri-bridge')
    return TauriBridge.create()
  }
  // A simulação só existe no modo de desenvolvimento: o app instalado nunca a carrega.
  if (import.meta.env.PROD) throw new Error('abra pelo aplicativo Nosso Bloco.')
  const { MockBridge } = await import('./mock-bridge')
  return MockBridge.fromUrl(window.location.search)
}
