import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { onBackButtonPress } from '@tauri-apps/api/app'
import type { Bridge } from './bridge'
import { fromB64, toB64 } from './b64'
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

const EVENT_NAMES = [
  'nb://status',
  'nb://doc-update',
  'nb://awareness',
  'nb://docs-changed',
  'nb://members',
  'nb://device-joined',
  'nb://revoked',
  'nb://hidden',
]

export class TauriBridge implements Bridge {
  readonly kind = 'tauri' as const
  private handlers = new Set<(e: CoreEvent) => void>()
  private plat: Platform = 'windows'

  static async create(): Promise<TauriBridge> {
    const b = new TauriBridge()
    b.plat = await invoke<Platform>('platform')
    const unlisteners: UnlistenFn[] = []
    for (const name of EVENT_NAMES) {
      unlisteners.push(
        await listen<CoreEvent>(name, (ev) => {
          for (const h of b.handlers) h(ev.payload)
        }),
      )
    }
    return b
  }

  platform() {
    return Promise.resolve(this.plat)
  }
  appInfo() {
    return invoke<AppInfo>('app_info')
  }
  status() {
    return invoke<Status>('status')
  }
  members() {
    return invoke<PersonInfo[]>('members')
  }
  createGroup(groupName: string, personName: string, deviceName: string) {
    return invoke<AppInfo>('create_group', { groupName, personName, deviceName })
  }
  joinGroup(code: string, deviceName: string) {
    return invoke<AppInfo>('join_group', { code, deviceName })
  }
  leaveGroup() {
    return invoke<void>('leave_group')
  }
  async loadDoc(doc: string) {
    return fromB64(await invoke<string>('doc_load', { doc }))
  }
  applyUpdate(doc: string, update: Uint8Array) {
    return invoke<void>('doc_apply', { doc, update: toB64(update) })
  }
  listDocs(prefix: string) {
    return invoke<string[]>('doc_list', { prefix })
  }
  deleteDocs(docs: string[]) {
    return invoke<void>('doc_delete', { docs })
  }
  sendAwareness(doc: string, data: Uint8Array) {
    return invoke<void>('awareness_send', { doc, data: toB64(data) })
  }
  search(query: string) {
    return invoke<SearchHit[]>('search', { query })
  }
  nudge() {
    return invoke<void>('nudge')
  }
  createInvite(person: InvitePerson) {
    return invoke<InviteInfo>('invite_create', { person })
  }
  revokeDevice(deviceId: string) {
    return invoke<void>('device_revoke', { deviceId })
  }
  renameDevice(deviceId: string, name: string) {
    return invoke<void>('device_rename', { deviceId, name })
  }
  renamePerson(personId: string, name: string) {
    return invoke<void>('person_rename', { personId, name })
  }
  setMyName(name: string) {
    return invoke<void>('set_my_name', { name })
  }
  onEvent(handler: (e: CoreEvent) => void) {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  canScanQr() {
    return this.plat === 'android' || this.plat === 'ios'
  }
  async scanQr(): Promise<string | null> {
    const scanner = await import('@tauri-apps/plugin-barcode-scanner')
    let perm = await scanner.checkPermissions()
    if (perm !== 'granted') perm = await scanner.requestPermissions()
    if (perm !== 'granted') {
      throw new Error('Sem permissão para usar a câmera. Libere nas configurações do Android ou cole o código.')
    }
    try {
      const res = await scanner.scan({ windowed: false, formats: [scanner.Format.QRCode] })
      return res?.content ?? null
    } catch (e) {
      const msg = String(e)
      if (/cancel/i.test(msg)) return null
      throw e
    }
  }

  autostart = {
    supported: () => this.plat === 'windows' || this.plat === 'macos' || this.plat === 'linux',
    isEnabled: async () => {
      const a = await import('@tauri-apps/plugin-autostart')
      return a.isEnabled()
    },
    set: async (enabled: boolean) => {
      const a = await import('@tauri-apps/plugin-autostart')
      if (enabled) await a.enable()
      else await a.disable()
    },
  }

  biometric = {
    status: async (): Promise<BiometricStatus> => {
      if (this.plat !== 'android' && this.plat !== 'ios') return { available: false, reason: 'unsupported' }
      try {
        const bio = await import('@tauri-apps/plugin-biometric')
        const st = await bio.checkStatus()
        if (st.isAvailable) return { available: true, reason: 'ok' }
        const notEnrolled = st.errorCode === 'biometryNotEnrolled' || st.errorCode === 'passcodeNotSet'
        return { available: false, reason: notEnrolled ? 'not-enrolled' : 'unsupported' }
      } catch {
        return { available: false, reason: 'unsupported' }
      }
    },
    authenticate: async (reason: string): Promise<boolean> => {
      if (this.plat !== 'android' && this.plat !== 'ios') return false
      const bio = await import('@tauri-apps/plugin-biometric')
      try {
        // Só a digital: o PIN do celular não abre o app. O botão de cancelar volta para a senha.
        await bio.authenticate(reason, {
          allowDeviceCredential: false,
          cancelTitle: 'Digitar a senha',
          title: 'Nosso Bloco',
        })
        return true
      } catch {
        return false
      }
    },
  }

  async onBackButton(handler: () => void) {
    if (this.plat !== 'android') return () => {}
    const listener = await onBackButtonPress(() => handler())
    return () => {
      void listener.unregister()
    }
  }
}
