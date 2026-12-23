import type { ComedorDB, PayerRule, User } from '../db/schema'
import { audit, recomputeCharges, uid } from './engine'

export const MAIN_COMPANY = 'Minera Fortuna 0'
/** Segundo sector de trabajo (23/12/2026): otros trabajadores, se cargan con su propio Excel. */
export const CORTADA = 'Minera Fortuna Cortada'
const isSector = (name: string) => name === MAIN_COMPANY || name === CORTADA

/** Deja los dos sectores (Fortuna 0 y Fortuna Cortada). Todo lo que ya existía queda en Fortuna 0. */
export async function ensureSectors(db: ComedorDB, user: Pick<User, 'id'>): Promise<boolean> {
  const companies = await db.companies.toArray()
  if (!companies.some((c) => c.name === MAIN_COMPANY)) return false
  if (companies.some((c) => c.name === CORTADA)) return false
  const at = new Date().toISOString()
  const id = uid()
  await db.companies.add({ id, name: CORTADA, active: true, createdAt: at })
  await audit(db, user, 'crear sector', 'empresa', id, undefined, { name: CORTADA })
  return true
}

/** Contratas que pagan la cuenta de su gente (23/12/2026). IMM y Diovic los paga la mina. */
export const isContrata = (name: string) => ['amanqui', 'amanki', 'layme', 'laime', 'pablo mancilla'].some((x) => name.toLowerCase().includes(x))

/**
 * 23/12/2026, según el comedor: cada contrata paga lo de su gente; los campañistas pagan
 * cada uno lo suyo; los demás grupos (Diovic, IMM, planilla, visitantes…) los paga la mina.
 * Se aplica una sola vez; luego se cambia con "¿Quién paga?" en cada grupo.
 */
export async function applyPayerSetup(db: ComedorDB, user: Pick<User, 'id'>): Promise<number> {
  if (await db.settings.get('payerSetup2')) return 0
  const at = new Date().toISOString()
  let changed = 0
  await db.transaction('rw', [db.groups, db.payerRules, db.settings, db.audit], async () => {
    const rules = await db.payerRules.toArray()
    for (const g of await db.groups.toArray()) {
      const want = payerModeForGroup(g.name)
      const own = rules.filter((r) => r.active && r.scope === 'grupo' && r.scopeId === g.id)
      const now = own.find((r) => !r.mealTypeId)?.mode ?? 'empresa'
      if (now === want && own.every((r) => !r.mealTypeId)) continue
      for (const r of own) await db.payerRules.update(r.id, { active: false })
      if (want !== 'empresa') await db.payerRules.add({ id: uid(), scope: 'grupo', scopeId: g.id, mealTypeId: null, mode: want, from: '2000-01-01', to: null, active: true, createdAt: at })
      changed++
    }
    await db.settings.put({ key: 'payerSetup2', value: at })
    if (changed) await audit(db, user, 'ajustar quién paga por grupo', 'responsable', '-', undefined, { grupos: changed })
  })
  if (changed) await recomputeCharges(db)
  return changed
}

/** Quién paga cada grupo, según lo que explicó el usuario el 22/12/2026. */
export function payerModeForGroup(name: string): PayerRule['mode'] {
  const n = name.toLowerCase()
  if (n.includes('campañ') || n.includes('campan')) return 'trabajador'
  if (isContrata(name)) return 'grupo'
  return 'empresa'
}

/**
 * Reorganiza los datos cargados de los Excel: una sola empresa (Minera Fortuna 0)
 * con todos los grupos dentro, incluidas las contratas. La mina paga su planilla
 * y los visitantes, cada contrata paga lo suyo y cada campañista paga su comida.
 * Conserva consumos, marcas y pagos. Se hace una sola vez.
 */
export async function organizeOneCompany(db: ComedorDB, user: Pick<User, 'id'>): Promise<boolean> {
  if (await db.settings.get('orgOneCompany')) return false
  const companies = await db.companies.toArray()
  const main = companies.find((c) => c.name === MAIN_COMPANY) ?? companies.find((c) => c.name.startsWith('Minera Fortuna') && c.name !== CORTADA)
  if (!main) {
    await db.settings.put({ key: 'orgOneCompany', value: 'sin datos' })
    return false
  }
  const at = new Date().toISOString()
  await db.transaction('rw', [db.companies, db.groups, db.assignments, db.consumptions, db.payments, db.payerRules, db.settings, db.audit], async () => {
    await db.companies.update(main.id, { name: MAIN_COMPANY })
    const others = companies.filter((c) => c.id !== main.id && !isSector(c.name))
    for (const c of others) {
      const groups = await db.groups.where('companyId').equals(c.id).toArray()
      for (const g of groups) await db.groups.update(g.id, { companyId: main.id })
      await db.assignments.where('companyId').equals(c.id).modify({ companyId: main.id })
      await db.consumptions.where('companyId').equals(c.id).modify({ companyId: main.id })
      // un pago a la cuenta de una contrata pasa a la cuenta de su grupo
      const g0 = groups[0]
      for (const p of await db.payments.toArray()) if (p.accountType === 'empresa' && p.accountId === c.id) await db.payments.update(p.id, g0 ? { accountType: 'grupo', accountId: g0.id } : { accountId: main.id })
      for (const r of await db.payerRules.toArray()) if (r.scope === 'empresa' && r.scopeId === c.id) await db.payerRules.update(r.id, { active: false })
      await db.companies.delete(c.id)
    }
    // reglas: en general paga la mina; por grupo, la contrata o cada trabajador
    for (const r of await db.payerRules.toArray()) if (r.active && r.scope === 'general') await db.payerRules.update(r.id, { active: false })
    const rules: PayerRule[] = [{ id: uid(), scope: 'general', scopeId: null, mealTypeId: null, mode: 'empresa', from: '2000-01-01', to: null, active: true, createdAt: at }]
    for (const g of await db.groups.toArray()) {
      const mode = payerModeForGroup(g.name)
      if (mode === 'empresa') continue
      for (const r of await db.payerRules.toArray()) if (r.active && r.scope === 'grupo' && r.scopeId === g.id) await db.payerRules.update(r.id, { active: false })
      rules.push({ id: uid(), scope: 'grupo', scopeId: g.id, mealTypeId: null, mode, from: '2000-01-01', to: null, active: true, createdAt: at })
    }
    await db.payerRules.bulkAdd(rules)
    await db.settings.put({ key: 'orgOneCompany', value: at })
    await audit(db, user, 'reorganizar en una empresa', 'sistema', '-', { companies: companies.map((c) => c.name) }, { company: MAIN_COMPANY })
  })
  await recomputeCharges(db)
  return true
}
