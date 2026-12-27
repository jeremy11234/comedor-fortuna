import type { Cents, ComedorDB, Consumption, ISODate, PayerType, Worker } from '../db/schema'
import { daysOf, inRange } from './dates'

/** Una casilla del cuadro: cuántas comidas tuvo la persona ese día, o la marca (DL, DM…) si no comió. */
export interface ReportCell { qty: number; mark?: string }
export interface ReportRow {
  name: string
  cells: ReportCell[]
  /** Cantidad por comida, en el mismo orden que `meals` del reporte. */
  byMeal: number[]
  qty: number
  total: Cents
  due: Cents
  paid: Cents
}
export interface ReportExtra { date: ISODate; dish: string; forWhom: string; qty: number; unitPrice: Cents; total: Cents }
export interface ReportGroup {
  id: string
  name: string
  payers: PayerType[]
  rows: ReportRow[]
  extras: ReportExtra[]
  /** Trabajadores del grupo que no tienen comidas ni marcas en el periodo. */
  without: string[]
  byMeal: number[]
  dayQty: number[]
  dayTotal: Cents[]
  qty: number
  total: Cents
  due: Cents
  paid: Cents
}
export interface CampaignReport {
  sector: string
  from: ISODate
  to: ISODate
  days: ISODate[]
  meals: { id: string; name: string }[]
  groups: ReportGroup[]
  /** Grupos con gente pero sin ninguna comida ni marca. */
  emptyGroups: string[]
  people: number
  byMeal: number[]
  extrasQty: number
  qty: number
  total: Cents
  due: Cents
  paid: Cents
}

const nameOf = (w: Worker) => (w.lastNames ? `${w.lastNames}, ${w.firstNames}` : w.firstNames)
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)

/**
 * Reporte de una campaña de un sector: cada grupo con sus trabajadores y sus comidas por día.
 * Usa las mismas cuentas que "Cuadro de 14 días" (casillas) y "Cobrar" (pagado y falta).
 */
export async function buildCampaignReport(db: ComedorDB, sectorId: string, period: { from: ISODate; to: ISODate }): Promise<CampaignReport> {
  const { from, to } = period
  const between = [from, to, true, true] as const
  const [company, groups, workers, mealTypes, assignments, periods, allCons, allCharges, marks, payments] = await Promise.all([
    db.companies.get(sectorId),
    db.groups.where('companyId').equals(sectorId).toArray(),
    db.workers.toArray(),
    db.mealTypes.orderBy('order').toArray(),
    db.assignments.where('companyId').equals(sectorId).toArray(),
    db.servicePeriods.toArray(),
    db.consumptions.where('date').between(...between).toArray(),
    db.charges.where('date').between(...between).toArray(),
    db.marks.where('date').between(...between).toArray(),
    db.payments.toArray(),
  ])
  const days = daysOf(period)
  const dayIx = new Map(days.map((d, i) => [d, i]))
  const worker = new Map(workers.map((w) => [w.id, w]))
  const cons = allCons.filter((c) => c.status === 'vigente' && c.companyId === sectorId)
  const meals = mealTypes.filter((m) => m.id !== 'extra' && (m.active || cons.some((c) => c.mealTypeId === m.id)))
  const mealIx = new Map(meals.map((m, i) => [m.id, i]))

  interface Acc { worker?: Worker; row: ReportRow; cons: Consumption[] }
  const byGroup = new Map<string, Map<string, Acc>>()
  const acc = (groupId: string, workerId: string) => {
    let g = byGroup.get(groupId)
    if (!g) byGroup.set(groupId, (g = new Map()))
    let a = g.get(workerId)
    if (!a) {
      const w = worker.get(workerId)
      a = { worker: w, cons: [], row: { name: w ? nameOf(w) : 'Sin nombre', cells: days.map(() => ({ qty: 0 })), byMeal: meals.map(() => 0), qty: 0, total: 0, due: 0, paid: 0 } }
      g.set(workerId, a)
    }
    return a
  }

  const consById = new Map<string, Consumption>()
  for (const c of cons) {
    consById.set(c.id, c)
    const a = acc(c.groupId, c.workerId)
    a.cons.push(c)
    a.row.cells[dayIx.get(c.date)!].qty += c.qty
    a.row.qty += c.qty
    a.row.total += c.total
    const m = mealIx.get(c.mealTypeId)
    if (m !== undefined) a.row.byMeal[m] += c.qty
  }

  // las marcas no dicen de qué grupo son: van al grupo donde estaba la persona ese día
  const asgOf = new Map<string, typeof assignments>()
  for (const a of assignments) asgOf.set(a.workerId, [...(asgOf.get(a.workerId) ?? []), a])
  for (const m of marks) {
    const a = asgOf.get(m.workerId)?.find((x) => inRange(m.date, x.from, x.to))
    if (a) acc(a.groupId, m.workerId).row.cells[dayIx.get(m.date)!].mark = m.code
  }

  const payers = new Map<string, Set<PayerType>>()
  for (const x of allCharges) {
    const c = x.status === 'vigente' ? consById.get(x.consumptionId) : undefined
    if (!c) continue
    acc(c.groupId, c.workerId).row.due += x.amount
    payers.set(c.groupId, (payers.get(c.groupId) ?? new Set()).add(x.payerType))
  }
  for (const p of payments) {
    if (p.status !== 'vigente' || !p.cobro || p.cobro.from < from || p.cobro.to > to) continue
    const a = byGroup.get(p.cobro.groupId)?.get(p.cobro.workerId)
    if (a) a.row.paid += p.amount
  }

  // gente del grupo, en servicio, sin nada anotado en el periodo
  const inService = new Set(periods.filter((p) => p.start <= to && (!p.end || p.end >= from)).map((p) => p.workerId))
  const without = new Map<string, Set<string>>()
  for (const a of assignments) {
    const w = worker.get(a.workerId)
    if (!w || w.kind === 'extras' || a.from > to || (a.to && a.to < from) || !inService.has(w.id) || byGroup.get(a.groupId)?.has(w.id)) continue
    without.set(a.groupId, (without.get(a.groupId) ?? new Set()).add(nameOf(w)))
  }

  const order = (a: string, b: string) => a.localeCompare(b, 'es')
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  const list: ReportGroup[] = [...byGroup].map(([id, people]) => {
    const all = [...people.values()]
    const persons = all.filter((a) => a.worker?.kind !== 'extras').map((a) => a.row).sort((a, b) => order(a.name, b.name))
    const extras = all
      .flatMap((a) => a.cons.filter((c) => c.mealTypeId === 'extra'))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((c) => ({ date: c.date, dish: c.dish ?? 'Plato extra', forWhom: c.forWhom ?? '', qty: c.qty, unitPrice: c.unitPrice, total: c.total }))
    const rows = all.map((a) => a.row)
    return {
      id,
      name: groupName.get(id) ?? 'Sin grupo',
      payers: [...(payers.get(id) ?? [])],
      rows: persons,
      extras,
      without: [...(without.get(id) ?? [])].sort(order),
      byMeal: meals.map((_, i) => sum(rows.map((r) => r.byMeal[i]))),
      dayQty: days.map((_, i) => sum(rows.map((r) => r.cells[i].qty))),
      dayTotal: days.map((d) => sum(all.flatMap((a) => a.cons.filter((c) => c.date === d).map((c) => c.total)))),
      qty: sum(rows.map((r) => r.qty)),
      total: sum(rows.map((r) => r.total)),
      due: sum(rows.map((r) => r.due)),
      // como en Cobrar: lo pagado de más por una persona no tapa lo que debe otra
      paid: sum(rows.map((r) => Math.min(r.paid, r.due))),
    }
  }).sort((a, b) => order(a.name, b.name))

  const eaters = new Set(cons.filter((c) => worker.get(c.workerId)?.kind !== 'extras').map((c) => c.workerId))
  return {
    sector: company?.name ?? '',
    from,
    to,
    days,
    meals: meals.map((m) => ({ id: m.id, name: m.name })),
    groups: list,
    emptyGroups: [...without.keys()].filter((id) => !byGroup.has(id)).map((id) => groupName.get(id) ?? 'Sin grupo').sort(order),
    people: eaters.size,
    byMeal: meals.map((_, i) => sum(list.map((g) => g.byMeal[i]))),
    extrasQty: sum(list.flatMap((g) => g.extras.map((x) => x.qty))),
    qty: sum(list.map((g) => g.qty)),
    total: sum(list.map((g) => g.total)),
    due: sum(list.map((g) => g.due)),
    paid: sum(list.map((g) => g.paid)),
  }
}
