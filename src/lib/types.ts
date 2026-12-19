// Tipos que espelham o núcleo Rust (serde camelCase).

export type Role = 'none' | 'hub' | 'member'
export type ConnState = 'offline' | 'connecting' | 'connected'
export type Platform = 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'web'

export interface GroupInfo {
  id: string
  name: string
  hubId: string
}

export interface DeviceInfo {
  id: string
  name: string
  personId: string
  personName: string
}

export interface DeviceSummary {
  id: string
  name: string
  online: boolean
  lastSeen: number
  isHub: boolean
}

export interface PersonInfo {
  id: string
  name: string
  devices: DeviceSummary[]
}

export interface AppInfo {
  role: Role
  group: GroupInfo | null
  me: DeviceInfo | null
  deviceId: string
  appVersion: string
}

export interface Status {
  role: Role
  connection: ConnState
  lastSyncAt: number | null
  onlineDevices: string[]
  pending: number
  lastError: string | null
}

export interface InviteInfo {
  code: string
  expiresAt: number
  personName: string
}

export type InvitePerson = { kind: 'existing'; value: string } | { kind: 'new'; value: string }

export interface SearchHit {
  doc: string
  snippet: string
}

export type CoreEvent =
  | ({ type: 'status' } & Status)
  | { type: 'docUpdate'; doc: string; update: string }
  | { type: 'awareness'; doc: string; data: string }
  | { type: 'docsChanged'; added: string[]; removed: string[] }
  | { type: 'members'; people: PersonInfo[] }
  | { type: 'deviceJoined'; device: DeviceInfo }
  | { type: 'revoked' }
  /** PC: a janela foi para a bandeja (o bloqueio do app tranca). */
  | { type: 'hidden' }

/** Digital do celular: `not-enrolled` = o aparelho tem leitor, mas nenhuma digital cadastrada. */
export interface BiometricStatus {
  available: boolean
  reason: 'ok' | 'not-enrolled' | 'unsupported'
}
