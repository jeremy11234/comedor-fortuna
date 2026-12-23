import type { Cents } from '../db/schema'

const fmt = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function money(c: Cents): string {
  const sign = c < 0 ? '-' : ''
  return `${sign}S/ ${fmt.format(Math.abs(c) / 100)}`
}

/** Convierte "15", "15.5", "15,50" a céntimos. Devuelve NaN si no es válido. */
export function parseMoney(input: string): Cents {
  const s = input.trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN
  const [ent, dec = ''] = s.split('.')
  return Number(ent) * 100 + Number(dec.padEnd(2, '0'))
}

export function centsToInput(c: Cents): string {
  return (c / 100).toFixed(2)
}
