// Datas relativas em português.

const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })
const dayFmt = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' })
const fullFmt = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' })

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** "agora", "há 5 min", "há 2 h", "ontem às 14:32", "12 de dez.", ... */
export function relativeTime(ts: number, now = Date.now()): string {
  if (!ts) return ''
  const diff = now - ts
  if (diff < 45_000) return 'agora'
  if (diff < 60 * 60_000) return `há ${Math.max(1, Math.round(diff / 60_000))} min`
  const today = startOfDay(now)
  if (ts >= today) return `há ${Math.round(diff / 3_600_000)} h`
  if (ts >= today - 86_400_000) return `ontem às ${timeFmt.format(ts)}`
  if (new Date(ts).getFullYear() === new Date(now).getFullYear()) return dayFmt.format(ts)
  return fullFmt.format(ts)
}

/** "hoje às 14:32", "ontem às 09:10", "12 de dez. às 18:00". */
export function syncTime(ts: number, now = Date.now()): string {
  const today = startOfDay(now)
  if (ts >= today) return `hoje às ${timeFmt.format(ts)}`
  if (ts >= today - 86_400_000) return `ontem às ${timeFmt.format(ts)}`
  return `${dayFmt.format(ts)} às ${timeFmt.format(ts)}`
}
