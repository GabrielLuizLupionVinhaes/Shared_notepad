// Cores de pessoas (avatares e cursores) e nomes das cores das notas.

const PERSON_COLORS = ['#2b7a78', '#6b5bd6', '#b5338a', '#2f6fb5', '#8a6d1f', '#3f8f4a', '#c2562a', '#0e7490']

export function personColor(id: string): string {
  // FNV-1a: espalha bem ids parecidos.
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return PERSON_COLORS[h % PERSON_COLORS.length]
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

export const NOTE_COLOR_LABEL: Record<string, string> = {
  none: 'Sem cor',
  yellow: 'Amarelo',
  green: 'Verde',
  blue: 'Azul',
  pink: 'Rosa',
  purple: 'Lilás',
  orange: 'Laranja',
  gray: 'Cinza',
}
