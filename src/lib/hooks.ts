import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { db, type Charge, type Company, type Consumption, type Group, type MealType, type Payment, type Settlement, type Worker, type Assignment } from '../db/schema'

/* ---------------------------------------------------------------- Perfil (sector) */

export const SECTOR_KEY = 'fortuna-sector'
export const getSectorId = () => localStorage.getItem(SECTOR_KEY) ?? ''
export function setSectorId(id: string) {
  localStorage.setItem(SECTOR_KEY, id)
  window.dispatchEvent(new Event('fortuna-sector'))
}
/** El perfil elegido (Fortuna 0 o Fortuna Cortada). Cambia en vivo en toda la app. */
export function useSectorId(): string {
  const [id, setId] = useState(getSectorId)
  useEffect(() => {
    const on = () => setId(getSectorId())
    window.addEventListener('fortuna-sector', on)
    window.addEventListener('storage', on)
    return () => { window.removeEventListener('fortuna-sector', on); window.removeEventListener('storage', on) }
  }, [])
  return id
}

export interface SectorFilter {
  companyId: string | null
  cons: (c: Pick<Consumption, 'companyId'>) => boolean
  charge: (c: Pick<Charge, 'payerType' | 'payerId'>) => boolean
  pay: (p: Pick<Payment, 'accountType' | 'accountId'>) => boolean
  settlement: (s: Pick<Settlement, 'scopeType' | 'scopeId'>) => boolean
}
/** Para filtrar consumos, cargos, pagos y liquidaciones del perfil elegido. Sin perfil, deja pasar todo. */
export async function sectorFilter(sectorId = getSectorId()): Promise<SectorFilter> {
  const companies = await db.companies.toArray()
  if (companies.length < 2 || !companies.some((c) => c.id === sectorId)) return { companyId: null, cons: () => true, charge: () => true, pay: () => true, settlement: () => true }
  const groups = new Set((await db.groups.where('companyId').equals(sectorId).toArray()).map((g) => g.id))
  const workers = new Set((await db.assignments.where('companyId').equals(sectorId).toArray()).map((a) => a.workerId))
  const account = (type: string, id: string | null | undefined) => (type === 'empresa' ? id === sectorId : type === 'grupo' ? groups.has(id ?? '') : type === 'trabajador' ? workers.has(id ?? '') : true)
  return {
    companyId: sectorId,
    cons: (c) => c.companyId === sectorId,
    charge: (c) => account(c.payerType, c.payerId),
    pay: (p) => account(p.accountType, p.accountId),
    settlement: (x) => (x.scopeType === 'todo' ? true : account(x.scopeType, x.scopeId)),
  }
}

export interface Lookups {
  /** Todas las empresas (sectores), sin filtrar por perfil. */
  allCompanies: Company[]
  companies: Company[]
  groups: Group[]
  workers: Worker[]
  meals: MealType[]
  current: Map<string, Assignment>
  company: (id?: string | null) => Company | undefined
  group: (id?: string | null) => Group | undefined
  worker: (id?: string | null) => Worker | undefined
  meal: (id?: string | null) => MealType | undefined
}

/** Catálogos en memoria, actualizados en vivo. */
export function useLookups(): Lookups | undefined {
  const sector = useSectorId()
  return useLiveQuery(async () => {
    const [allCompanies, allGroups, allWorkers, meals, assignments] = await Promise.all([
      db.companies.orderBy('name').toArray(),
      db.groups.orderBy('name').toArray(),
      db.workers.orderBy('lastNames').toArray(),
      db.mealTypes.orderBy('order').toArray(),
      db.assignments.toArray(),
    ])
    const current = new Map<string, Assignment>()
    for (const a of assignments.sort((x, y) => x.from.localeCompare(y.from))) current.set(a.workerId, a)
    // con dos sectores, cada perfil ve solo lo suyo
    const filtered = allCompanies.length > 1 && allCompanies.some((c) => c.id === sector)
    const companies = filtered ? allCompanies.filter((c) => c.id === sector) : allCompanies
    const groups = filtered ? allGroups.filter((g) => g.companyId === sector) : allGroups
    const workers = filtered ? allWorkers.filter((w) => current.get(w.id)?.companyId === sector) : allWorkers
    const cm = new Map(companies.map((c) => [c.id, c]))
    const gm = new Map(groups.map((g) => [g.id, g]))
    const wm = new Map(workers.map((w) => [w.id, w]))
    const mm = new Map(meals.map((m) => [m.id, m]))
    return {
      allCompanies,
      companies,
      groups,
      workers,
      meals,
      current,
      company: (id) => (id ? cm.get(id) : undefined),
      group: (id) => (id ? gm.get(id) : undefined),
      worker: (id) => (id ? wm.get(id) : undefined),
      meal: (id) => (id ? mm.get(id) : undefined),
    } satisfies Lookups
  }, [sector])
}

export const fullName = (w?: Worker) => (w ? (w.lastNames ? `${w.lastNames}, ${w.firstNames}` : w.firstNames) : '—')

export function mealForHour(meals: MealType[], hour = new Date().getHours()): MealType | undefined {
  const act = meals.filter((m) => m.active)
  return act.find((m) => hour >= m.startHour && hour < m.endHour) ?? act[0]
}

export function downloadFile(name: string, content: string, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([type.startsWith('text/csv') ? '\ufeff' + content : content], { type })
  saveBlob(name, blob)
}

export function saveBlob(name: string, blob: Blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000) // el iPhone tarda en abrir el archivo
}

export function toCSV(rows: (string | number)[][]) {
  return rows.map((r) => r.map((v) => (typeof v === 'number' ? String(v) : `"${String(v ?? '').replace(/"/g, '""')}"`)).join(';')).join('\r\n')
}
