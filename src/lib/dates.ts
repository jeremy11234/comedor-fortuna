import type { ISODate } from '../db/schema'

const pad = (n: number) => String(n).padStart(2, '0')

export function toISODate(d: Date): ISODate {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function today(): ISODate {
  return toISODate(new Date())
}

export function parseISO(s: ISODate): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(s: ISODate, n: number): ISODate {
  const d = parseISO(s)
  d.setDate(d.getDate() + n)
  return toISODate(d)
}

export function lastDayOfMonth(year: number, month1: number): number {
  return new Date(year, month1, 0).getDate()
}

export interface Period {
  from: ISODate
  to: ISODate
  label: string
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** Primera quincena: 1 al 15. Segunda: 16 al último día del mes. */
export function quincena(year: number, month1: number, half: 1 | 2): Period {
  const m = pad(month1)
  if (half === 1) return { from: `${year}-${m}-01`, to: `${year}-${m}-15`, label: `1.ª quincena de ${MONTHS[month1 - 1]} ${year}` }
  return {
    from: `${year}-${m}-16`,
    to: `${year}-${m}-${pad(lastDayOfMonth(year, month1))}`,
    label: `2.ª quincena de ${MONTHS[month1 - 1]} ${year}`,
  }
}

export function month(year: number, month1: number): Period {
  const m = pad(month1)
  return { from: `${year}-${m}-01`, to: `${year}-${m}-${pad(lastDayOfMonth(year, month1))}`, label: `${MONTHS[month1 - 1]} ${year}` }
}

/** Semana de lunes a domingo que contiene la fecha. */
export function week(s: ISODate): Period {
  const d = parseISO(s)
  const dow = (d.getDay() + 6) % 7
  const from = addDays(s, -dow)
  const to = addDays(from, 6)
  return { from, to, label: `Semana del ${formatDate(from)} al ${formatDate(to)}` }
}

export function currentQuincena(s: ISODate = today()): Period {
  const d = parseISO(s)
  return quincena(d.getFullYear(), d.getMonth() + 1, d.getDate() <= 15 ? 1 : 2)
}

export function previousQuincena(p: Period): Period {
  const d = parseISO(p.from)
  if (d.getDate() === 16) return quincena(d.getFullYear(), d.getMonth() + 1, 1)
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1)
  return quincena(prev.getFullYear(), prev.getMonth() + 1, 2)
}

export function inRange(date: ISODate, from: ISODate, to?: ISODate | null): boolean {
  return date >= from && (!to || date <= to)
}

export function formatDate(s?: ISODate | null): string {
  if (!s) return '—'
  const [y, m, d] = s.split('-')
  return `${d}/${m}/${y}`
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  return `${formatDate(toISODate(d))} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const DEFAULT_ANCHOR = '2026-11-09'
/** Primer lunes de campaña de Fortuna Cortada, según sus Excel (10/08–23/08/2026). */
export const CORTADA_ANCHOR = '2026-08-10'

/** Inicio de las campañas de 14 días del sector: el guardado para ese sector, o el que dicen sus Excel. */
export function sectorAnchor(sector: { id: string; name: string } | undefined, get: (key: string) => unknown): ISODate {
  const own = sector && get(`periodAnchor:${sector.id}`)
  if (typeof own === 'string' && own) return own
  if (sector && /cortada/i.test(sector.name)) return CORTADA_ANCHOR
  const general = get('periodAnchor')
  return typeof general === 'string' && general ? general : DEFAULT_ANCHOR
}

function daysBetween(a: ISODate, b: ISODate) {
  return Math.round((parseISO(b).getTime() - parseISO(a).getTime()) / 86_400_000)
}

/** Periodo de 14 días (dos semanas de lunes a domingo) que contiene la fecha, contado desde `anchor`. */
export function fortnight14(s: ISODate, anchor: ISODate = DEFAULT_ANCHOR): Period {
  const idx = Math.floor(daysBetween(anchor, s) / 14)
  const from = addDays(anchor, idx * 14)
  const to = addDays(from, 13)
  return { from, to, label: `Del ${formatDate(from)} al ${formatDate(to)}` }
}

export function daysOf(p: { from: ISODate; to: ISODate }): ISODate[] {
  const out: ISODate[] = []
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) out.push(d)
  return out
}

const DOW = ['DOM', 'LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB']
export const dow = (s: ISODate) => DOW[parseISO(s).getDay()]
