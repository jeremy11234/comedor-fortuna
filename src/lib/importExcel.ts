import type { Assignment, Charge, Company, ComedorDB, Consumption, DayMark, Group, PayerRule, PriceRule, ServicePeriod, User, Worker } from '../db/schema'
import { addDays } from './dates'
import { BusinessError, createUser, DEFAULT_MEALS, EXTRA_MEAL, EXTRAS_GROUP, payerRuleFromList, splitCharges, uid } from './engine'
import { applyPayerSetup, ensureSectors, organizeOneCompany } from './organize'

/** Archivo que genera el convertidor de los Excel del comedor (scripts/convert.py). */
export interface ExcelData {
  app: 'comedor-fortuna'
  kind: 'excel-import'
  version: 1
  generatedAt: string
  prices: { amount: number; from: string; to?: string }[]
  companies: { key: string; name: string; note?: string }[]
  groups: { key: string; companyKey: string; name: string }[]
  workers: {
    key: string
    firstNames: string
    lastNames: string
    doc: string | null
    cargo?: string
    companyKey: string
    groupKey: string
    placeholder: boolean
    start: string
    retired: string | null
  }[]
  consumptions: { workerKey: string; date: string; meal: string; qty: number; unit: number; sheet: string }[]
  marks: { workerKey: string; date: string; code: string }[]
  checks: { sheet: string; from: string; to: string; excelRows: number; excelTotal: number | null; imported: number }[]
  notes: string[]
  stats?: { ambiguousDays?: number }
}

export interface ImportSummary {
  companies: number
  groups: number
  workers: number
  withoutDoc: number
  consumptions: number
  total: number
  marks: number
}

export function isExcelData(x: unknown): x is ExcelData {
  const d = x as Partial<ExcelData>
  return !!d && d.app === 'comedor-fortuna' && d.kind === 'excel-import' && d.version === 1 && Array.isArray(d.workers)
}

const TABLES = ['companies', 'groups', 'workers', 'assignments', 'servicePeriods', 'mealTypes', 'priceRules', 'payerRules', 'consumptions', 'charges', 'payments', 'settlements', 'users', 'audit', 'settings', 'marks'] as const

/**
 * Reemplaza todo lo que hay en el equipo por los datos de los Excel.
 * Cada empresa queda como responsable de pago de su gente (regla por confirmar).
 */
export async function importExcelData(db: ComedorDB, data: ExcelData): Promise<{ user: User; summary: ImportSummary }> {
  if (!isExcelData(data)) throw new BusinessError('validacion', 'El archivo no es un archivo de datos del comedor.')
  const at = new Date().toISOString()
  const companyId = new Map<string, string>()
  const groupId = new Map<string, string>()
  const workerId = new Map<string, string>()
  const companies: Company[] = data.companies.map((c) => {
    const id = uid()
    companyId.set(c.key, id)
    return { id, name: c.name, contact: c.note || undefined, active: true, createdAt: at }
  })
  const groups: Group[] = data.groups.map((g) => {
    const id = uid()
    groupId.set(g.key, id)
    return { id, companyId: companyId.get(g.companyKey)!, name: g.name, active: true, createdAt: at }
  })
  const lastUse = new Map<string, string>()
  for (const c of data.consumptions) if ((lastUse.get(c.workerKey) ?? '') < c.date) lastUse.set(c.workerKey, c.date)

  const workers: Worker[] = []
  const periods: ServicePeriod[] = []
  const assignments: Assignment[] = []
  const area = new Map<string, string | undefined>()
  let seq = 0
  const usedDocs = new Set<string>()
  for (const w of data.workers) {
    const id = uid()
    workerId.set(w.key, id)
    let end: string | null = null
    if (w.retired) {
      end = addDays(w.retired, -1)
      const last = lastUse.get(w.key)
      if (last && last > end) end = last
      if (end < w.start) end = w.start
    }
    const docNumber = w.doc && !usedDocs.has(w.doc) ? w.doc : `SD-${String(++seq).padStart(4, '0')}`
    usedDocs.add(docNumber)
    workers.push({ id, docNumber, firstNames: w.firstNames, lastNames: w.lastNames, status: end ? 'retirado' : 'activo', createdAt: at })
    periods.push({ id: uid(), workerId: id, start: w.start, end, reason: end ? 'RETIRADO en el Excel' : undefined })
    const a = w.cargo?.trim() || undefined
    area.set(w.key, a)
    assignments.push({ id: uid(), workerId: id, companyId: companyId.get(w.companyKey)!, groupId: groupId.get(w.groupKey)!, area: a, from: w.start, to: end, createdAt: at })
  }

  const priceRules: PriceRule[] = DEFAULT_MEALS.flatMap((m) =>
    data.prices.map((p) => ({ id: uid(), mealTypeId: m.id, scope: 'general' as const, scopeId: null, amount: p.amount, from: p.from, to: p.to ?? null, active: true, createdAt: at })),
  )
  const payer: PayerRule = { id: uid(), scope: 'general', scopeId: null, mealTypeId: null, mode: 'empresa', from: '2000-01-01', to: null, active: true, createdAt: at }

  await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
    for (const t of TABLES) await db.table(t).clear()
  })
  const pw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
  const user = await createUser(db, null, { username: 'admin', name: 'Administrador', role: 'admin', password: pw })
  const result = await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
    const wIndex = new Map(data.workers.map((w) => [w.key, w]))
    const consumptions: Consumption[] = []
    const charges: Charge[] = []
    let total = 0
    for (const c of data.consumptions) {
      const w = wIndex.get(c.workerKey)
      if (!w) continue
      const con: Consumption = {
        id: uid(),
        date: c.date,
        createdAt: `${c.date}T12:00:00.000Z`,
        workerId: workerId.get(c.workerKey)!,
        companyId: companyId.get(w.companyKey)!,
        groupId: groupId.get(w.groupKey)!,
        area: area.get(c.workerKey),
        mealTypeId: c.meal,
        qty: c.qty,
        unitPrice: c.unit,
        total: c.qty * c.unit,
        status: 'vigente',
        createdBy: user.id,
      }
      total += con.total
      consumptions.push(con)
      charges.push(...splitCharges(payer, con))
    }
    const marks: DayMark[] = data.marks.filter((m) => workerId.has(m.workerKey)).map((m) => ({ id: uid(), workerId: workerId.get(m.workerKey)!, date: m.date, code: m.code, createdBy: user.id, createdAt: at }))
    await db.mealTypes.bulkAdd(DEFAULT_MEALS)
    await db.priceRules.bulkAdd(priceRules)
    await db.payerRules.add(payer)
    await db.companies.bulkAdd(companies)
    await db.groups.bulkAdd(groups)
    await db.workers.bulkAdd(workers)
    await db.servicePeriods.bulkAdd(periods)
    await db.assignments.bulkAdd(assignments)
    await db.consumptions.bulkAdd(consumptions)
    await db.charges.bulkAdd(charges)
    await db.marks.bulkAdd(marks)
    await db.settings.bulkPut([
      { key: 'comedorName', value: 'Comedor Fortuna' },
      { key: 'periodAnchor', value: '2026-11-09' },
      { key: 'resetOffer', value: 'no aplica' },
      { key: 'excelImport', value: { at, generatedAt: data.generatedAt, checks: data.checks, notes: data.notes, stats: data.stats } },
    ])
    const summary: ImportSummary = {
      companies: companies.length,
      groups: groups.length,
      workers: workers.length,
      withoutDoc: workers.filter((w) => w.docNumber.startsWith('SD-')).length,
      consumptions: consumptions.length,
      total,
      marks: marks.length,
    }
    await db.audit.add({ at, userId: user.id, action: 'importar Excel', entity: 'sistema', entityId: '-', after: summary })
    return { user, summary }
  })
  // una sola empresa (Minera Fortuna 0): la mina, cada contrata o cada campañista paga lo suyo
  await organizeOneCompany(db, user)
  await applyPayerSetup(db, user)
  await ensureSectors(db, user)
  result.summary.companies = await db.companies.count()
  result.summary.groups = await db.groups.count()
  return result
}

/* ---------------------------------------------------------------- Un sector desde sus Excel */

/** Archivo que genera scripts/convert_cortada.py: los datos de UN sector (p. ej. Fortuna Cortada). */
export interface SectorData {
  app: 'comedor-fortuna'
  kind: 'sector-import'
  version: 1
  sector: string
  generatedAt: string
  groups: { key: string; name: string; payer: 'empresa' | 'grupo' | 'trabajador' }[]
  workers: (ExcelData['workers'][number])[]
  consumptions: ExcelData['consumptions']
  marks: ExcelData['marks']
  extras: { date: string; dish: string; forWhom: string; qty: number; unit: number }[]
  checks: ExcelData['checks']
  notes: string[]
}

export function isSectorData(x: unknown): x is SectorData {
  const d = x as Partial<SectorData>
  return !!d && d.app === 'comedor-fortuna' && d.kind === 'sector-import' && d.version === 1 && typeof d.sector === 'string' && Array.isArray(d.workers)
}

export interface SectorImportSummary {
  sectorId: string
  groups: number
  workers: number
  consumptions: number
  total: number
  marks: number
  extras: number
  extrasTotal: number
}

/**
 * Carga (o vuelve a cargar) un sector desde sus Excel SIN tocar los demás sectores:
 * borra solo lo que ya había de ese sector y agrega lo del archivo.
 */
export async function importSectorData(db: ComedorDB, user: Pick<User, 'id'>, data: SectorData): Promise<SectorImportSummary> {
  if (!isSectorData(data)) throw new BusinessError('validacion', 'El archivo no es un archivo de datos de un sector.')
  const at = new Date().toISOString()
  const tables = ['companies', 'groups', 'workers', 'assignments', 'servicePeriods', 'mealTypes', 'payerRules', 'consumptions', 'charges', 'payments', 'settlements', 'marks', 'settings', 'audit'] as const
  return db.transaction('rw', tables.map((t) => db.table(t)), async () => {
    // 1. el sector (empresa)
    let sector = await db.companies.filter((c) => c.name === data.sector).first()
    if (!sector) {
      sector = { id: uid(), name: data.sector, active: true, createdAt: at }
      await db.companies.add(sector)
    }
    const sid = sector.id

    // 2. borrar lo que ya había de este sector, nada más
    const oldGroups = await db.groups.where('companyId').equals(sid).toArray()
    const oldGroupIds = new Set(oldGroups.map((g) => g.id))
    const oldAsg = await db.assignments.where('companyId').equals(sid).toArray()
    const oldWorkerIds = new Set(oldAsg.map((a) => a.workerId))
    const oldCons = await db.consumptions.where('companyId').equals(sid).toArray()
    const oldConsIds = new Set(oldCons.map((c) => c.id))
    await db.charges.filter((c) => oldConsIds.has(c.consumptionId)).delete()
    await db.consumptions.bulkDelete([...oldConsIds])
    await db.marks.filter((m) => oldWorkerIds.has(m.workerId)).delete()
    await db.payments.filter((p) => (p.accountType === 'empresa' && p.accountId === sid) || oldGroupIds.has(p.accountId) || oldWorkerIds.has(p.accountId) || (!!p.cobro && oldGroupIds.has(p.cobro.groupId))).delete()
    await db.settlements.filter((s) => (s.scopeType === 'empresa' && s.scopeId === sid) || oldGroupIds.has(s.scopeId ?? '') || oldWorkerIds.has(s.scopeId ?? '')).delete()
    await db.payerRules.filter((r) => (r.scope === 'empresa' && r.scopeId === sid) || oldGroupIds.has(r.scopeId ?? '') || oldWorkerIds.has(r.scopeId ?? '')).delete()
    await db.servicePeriods.filter((p) => oldWorkerIds.has(p.workerId)).delete()
    await db.assignments.bulkDelete(oldAsg.map((a) => a.id))
    await db.workers.bulkDelete([...oldWorkerIds])
    await db.groups.bulkDelete([...oldGroupIds])

    // 3. grupos y quién paga cada uno
    const groupId = new Map<string, string>()
    const groups: Group[] = data.groups.map((g) => {
      const id = uid()
      groupId.set(g.key, id)
      return { id, companyId: sid, name: g.name, active: true, createdAt: at }
    })
    const extrasGroup: Group = { id: uid(), companyId: sid, name: EXTRAS_GROUP, active: true, createdAt: at }
    groups.push(extrasGroup)
    const rules: PayerRule[] = data.groups
      .filter((g) => g.payer !== 'empresa')
      .map((g) => ({ id: uid(), scope: 'grupo', scopeId: groupId.get(g.key)!, mealTypeId: null, mode: g.payer, from: '2000-01-01', to: null, active: true, createdAt: at }))
    await db.groups.bulkAdd(groups)
    await db.payerRules.bulkAdd(rules)
    const allRules = await db.payerRules.toArray()

    // 4. trabajadores
    const workerId = new Map<string, string>()
    const workers: Worker[] = []
    const periods: ServicePeriod[] = []
    const assignments: Assignment[] = []
    const used = new Set((await db.workers.toArray()).map((w) => w.docNumber))
    let seq = 0
    const nextCode = () => {
      let code: string
      do code = `SDC-${String(++seq).padStart(4, '0')}`
      while (used.has(code))
      used.add(code)
      return code
    }
    for (const w of data.workers) {
      const id = uid()
      workerId.set(w.key, id)
      const docNumber = w.doc && !used.has(w.doc) ? (used.add(w.doc), w.doc) : nextCode()
      workers.push({ id, docNumber, firstNames: w.firstNames, lastNames: w.lastNames, status: 'activo', createdAt: at })
      periods.push({ id: uid(), workerId: id, start: w.start, end: null })
      assignments.push({ id: uid(), workerId: id, companyId: sid, groupId: groupId.get(w.groupKey)!, area: w.cargo?.trim() || undefined, from: w.start, to: null, createdAt: at })
    }
    const extrasWorker: Worker = { id: uid(), docNumber: `EXTRAS-${sid.slice(0, 6)}`, firstNames: 'Platos extras', lastNames: '', status: 'activo', kind: 'extras', createdAt: at }
    workers.push(extrasWorker)
    assignments.push({ id: uid(), workerId: extrasWorker.id, companyId: sid, groupId: extrasGroup.id, from: '2000-01-01', to: null, createdAt: at })
    await db.workers.bulkAdd(workers)
    await db.servicePeriods.bulkAdd(periods)
    await db.assignments.bulkAdd(assignments)

    // 5. comidas, platos extras y sus cargos
    const wIndex = new Map(data.workers.map((w) => [w.key, w]))
    const consumptions: Consumption[] = []
    const charges: Charge[] = []
    let total = 0
    for (const c of data.consumptions) {
      const w = wIndex.get(c.workerKey)
      if (!w) continue
      const con: Consumption = {
        id: uid(), date: c.date, createdAt: `${c.date}T12:00:00.000Z`, workerId: workerId.get(c.workerKey)!, companyId: sid, groupId: groupId.get(w.groupKey)!,
        area: w.cargo?.trim() || undefined, mealTypeId: c.meal, qty: c.qty, unitPrice: c.unit, total: c.qty * c.unit, status: 'vigente', createdBy: user.id,
      }
      total += con.total
      consumptions.push(con)
    }
    if (!(await db.mealTypes.get(EXTRA_MEAL.id))) await db.mealTypes.add(EXTRA_MEAL)
    let extrasTotal = 0
    for (const e of data.extras) {
      const con: Consumption = {
        id: uid(), date: e.date, createdAt: `${e.date}T12:00:00.000Z`, workerId: extrasWorker.id, companyId: sid, groupId: extrasGroup.id,
        mealTypeId: EXTRA_MEAL.id, qty: e.qty, unitPrice: e.unit, total: e.qty * e.unit, status: 'vigente', createdBy: user.id, dish: e.dish, forWhom: e.forWhom,
      }
      extrasTotal += con.total
      consumptions.push(con)
    }
    for (const con of consumptions) {
      const r = payerRuleFromList(allRules, con.mealTypeId, con.companyId, con.groupId, con.date, con.workerId)
      if (r) charges.push(...splitCharges(r, con))
    }
    const marks: DayMark[] = data.marks.filter((m) => workerId.has(m.workerKey)).map((m) => ({ id: uid(), workerId: workerId.get(m.workerKey)!, date: m.date, code: m.code, createdBy: user.id, createdAt: at }))
    await db.consumptions.bulkAdd(consumptions)
    await db.charges.bulkAdd(charges)
    await db.marks.bulkAdd(marks)
    await db.settings.put({ key: `sectorImport:${data.sector}`, value: { at, generatedAt: data.generatedAt, checks: data.checks, notes: data.notes } })
    const summary: SectorImportSummary = { sectorId: sid, groups: data.groups.length, workers: data.workers.length, consumptions: consumptions.length - data.extras.length, total, marks: marks.length, extras: data.extras.length, extrasTotal }
    await db.audit.add({ at, userId: user.id, action: 'importar Excel del sector', entity: 'empresa', entityId: sid, after: summary })
    return summary
  })
}
