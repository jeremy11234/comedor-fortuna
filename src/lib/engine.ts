import type {
  Assignment,
  Cents,
  Charge,
  ComedorDB,
  Company,
  Group,
  Consumption,
  ISODate,
  PayerRule,
  PriceRule,
  PayerType,
  Payment,
  Settlement,
  SettlementTotals,
  User,
  Worker,
} from '../db/schema'
import { addDays, formatDate, fortnight14, inRange, today } from './dates'

export class BusinessError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export const uid = () => crypto.randomUUID()
const now = () => new Date().toISOString()

export async function audit(db: ComedorDB, user: Pick<User, 'id'>, action: string, entity: string, entityId: string, before?: unknown, after?: unknown) {
  await db.audit.add({ at: now(), userId: user.id, action, entity, entityId, before, after })
}

/* ---------------------------------------------------------------- Configuración inicial */

export const DEFAULT_MEALS = [
  { id: 'desayuno', name: 'Desayuno', order: 1, startHour: 4, endHour: 10, maxPerDay: 1, active: true },
  { id: 'almuerzo', name: 'Almuerzo', order: 2, startHour: 10, endHour: 16, maxPerDay: 1, active: true },
  { id: 'cena', name: 'Cena', order: 3, startHour: 16, endHour: 23, maxPerDay: 1, active: true },
]

/** Carga las 3 comidas y el precio general de S/ 15 (IGV incluido) si la base está vacía. */
export async function seedDefaults(db: ComedorDB) {
  await db.transaction('rw', db.mealTypes, db.priceRules, db.settings, async () => {
    if ((await db.mealTypes.count()) === 0) await db.mealTypes.bulkAdd(DEFAULT_MEALS)
    if ((await db.priceRules.count()) === 0) {
      await db.priceRules.bulkAdd(
        DEFAULT_MEALS.map((m) => ({ id: uid(), mealTypeId: m.id, scope: 'general' as const, scopeId: null, amount: 1500, from: '2000-01-01', to: null, active: true, createdAt: now() })),
      )
    }
    if (!(await db.settings.get('comedorName'))) await db.settings.put({ key: 'comedorName', value: 'Comedor Fortuna' })
  })
}

/* ---------------------------------------------------------------- Usuarios */

async function pbkdf2(password: string, saltB64: string): Promise<string> {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210_000 }, key, 256)
  return btoa(String.fromCharCode(...new Uint8Array(bits)))
}

export async function createUser(db: ComedorDB, actor: Pick<User, 'id'> | null, data: { username: string; name: string; role: User['role']; password: string }) {
  if (data.password.length < 8) throw new BusinessError('password', 'La contraseña debe tener al menos 8 caracteres.')
  const username = data.username.trim().toLowerCase()
  if (await db.users.where('username').equals(username).first()) throw new BusinessError('duplicado', 'Ese nombre de usuario ya existe.')
  const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  const user: User = { id: uid(), username, name: data.name.trim(), role: data.role, salt, passwordHash: await pbkdf2(data.password, salt), active: true, failedAttempts: 0, createdAt: now() }
  await db.users.add(user)
  await audit(db, actor ?? user, 'crear', 'usuario', user.id, undefined, { username, role: user.role })
  return user
}

export async function setPassword(db: ComedorDB, actor: Pick<User, 'id'>, userId: string, password: string) {
  if (password.length < 8) throw new BusinessError('password', 'La contraseña debe tener al menos 8 caracteres.')
  const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  await db.users.update(userId, { salt, passwordHash: await pbkdf2(password, salt), failedAttempts: 0 })
  await audit(db, actor, 'cambiar contraseña', 'usuario', userId)
}

export const MAX_FAILED = 5

export async function login(db: ComedorDB, username: string, password: string): Promise<User> {
  const user = await db.users.where('username').equals(username.trim().toLowerCase()).first()
  if (!user || !user.active) throw new BusinessError('login', 'Usuario o contraseña incorrectos.')
  if (user.failedAttempts >= MAX_FAILED) throw new BusinessError('bloqueado', 'Usuario bloqueado por intentos fallidos. Un administrador debe restablecer la contraseña.')
  if ((await pbkdf2(password, user.salt)) !== user.passwordHash) {
    await db.users.update(user.id, { failedAttempts: user.failedAttempts + 1 })
    throw new BusinessError('login', 'Usuario o contraseña incorrectos.')
  }
  await db.users.update(user.id, { failedAttempts: 0 })
  await audit(db, user, 'iniciar sesión', 'usuario', user.id)
  return { ...user, failedAttempts: 0 }
}

export const PERMISSIONS = {
  registrarConsumo: ['admin', 'encargado', 'supervisor'],
  anularConsumo: ['admin', 'supervisor'],
  forzarDuplicado: ['admin', 'supervisor'],
  gestionarPersonal: ['admin', 'contador', 'supervisor'],
  gestionarEmpresas: ['admin', 'contador'],
  pagos: ['admin', 'contador'],
  liquidar: ['admin', 'contador'],
  reabrir: ['admin', 'supervisor'],
  precios: ['admin', 'contador'],
  usuarios: ['admin'],
  respaldo: ['admin'],
} as const satisfies Record<string, readonly User['role'][]>

export type Permission = keyof typeof PERMISSIONS

export function can(user: Pick<User, 'role'> | null | undefined, p: Permission) {
  return !!user && (PERMISSIONS[p] as readonly string[]).includes(user.role)
}

function require(user: Pick<User, 'role'>, p: Permission) {
  if (!can(user, p)) throw new BusinessError('permiso', 'Tu usuario no tiene permiso para esta operación.')
}

/* ---------------------------------------------------------------- Trabajadores */

export interface NewWorker {
  /** Opcional: vacío = se le da un código interno SD-… */
  docNumber?: string
  firstNames: string
  /** Opcional */
  lastNames?: string
  companyId: string
  groupId: string
  area?: string
  startDate: ISODate
}

const nameOf = (w: Worker) => [w.lastNames, w.firstNames].filter(Boolean).join(', ')

export function normalizeDoc(doc: string) {
  return doc.trim().toUpperCase().replace(/\s+/g, '')
}

/**
 * Código interno para quien no tiene DNI: cada persona necesita uno que no se repita.
 * Es al azar (no 1, 2, 3…) para que dos equipos sin internet no den el mismo a personas distintas.
 */
async function codeWithoutDoc(db: ComedorDB): Promise<string> {
  for (;;) {
    const code = `SD-${uid().slice(0, 6).toUpperCase()}`
    if (!(await db.workers.where('docNumber').equals(code).count())) return code
  }
}

export async function createWorker(db: ComedorDB, user: User, data: NewWorker): Promise<Worker> {
  require(user, 'gestionarPersonal')
  const doc = normalizeDoc(data.docNumber ?? '')
  if (!data.firstNames.trim()) throw new BusinessError('validacion', 'Escribe el nombre del trabajador.')
  await assertGroupInCompany(db, data.companyId, data.groupId)
  return db.transaction('rw', [db.workers, db.assignments, db.servicePeriods, db.audit], async () => {
    const docNumber = doc || (await codeWithoutDoc(db))
    const existing = await db.workers.where('docNumber').equals(docNumber).first()
    if (existing) throw new BusinessError('duplicado', `Ya existe un trabajador con el documento ${docNumber}: ${nameOf(existing)}. Si regresa a la mina, usa “Reactivar”.`)
    const w: Worker = { id: uid(), docNumber, firstNames: data.firstNames.trim(), lastNames: (data.lastNames ?? '').trim(), status: 'activo', createdAt: now() }
    await db.workers.add(w)
    await db.servicePeriods.add({ id: uid(), workerId: w.id, start: data.startDate, end: null })
    await db.assignments.add({ id: uid(), workerId: w.id, companyId: data.companyId, groupId: data.groupId, area: data.area?.trim() || undefined, from: data.startDate, to: null, createdAt: now() })
    await audit(db, user, 'crear', 'trabajador', w.id, undefined, { ...w, ...data, docNumber })
    return w
  })
}

async function assertGroupInCompany(db: ComedorDB, companyId: string, groupId: string) {
  const [c, g] = await Promise.all([db.companies.get(companyId), db.groups.get(groupId)])
  if (!c) throw new BusinessError('validacion', 'Selecciona una empresa.')
  if (!g || g.companyId !== companyId) throw new BusinessError('validacion', 'El grupo no pertenece a la empresa seleccionada.')
  if (!c.active || !g.active) throw new BusinessError('validacion', 'La empresa o el grupo están desactivados.')
}

export async function updateWorkerData(db: ComedorDB, user: User, workerId: string, data: Partial<Pick<Worker, 'docNumber' | 'firstNames' | 'lastNames'>>) {
  require(user, 'gestionarPersonal')
  return db.transaction('rw', [db.workers, db.audit], async () => {
    const before = await db.workers.get(workerId)
    if (!before) throw new BusinessError('no-existe', 'Trabajador no encontrado.')
    const patch: Partial<Worker> = {}
    if (data.docNumber !== undefined) {
      // si borran el DNI: conserva su código interno o recibe uno
      const doc = normalizeDoc(data.docNumber) || (before.docNumber.startsWith('SD') ? before.docNumber : await codeWithoutDoc(db))
      const other = await db.workers.where('docNumber').equals(doc).first()
      if (other && other.id !== workerId) throw new BusinessError('duplicado', `El documento ${doc} ya pertenece a ${nameOf(other)}.`)
      patch.docNumber = doc
    }
    if (data.firstNames !== undefined) patch.firstNames = data.firstNames.trim()
    if (data.lastNames !== undefined) patch.lastNames = data.lastNames.trim()
    if (!nameOf({ ...before, ...patch })) throw new BusinessError('validacion', 'Escribe el nombre del trabajador.')
    await db.workers.update(workerId, patch)
    await audit(db, user, 'editar', 'trabajador', workerId, before, { ...before, ...patch })
  })
}

export async function assignmentOn(db: ComedorDB, workerId: string, date: ISODate): Promise<Assignment | undefined> {
  const list = await db.assignments.where('workerId').equals(workerId).toArray()
  return list.filter((a) => inRange(date, a.from, a.to)).sort((a, b) => b.from.localeCompare(a.from))[0]
}

export async function currentAssignment(db: ComedorDB, workerId: string) {
  const list = await db.assignments.where('workerId').equals(workerId).toArray()
  return list.sort((a, b) => b.from.localeCompare(a.from))[0]
}

async function servicePeriodOn(db: ComedorDB, workerId: string, date: ISODate) {
  const list = await db.servicePeriods.where('workerId').equals(workerId).toArray()
  return list.find((p) => inRange(date, p.start, p.end))
}

/** Traslado con fecha efectiva: cierra la asignación anterior el día previo y abre una nueva. */
export async function transferWorker(db: ComedorDB, user: User, workerId: string, data: { date: ISODate; companyId: string; groupId: string; area?: string }) {
  require(user, 'gestionarPersonal')
  await assertGroupInCompany(db, data.companyId, data.groupId)
  return db.transaction('rw', [db.workers, db.assignments, db.audit], async () => {
    const w = await db.workers.get(workerId)
    if (!w || w.status !== 'activo') throw new BusinessError('estado', 'Solo se puede trasladar a un trabajador activo.')
    const cur = await currentAssignment(db, workerId)
    if (!cur) throw new BusinessError('estado', 'El trabajador no tiene asignación vigente.')
    if (cur.to) throw new BusinessError('estado', 'La asignación actual ya está cerrada.')
    if (data.date <= cur.from) throw new BusinessError('fecha', `La fecha del traslado debe ser posterior al ${cur.from}, inicio de la asignación actual.`)
    if (cur.companyId === data.companyId && cur.groupId === data.groupId && (cur.area ?? '') === (data.area?.trim() ?? '')) throw new BusinessError('validacion', 'El trabajador ya pertenece a esa empresa, grupo y área.')
    await db.assignments.update(cur.id, { to: addDays(data.date, -1) })
    const next: Assignment = { id: uid(), workerId, companyId: data.companyId, groupId: data.groupId, area: data.area?.trim() || undefined, from: data.date, to: null, createdAt: now() }
    await db.assignments.add(next)
    await audit(db, user, 'trasladar', 'trabajador', workerId, cur, next)
  })
}

export async function retireWorker(db: ComedorDB, user: User, workerId: string, data: { date: ISODate; reason?: string }) {
  require(user, 'gestionarPersonal')
  return db.transaction('rw', [db.workers, db.assignments, db.servicePeriods, db.consumptions, db.audit], async () => {
    const w = await db.workers.get(workerId)
    if (!w || w.status !== 'activo') throw new BusinessError('estado', 'El trabajador no está activo.')
    const period = (await db.servicePeriods.where('workerId').equals(workerId).toArray()).find((p) => !p.end)
    if (!period) throw new BusinessError('estado', 'No hay un periodo de servicio abierto.')
    if (data.date < period.start) throw new BusinessError('fecha', 'La fecha de retiro es anterior a la fecha de ingreso.')
    const later = await db.consumptions.where('workerId').equals(workerId).filter((c) => c.status === 'vigente' && c.date > data.date).count()
    if (later) throw new BusinessError('fecha', `Hay ${later} consumo(s) registrados después de esa fecha. Anúlalos o usa una fecha posterior.`)
    await db.servicePeriods.update(period.id, { end: data.date, reason: data.reason?.trim() || undefined })
    const cur = await currentAssignment(db, workerId)
    if (cur && !cur.to) await db.assignments.update(cur.id, { to: data.date })
    await db.workers.update(workerId, { status: 'retirado' })
    await audit(db, user, 'registrar retiro', 'trabajador', workerId, { status: w.status }, { status: 'retirado', ...data })
  })
}

export async function reactivateWorker(db: ComedorDB, user: User, workerId: string, data: { date: ISODate; companyId: string; groupId: string; area?: string }) {
  require(user, 'gestionarPersonal')
  await assertGroupInCompany(db, data.companyId, data.groupId)
  return db.transaction('rw', [db.workers, db.assignments, db.servicePeriods, db.audit], async () => {
    const w = await db.workers.get(workerId)
    if (!w || w.status === 'activo') throw new BusinessError('estado', 'El trabajador ya está activo.')
    const periods = await db.servicePeriods.where('workerId').equals(workerId).toArray()
    const lastEnd = periods.map((p) => p.end ?? '').sort().at(-1) ?? ''
    if (data.date <= lastEnd) throw new BusinessError('fecha', `La nueva fecha de ingreso debe ser posterior al último retiro (${lastEnd}).`)
    await db.servicePeriods.add({ id: uid(), workerId, start: data.date, end: null })
    await db.assignments.add({ id: uid(), workerId, companyId: data.companyId, groupId: data.groupId, area: data.area?.trim() || undefined, from: data.date, to: null, createdAt: now() })
    await db.workers.update(workerId, { status: 'activo' })
    await audit(db, user, 'reactivar', 'trabajador', workerId, { status: w.status }, { status: 'activo', ...data })
  })
}

/* ---------------------------------------------------------------- Precios y responsables */

type Scoped = { scope: 'general' | 'empresa' | 'grupo' | 'trabajador'; scopeId?: string | null; from: ISODate; to?: ISODate | null; active: boolean; createdAt: string }

function rank(r: Scoped, companyId: string, groupId: string, workerId?: string): number {
  if (r.scope === 'trabajador') return workerId && r.scopeId === workerId ? 4 : -1
  if (r.scope === 'grupo') return r.scopeId === groupId ? 3 : -1
  if (r.scope === 'empresa') return r.scopeId === companyId ? 2 : -1
  return 1
}

function pick<T extends Scoped>(rules: T[], companyId: string, groupId: string, date: ISODate, extra: (r: T) => number = () => 0, workerId?: string): T | undefined {
  return rules
    .filter((r) => r.active && inRange(date, r.from, r.to) && rank(r, companyId, groupId, workerId) > 0 && extra(r) >= 0)
    .sort((a, b) => rank(b, companyId, groupId, workerId) * 10 + extra(b) - (rank(a, companyId, groupId, workerId) * 10 + extra(a)) || b.from.localeCompare(a.from) || b.createdAt.localeCompare(a.createdAt))[0] as T | undefined
}

export async function priceFor(db: ComedorDB, mealTypeId: string, companyId: string, groupId: string, date: ISODate): Promise<Cents> {
  const rules = await db.priceRules.where('mealTypeId').equals(mealTypeId).toArray()
  const r = pick(rules, companyId, groupId, date)
  if (!r) throw new BusinessError('precio', 'No hay un precio vigente para esta comida en esa fecha.')
  return r.amount
}

/** Nuevo precio desde una fecha: cierra el precio anterior del mismo alcance el día previo. No toca consumos registrados. */
export async function setPrice(db: ComedorDB, user: User, data: { mealTypeId: string; scope: 'general' | 'empresa' | 'grupo'; scopeId?: string | null; amount: Cents; from: ISODate }) {
  require(user, 'precios')
  if (!Number.isInteger(data.amount) || data.amount <= 0) throw new BusinessError('validacion', 'El precio debe ser mayor que cero.')
  return db.transaction('rw', [db.priceRules, db.audit], async () => {
    const same = (await db.priceRules.where('mealTypeId').equals(data.mealTypeId).toArray()).filter((r) => r.active && r.scope === data.scope && (r.scopeId ?? null) === (data.scopeId ?? null))
    for (const r of same) {
      if (r.from >= data.from) throw new BusinessError('fecha', `Ya hay un precio de este alcance desde el ${r.from}. Usa una fecha posterior.`)
      if (!r.to || r.to >= data.from) await db.priceRules.update(r.id, { to: addDays(data.from, -1) })
    }
    const rule = { id: uid(), ...data, scopeId: data.scopeId ?? null, to: null, active: true, createdAt: now() }
    await db.priceRules.add(rule)
    await audit(db, user, 'nuevo precio', 'precio', rule.id, same, rule)
  })
}

export function payerRuleFromList(rules: PayerRule[], mealTypeId: string, companyId: string, groupId: string, date: ISODate, workerId?: string): PayerRule | undefined {
  return pick(rules, companyId, groupId, date, (x) => (x.mealTypeId ? (x.mealTypeId === mealTypeId ? 1 : -1) : 0), workerId)
}

export async function payerRuleFor(db: ComedorDB, mealTypeId: string, companyId: string, groupId: string, date: ISODate, workerId?: string): Promise<PayerRule> {
  const rules = await db.payerRules.toArray()
  const r = payerRuleFromList(rules, mealTypeId, companyId, groupId, date, workerId)
  if (!r) throw new BusinessError('responsable', 'Falta configurar quién paga los consumos de esta empresa (Empresas → Responsable de pago).')
  return r
}

export async function setPayerRule(db: ComedorDB, user: User, data: { scope: 'general' | 'empresa' | 'grupo' | 'trabajador'; scopeId?: string | null; mealTypeId?: string | null; mode: PayerRule['mode']; companyShare?: Cents; from: ISODate }) {
  require(user, 'gestionarEmpresas')
  if (data.mode === 'mixto' && !(Number.isInteger(data.companyShare) && (data.companyShare ?? 0) > 0)) throw new BusinessError('validacion', 'En el pago mixto indica cuánto paga la empresa por cada comida.')
  await db.transaction('rw', [db.payerRules, db.audit], async () => {
    const same = (await db.payerRules.toArray()).filter((r) => r.active && r.scope === data.scope && (r.scopeId ?? null) === (data.scopeId ?? null) && (r.mealTypeId ?? null) === (data.mealTypeId ?? null))
    for (const r of same) {
      if (r.from > data.from) throw new BusinessError('fecha', `Ya hay una regla desde el ${r.from}. Usa una fecha igual o posterior.`)
      if (r.from === data.from) await db.payerRules.update(r.id, { active: false })
      else if (!r.to || r.to >= data.from) await db.payerRules.update(r.id, { to: addDays(data.from, -1) })
    }
    const rule: PayerRule = { id: uid(), scope: data.scope, scopeId: data.scopeId ?? null, mealTypeId: data.mealTypeId ?? null, mode: data.mode, companyShare: data.mode === 'mixto' ? data.companyShare : undefined, from: data.from, to: null, active: true, createdAt: now() }
    await db.payerRules.add(rule)
    await audit(db, user, 'regla de pago', 'responsable', rule.id, same, rule)
  })
  await recomputeCharges(db, data.from)
}

/** Quita la regla propia de un trabajador o grupo: vuelve a regir la de su grupo o la general. */
export async function clearPayerRule(db: ComedorDB, user: User, scope: 'grupo' | 'trabajador' | 'empresa', scopeId: string) {
  require(user, 'gestionarEmpresas')
  await db.transaction('rw', [db.payerRules, db.audit], async () => {
    const same = (await db.payerRules.toArray()).filter((r) => r.active && r.scope === scope && r.scopeId === scopeId)
    for (const r of same) await db.payerRules.update(r.id, { active: false })
    await audit(db, user, 'quitar regla de pago', 'responsable', scopeId, same, undefined)
  })
  await recomputeCharges(db)
}

/**
 * Vuelve a repartir los cargos de los consumos desde una fecha según las reglas de pago vigentes.
 * No toca los consumos de periodos ya liquidados (cerrados) ni los que ya están bien repartidos:
 * así solo se envían a los otros equipos los que de verdad cambian.
 */
export async function recomputeCharges(db: ComedorDB, from: ISODate = '0000-01-01'): Promise<number> {
  return db.transaction('rw', [db.consumptions, db.charges, db.payerRules, db.settlements], async () => {
    const rules = await db.payerRules.toArray()
    const closed = (await db.settlements.where('status').equals('aprobada').toArray())
    const cons = (await db.consumptions.where('date').aboveOrEqual(from).toArray()).filter((c) => c.status === 'vigente')
    const ids: string[] = []
    const old: string[] = []
    const fresh: Charge[] = []
    const current = new Map<string, Charge[]>()
    for (const x of await db.charges.where('date').aboveOrEqual(from).toArray()) current.set(x.consumptionId, [...(current.get(x.consumptionId) ?? []), x])
    const sign = (xs: Charge[]) => xs.map((x) => `${x.payerType}|${x.payerId}|${x.amount}|${x.status}`).sort().join(';')
    for (const c of cons) {
      const locked = closed.some((s) => inRange(c.date, s.from, s.to) && (s.scopeType === 'todo' || (s.scopeType === 'empresa' && s.scopeId === c.companyId) || (s.scopeType === 'grupo' && s.scopeId === c.groupId) || (s.scopeType === 'trabajador' && s.scopeId === c.workerId)))
      if (locked) continue
      const r = payerRuleFromList(rules, c.mealTypeId, c.companyId, c.groupId, c.date, c.workerId)
      if (!r) continue
      const before = current.get(c.id) ?? []
      const after = splitCharges(r, c)
      if (sign(before) === sign(after)) continue
      ids.push(c.id)
      old.push(...before.map((x) => x.id))
      fresh.push(...after)
    }
    await db.charges.bulkDelete(old)
    await db.charges.bulkAdd(fresh)
    return ids.length
  })
}

/** Divide el importe de un consumo en cargos. La suma de cargos es siempre igual al importe. */
export function splitCharges(rule: PayerRule, c: Pick<Consumption, 'id' | 'date' | 'qty' | 'total' | 'workerId' | 'groupId' | 'companyId'>): Charge[] {
  const base = { consumptionId: c.id, date: c.date, status: 'vigente' as const }
  const to = (payerType: PayerType, amount: Cents): Charge => ({ id: uid(), ...base, payerType, payerId: payerType === 'trabajador' ? c.workerId : payerType === 'grupo' ? c.groupId : c.companyId, amount })
  if (rule.mode !== 'mixto') return [to(rule.mode, c.total)]
  const company = Math.min(c.total, (rule.companyShare ?? 0) * c.qty)
  const worker = c.total - company
  return [company > 0 ? to('empresa', company) : null, worker > 0 ? to('trabajador', worker) : null].filter((x): x is Charge => !!x)
}

/* ---------------------------------------------------------------- Cierres */

async function lockingSettlement(db: ComedorDB, date: ISODate, scope: { workerId: string; groupId: string; companyId: string }) {
  const list = await db.settlements.where('status').equals('aprobada').toArray()
  return list.find(
    (s) =>
      inRange(date, s.from, s.to) &&
      (s.scopeType === 'todo' || (s.scopeType === 'empresa' && s.scopeId === scope.companyId) || (s.scopeType === 'grupo' && s.scopeId === scope.groupId) || (s.scopeType === 'trabajador' && s.scopeId === scope.workerId)),
  )
}

/* ---------------------------------------------------------------- Consumos */

export interface NewConsumption {
  id?: string
  workerId: string
  date: ISODate
  mealTypeId: string
  qty?: number
  overrideReason?: string
}

export async function registerConsumption(db: ComedorDB, user: User, data: NewConsumption): Promise<Consumption> {
  require(user, 'registrarConsumo')
  const qty = data.qty ?? 1
  if (!Number.isInteger(qty) || qty < 1) throw new BusinessError('validacion', 'La cantidad debe ser un número entero mayor que cero.')
  return db.transaction('rw', [db.workers, db.assignments, db.servicePeriods, db.mealTypes, db.priceRules, db.payerRules, db.consumptions, db.charges, db.settlements, db.audit], async () => {
    if (data.id && (await db.consumptions.get(data.id))) return (await db.consumptions.get(data.id))! // idempotente
    const w = await db.workers.get(data.workerId)
    if (!w) throw new BusinessError('no-existe', 'Trabajador no encontrado.')
    if (!(await servicePeriodOn(db, w.id, data.date))) throw new BusinessError('retirado', `${w.firstNames} ${w.lastNames} no está en servicio el ${formatDate(data.date)} (retirado o sin ingreso registrado).`)
    const a = await assignmentOn(db, w.id, data.date)
    if (!a) throw new BusinessError('asignacion', 'El trabajador no tiene empresa y grupo asignados en esa fecha.')
    const meal = await db.mealTypes.get(data.mealTypeId)
    if (!meal || !meal.active) throw new BusinessError('validacion', 'Tipo de comida no válido.')
    if (await lockingSettlement(db, data.date, { workerId: w.id, groupId: a.groupId, companyId: a.companyId })) throw new BusinessError('cerrado', 'Ese periodo ya fue liquidado y está cerrado. Se necesita una reapertura autorizada.')
    const same = await db.consumptions.where('[workerId+date]').equals([w.id, data.date]).filter((c) => c.status === 'vigente' && c.mealTypeId === meal.id).toArray()
    const already = same.reduce((s, c) => s + c.qty, 0)
    if (already + qty > meal.maxPerDay) {
      if (!data.overrideReason?.trim()) throw new BusinessError('duplicado', `${w.firstNames} ${w.lastNames} ya tiene ${already} ${meal.name.toLowerCase()} registrado(s) el ${formatDate(data.date)}. Máximo por día: ${meal.maxPerDay}.`)
      require(user, 'forzarDuplicado')
    }
    const unitPrice = await priceFor(db, meal.id, a.companyId, a.groupId, data.date)
    const rule = await payerRuleFor(db, meal.id, a.companyId, a.groupId, data.date, data.workerId)
    const c: Consumption = { id: data.id ?? uid(), date: data.date, createdAt: now(), workerId: w.id, companyId: a.companyId, groupId: a.groupId, area: a.area, mealTypeId: meal.id, qty, unitPrice, total: unitPrice * qty, status: 'vigente', createdBy: user.id }
    await db.consumptions.add(c)
    await db.charges.bulkAdd(splitCharges(rule, c))
    await audit(db, user, data.overrideReason ? 'registrar (excede máximo)' : 'registrar', 'consumo', c.id, undefined, { ...c, overrideReason: data.overrideReason })
    return c
  })
}

export async function voidConsumption(db: ComedorDB, user: User, id: string, reason: string) {
  require(user, 'anularConsumo')
  if (!reason.trim()) throw new BusinessError('validacion', 'Indica el motivo de la anulación.')
  return db.transaction('rw', [db.consumptions, db.charges, db.settlements, db.audit], async () => {
    const c = await db.consumptions.get(id)
    if (!c || c.status !== 'vigente') throw new BusinessError('estado', 'El consumo no existe o ya fue anulado.')
    if (await lockingSettlement(db, c.date, c)) throw new BusinessError('cerrado', 'Ese periodo ya fue liquidado y está cerrado.')
    await db.consumptions.update(id, { status: 'anulado', voidReason: reason.trim(), voidedBy: user.id })
    await db.charges.where('consumptionId').equals(id).modify({ status: 'anulado' })
    await audit(db, user, 'anular', 'consumo', id, c, { status: 'anulado', reason })
  })
}

/* ---------------------------------------------------------------- Pagos */

export interface NewPayment {
  date: ISODate
  amount: Cents
  method: string
  reference?: string
  paidBy: string
  accountType: PayerType
  accountId: string
  settlementId?: string | null
  note?: string
}

export async function registerPayment(db: ComedorDB, user: User, data: NewPayment): Promise<Payment> {
  require(user, 'pagos')
  if (!Number.isInteger(data.amount) || data.amount <= 0) throw new BusinessError('validacion', 'El importe debe ser mayor que cero.')
  if (!data.paidBy.trim()) throw new BusinessError('validacion', 'Indica quién realizó el pago.')
  const reference = data.reference?.trim() || undefined
  return db.transaction('rw', [db.payments, db.audit], async () => {
    if (reference) {
      const dup = await db.payments.where('[method+reference]').equals([data.method, reference]).first()
      if (dup) throw new BusinessError('duplicado', `Ya existe un pago con ${data.method} y número de operación ${reference} (registrado el ${dup.date}).`)
    }
    const p: Payment = { id: uid(), ...data, reference, paidBy: data.paidBy.trim(), status: 'vigente', createdBy: user.id, createdAt: now() }
    await db.payments.add(p)
    await audit(db, user, 'registrar', 'pago', p.id, undefined, p)
    return p
  })
}

export async function voidPayment(db: ComedorDB, user: User, id: string, reason: string) {
  require(user, 'pagos')
  if (!reason.trim()) throw new BusinessError('validacion', 'Indica el motivo de la anulación.')
  return db.transaction('rw', [db.payments, db.audit], async () => {
    const p = await db.payments.get(id)
    if (!p || p.status !== 'vigente') throw new BusinessError('estado', 'El pago no existe o ya fue anulado.')
    // Se libera el número de operación conservando el original en el motivo, para que la evidencia quede.
    await db.payments.update(id, { status: 'anulado', voidReason: `${reason.trim()} (operación ${p.reference ?? '—'})`, reference: p.reference ? `${p.reference}#anulado-${p.id.slice(0, 8)}` : undefined })
    await audit(db, user, 'anular', 'pago', id, p, { status: 'anulado', reason })
  })
}

/* ---------------------------------------------------------------- Cuentas */

export interface AccountView {
  /** Consumos de la vista (quién consumió), en el periodo. */
  consumptions: Consumption[]
  byMeal: Record<string, { qty: number; amount: Cents }>
  qty: number
  consumed: Cents
  /** Cargos dirigidos a esta cuenta como responsable de pago, en el periodo. */
  charged: Cents
  paid: Cents
  /** Saldo acumulado de la cuenta hasta `to` (todo lo cargado menos todo lo pagado). */
  balance: Cents
  /** Para grupos y empresas: lo que deben sus trabajadores como responsables individuales, en el periodo. */
  workersCharged: Cents
  payments: Payment[]
}

export async function accountView(db: ComedorDB, type: PayerType | 'todo', id: string | null, from: ISODate = '0000-01-01', to: ISODate = '9999-12-31'): Promise<AccountView> {
  const field = type === 'trabajador' ? 'workerId' : type === 'grupo' ? 'groupId' : 'companyId'
  const all = type === 'todo' ? await db.consumptions.toArray() : await db.consumptions.where(field).equals(id!).toArray()
  const consumptions = all.filter((c) => c.status === 'vigente' && c.date >= from && c.date <= to).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
  const byMeal: AccountView['byMeal'] = {}
  for (const c of consumptions) {
    byMeal[c.mealTypeId] ??= { qty: 0, amount: 0 }
    byMeal[c.mealTypeId].qty += c.qty
    byMeal[c.mealTypeId].amount += c.total
  }
  const charges = type === 'todo' ? await db.charges.toArray() : await db.charges.where('[payerType+payerId]').equals([type, id!]).toArray()
  const live = charges.filter((c) => c.status === 'vigente')
  const pays = (type === 'todo' ? await db.payments.toArray() : await db.payments.where('[accountType+accountId]').equals([type, id!]).toArray()).filter((p) => p.status === 'vigente')
  const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0)
  let workersCharged = 0
  if (type === 'grupo' || type === 'empresa') {
    const ids = new Set(consumptions.map((c) => c.id))
    const wc = await db.charges.where('consumptionId').anyOf([...ids]).toArray()
    workersCharged = sum(wc.filter((c) => c.status === 'vigente' && c.payerType === 'trabajador'), (c) => c.amount)
  }
  return {
    consumptions,
    byMeal,
    qty: sum(consumptions, (c) => c.qty),
    consumed: sum(consumptions, (c) => c.total),
    charged: sum(live.filter((c) => c.date >= from && c.date <= to), (c) => c.amount),
    paid: sum(pays.filter((p) => p.date >= from && p.date <= to), (p) => p.amount),
    balance: sum(live.filter((c) => c.date <= to), (c) => c.amount) - sum(pays.filter((p) => p.date <= to), (p) => p.amount),
    workersCharged,
    payments: pays.filter((p) => p.date >= from && p.date <= to).sort((a, b) => b.date.localeCompare(a.date)),
  }
}

export async function computeSettlement(db: ComedorDB, scopeType: Settlement['scopeType'], scopeId: string | null, from: ISODate, to: ISODate): Promise<SettlementTotals> {
  const v = await accountView(db, scopeType, scopeId, from, to)
  return { byMeal: v.byMeal, qty: v.qty, consumed: v.consumed, charged: v.charged, paid: v.paid, balance: v.balance }
}

export async function approveSettlement(db: ComedorDB, user: User, data: { scopeType: Settlement['scopeType']; scopeId: string | null; from: ISODate; to: ISODate }) {
  require(user, 'liquidar')
  if (data.from > data.to) throw new BusinessError('fecha', 'La fecha inicial es posterior a la final.')
  return db.transaction('rw', [db.settlements, db.consumptions, db.charges, db.payments, db.audit], async () => {
    const overlapping = (await db.settlements.where('status').equals('aprobada').toArray()).find(
      (s) => s.scopeType === data.scopeType && (s.scopeId ?? null) === data.scopeId && s.from <= data.to && data.from <= s.to,
    )
    if (overlapping) throw new BusinessError('duplicado', `Ya existe la liquidación N.º ${overlapping.number} aprobada para ese alcance (${overlapping.from} a ${overlapping.to}).`)
    const totals = await computeSettlement(db, data.scopeType, data.scopeId, data.from, data.to)
    const last = await db.settlements.orderBy('number').last()
    const s: Settlement = { id: uid(), number: (last?.number ?? 0) + 1, ...data, totals, status: 'aprobada', approvedBy: user.id, createdAt: now() }
    await db.settlements.add(s)
    await audit(db, user, 'aprobar', 'liquidación', s.id, undefined, s)
    return s
  })
}

export async function reopenSettlement(db: ComedorDB, user: User, id: string, reason: string) {
  require(user, 'reabrir')
  if (!reason.trim()) throw new BusinessError('validacion', 'Indica el motivo de la reapertura.')
  return db.transaction('rw', [db.settlements, db.audit], async () => {
    const s = await db.settlements.get(id)
    if (!s || s.status !== 'aprobada') throw new BusinessError('estado', 'La liquidación no está aprobada.')
    await db.settlements.update(id, { status: 'reabierta', reopenReason: reason.trim() })
    await audit(db, user, 'reabrir', 'liquidación', id, s, { status: 'reabierta', reason })
  })
}

/* ---------------------------------------------------------------- Copia de seguridad */

const TABLES = ['companies', 'groups', 'workers', 'assignments', 'servicePeriods', 'mealTypes', 'priceRules', 'payerRules', 'consumptions', 'charges', 'payments', 'settlements', 'users', 'audit', 'settings', 'marks'] as const

export async function exportBackup(db: ComedorDB) {
  const data: Record<string, unknown[]> = {}
  for (const t of TABLES) data[t] = await db.table(t).toArray()
  return { app: 'comedor-fortuna', version: 1, exportedAt: now(), data }
}

export async function importBackup(db: ComedorDB, user: User, backup: { app?: string; version?: number; data?: Record<string, unknown[]> }) {
  require(user, 'respaldo')
  if (backup.app !== 'comedor-fortuna' || backup.version !== 1 || !backup.data) throw new BusinessError('validacion', 'El archivo no es una copia de seguridad válida de Comedor Fortuna.')
  await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
    for (const t of TABLES) {
      await db.table(t).clear()
      await db.table(t).bulkAdd(backup.data![t] ?? [])
    }
  })
  await db.audit.add({ at: now(), userId: user.id, action: 'restaurar copia', entity: 'sistema', entityId: '-' })
}

/* ---------------------------------------------------------------- Empresas y grupos */


export async function saveCompany(db: ComedorDB, user: User, data: Omit<Company, 'id' | 'createdAt' | 'active'> & { id?: string; active?: boolean }) {
  require(user, 'gestionarEmpresas')
  const name = data.name.trim()
  if (!name) throw new BusinessError('validacion', 'El nombre de la empresa es obligatorio.')
  const ruc = data.ruc?.trim() || undefined
  if (ruc && !/^\d{11}$/.test(ruc)) throw new BusinessError('validacion', 'El RUC debe tener 11 dígitos.')
  return db.transaction('rw', [db.companies, db.audit], async () => {
    const all = await db.companies.toArray()
    const dup = all.find((c) => c.id !== data.id && (c.name.toLowerCase() === name.toLowerCase() || (ruc && c.ruc === ruc)))
    if (dup) throw new BusinessError('duplicado', `Ya existe la empresa ${dup.name}.`)
    if (data.id) {
      const before = await db.companies.get(data.id)
      if (!before) throw new BusinessError('no-existe', 'Empresa no encontrada.')
      const after = { ...before, ...data, name, ruc, active: data.active ?? before.active }
      await db.companies.put(after)
      await audit(db, user, 'editar', 'empresa', data.id, before, after)
      return after
    }
    const c: Company = { ...data, id: uid(), name, ruc, active: true, createdAt: now() }
    await db.companies.add(c)
    await audit(db, user, 'crear', 'empresa', c.id, undefined, c)
    return c
  })
}

export async function saveGroup(db: ComedorDB, user: User, data: { id?: string; companyId: string; name: string; responsible?: string; active?: boolean }) {
  require(user, 'gestionarEmpresas')
  const name = data.name.trim()
  if (!name) throw new BusinessError('validacion', 'El nombre del grupo es obligatorio.')
  return db.transaction('rw', [db.groups, db.companies, db.audit], async () => {
    if (!(await db.companies.get(data.companyId))) throw new BusinessError('validacion', 'Selecciona una empresa.')
    const dup = (await db.groups.where('companyId').equals(data.companyId).toArray()).find((g) => g.id !== data.id && g.name.toLowerCase() === name.toLowerCase())
    if (dup) throw new BusinessError('duplicado', `La empresa ya tiene un grupo llamado ${dup.name}.`)
    if (data.id) {
      const before = await db.groups.get(data.id)
      if (!before) throw new BusinessError('no-existe', 'Grupo no encontrado.')
      if (before.companyId !== data.companyId) throw new BusinessError('validacion', 'Un grupo no puede cambiar de empresa; crea uno nuevo y traslada a los trabajadores.')
      const after = { ...before, name, responsible: data.responsible?.trim() || undefined, active: data.active ?? before.active }
      await db.groups.put(after)
      await audit(db, user, 'editar', 'grupo', data.id, before, after)
      return after
    }
    const g: Group = { id: uid(), companyId: data.companyId, name, responsible: data.responsible?.trim() || undefined, active: true, createdAt: now() }
    await db.groups.add(g)
    await audit(db, user, 'crear', 'grupo', g.id, undefined, g)
    return g
  })
}

/** Deshacer: quien registró puede anular su propio consumo durante el primer minuto. */
export async function undoConsumption(db: ComedorDB, user: User, id: string) {
  return db.transaction('rw', [db.consumptions, db.charges, db.audit], async () => {
    const c = await db.consumptions.get(id)
    if (!c || c.status !== 'vigente') throw new BusinessError('estado', 'El consumo ya no está vigente.')
    if (c.createdBy !== user.id || Date.now() - new Date(c.createdAt).getTime() > 60_000) throw new BusinessError('permiso', 'Ya pasó el tiempo para deshacer. Pide a un supervisor que lo anule.')
    await db.consumptions.update(id, { status: 'anulado', voidReason: 'Deshecho al registrar', voidedBy: user.id })
    await db.charges.where('consumptionId').equals(id).modify({ status: 'anulado' })
    await audit(db, user, 'deshacer', 'consumo', id, c, { status: 'anulado' })
  })
}

/* ---------------------------------------------------------------- Marcas de asistencia */

export const MARK_CODES: Record<string, string> = { DL: 'Día libre', DM: 'Descanso médico', V: 'Vacaciones', DV: 'DV', X: 'No asistió' }

/** Pone o quita (code = null) una marca del día. Una marca no genera importes. */
export async function setMark(db: ComedorDB, user: User, workerId: string, date: ISODate, code: string | null) {
  require(user, 'registrarConsumo')
  if (code && !MARK_CODES[code]) throw new BusinessError('validacion', 'Marca no válida.')
  if (date > today()) throw new BusinessError('fecha', 'No se pueden marcar días futuros.')
  return db.transaction('rw', [db.marks, db.consumptions, db.audit], async () => {
    const before = await db.marks.where('[workerId+date]').equals([workerId, date]).first()
    if (code) {
      const meals = await db.consumptions.where('[workerId+date]').equals([workerId, date]).filter((c) => c.status === 'vigente').count()
      if (meals) throw new BusinessError('validacion', `Ese día ya tiene ${meals} comida(s) registradas. Anúlalas antes de marcar ${MARK_CODES[code].toLowerCase()}.`)
    }
    if (before) await db.marks.delete(before.id)
    if (code) await db.marks.add({ id: uid(), workerId, date, code, createdBy: user.id, createdAt: now() })
    await audit(db, user, code ? `marcar ${code}` : 'quitar marca', 'trabajador', workerId, before, code ? { date, code } : undefined)
  })
}

/** Empezar de cero: borra comidas, marcas, deudas, pagos y liquidaciones. Conserva personal, grupos, reglas y precios. */
export async function resetRecords(db: ComedorDB, user: User) {
  require(user, 'respaldo')
  const counts = { consumos: await db.consumptions.count(), pagos: await db.payments.count(), liquidaciones: await db.settlements.count(), marcas: await db.marks.count() }
  await db.transaction('rw', [db.consumptions, db.charges, db.payments, db.settlements, db.marks, db.settings, db.audit], async () => {
    await db.consumptions.clear()
    await db.charges.clear()
    await db.payments.clear()
    await db.settlements.clear()
    await db.marks.clear()
    await db.settings.delete('excelImport')
    await db.settings.put({ key: 'resetAt', value: now() })
    await audit(db, user, 'empezar de cero', 'sistema', '-', counts, undefined)
  })
  return counts
}

/**
 * Precio de las comidas, simple: un mismo precio para desayuno, almuerzo y cena desde una fecha.
 * Reemplaza los precios generales que empezaban ese día o después, y vuelve a calcular
 * las comidas ya marcadas desde esa fecha, salvo las de periodos ya liquidados.
 */
export async function setMealPrice(db: ComedorDB, user: User, data: { amount: Cents; from: ISODate }): Promise<{ repriced: number; locked: number }> {
  require(user, 'precios')
  if (!Number.isInteger(data.amount) || data.amount <= 0) throw new BusinessError('validacion', 'El precio debe ser mayor que cero.')
  let repriced = 0
  let locked = 0
  await db.transaction('rw', [db.priceRules, db.mealTypes, db.consumptions, db.settlements, db.audit], async () => {
    const meals = (await db.mealTypes.toArray()).filter((m) => m.active)
    const before = await db.priceRules.toArray()
    for (const m of meals) {
      const same = before.filter((r) => r.active && r.mealTypeId === m.id && r.scope === 'general')
      for (const r of same) {
        if (r.from >= data.from) await db.priceRules.update(r.id, { active: false })
        else if (!r.to || r.to >= data.from) await db.priceRules.update(r.id, { to: addDays(data.from, -1) })
      }
      await db.priceRules.add({ id: uid(), mealTypeId: m.id, scope: 'general', scopeId: null, amount: data.amount, from: data.from, to: null, active: true, createdAt: now() })
    }
    const rules = (await db.priceRules.toArray()).filter((r) => r.active)
    const closed = await db.settlements.where('status').equals('aprobada').toArray()
    const cons = (await db.consumptions.where('date').aboveOrEqual(data.from).toArray()).filter((c) => c.status === 'vigente')
    for (const c of cons) {
      const isLocked = closed.some((s) => inRange(c.date, s.from, s.to) && (s.scopeType === 'todo' || (s.scopeType === 'empresa' && s.scopeId === c.companyId) || (s.scopeType === 'grupo' && s.scopeId === c.groupId) || (s.scopeType === 'trabajador' && s.scopeId === c.workerId)))
      if (isLocked) { locked++; continue }
      const r = pick(rules.filter((x) => x.mealTypeId === c.mealTypeId), c.companyId, c.groupId, c.date)
      if (!r || r.amount === c.unitPrice) continue
      await db.consumptions.update(c.id, { unitPrice: r.amount, total: r.amount * c.qty })
      repriced++
    }
    await audit(db, user, 'cambiar precio de las comidas', 'precio', '-', undefined, { ...data, repriced, locked })
  })
  if (repriced) await recomputeCharges(db, data.from)
  return { repriced, locked }
}

/** Precio general vigente de una comida en una fecha (para mostrarlo en pantalla). */
export function generalPriceOn(rules: PriceRule[], mealTypeId: string, date: ISODate): PriceRule | undefined {
  return rules.filter((r) => r.active && r.scope === 'general' && r.mealTypeId === mealTypeId && r.from <= date && (!r.to || r.to >= date)).sort((a, b) => b.from.localeCompare(a.from))[0]
}

/* ---------------------------------------------------------------- Tabla de cobros */

export interface CobroKey { workerId: string; groupId: string; from: ISODate; to: ISODate }
/** Un cobro marcado cuenta para el periodo que se mira si cae dentro de él (p. ej. dos cobros de 14 días dentro de un mes). */
export const cobroInside = (a: CobroKey, b?: CobroKey) => !!b && a.workerId === b.workerId && a.groupId === b.groupId && b.from >= a.from && b.to <= a.to

interface Owed { key: CobroKey; type: PayerType; id: string; amount: Cents }

/** Lo que falta pagar de cada persona, separado por la cuenta que responde (la mina, la contrata o ella misma). */
async function owedCobros(db: ComedorDB, keys: CobroKey[]): Promise<Owed[]> {
  if (!keys.length) return []
  const from = keys.reduce((m, k) => (k.from < m ? k.from : m), keys[0].from)
  const to = keys.reduce((m, k) => (k.to > m ? k.to : m), keys[0].to)
  const cons = new Map((await db.consumptions.where('date').between(from, to, true, true).toArray()).filter((c) => c.status === 'vigente').map((c) => [c.id, c]))
  const charges = (await db.charges.where('date').between(from, to, true, true).toArray()).filter((x) => x.status === 'vigente')
  const prev = (await db.payments.toArray()).filter((p) => p.status === 'vigente' && p.cobro)
  const out: Owed[] = []
  for (const k of keys) {
    const owed = new Map<string, Owed>()
    for (const x of charges) {
      const c = cons.get(x.consumptionId)
      if (!c || c.workerId !== k.workerId || c.groupId !== k.groupId || x.date < k.from || x.date > k.to) continue
      const key = `${x.payerType}:${x.payerId}`
      const e = owed.get(key) ?? { key: k, type: x.payerType, id: x.payerId, amount: 0 }
      e.amount += x.amount
      owed.set(key, e)
    }
    for (const o of owed.values()) {
      const already = prev.filter((p) => cobroInside(k, p.cobro) && p.accountType === o.type && p.accountId === o.id).reduce((t, p) => t + p.amount, 0)
      if (o.amount > already) out.push({ ...o, amount: o.amount - already })
    }
  }
  return out
}

/** Cuánto falta cobrar en total: lo mismo que registraría markCobros. */
export async function pendingCobros(db: ComedorDB, keys: CobroKey[]): Promise<Cents> {
  return (await owedCobros(db, keys)).reduce((t, o) => t + o.amount, 0)
}

export const COBRO_METHODS = ['Efectivo', 'Yape', 'BCP'] as const
export type CobroMethod = (typeof COBRO_METHODS)[number]
/** Con qué se pagó: todo en un medio, o una parte en cada uno (juntas deben dar lo que falta). */
export type CobroHow = CobroMethod | Partial<Record<CobroMethod, Cents>>

/**
 * Marca como pagada la comida de varias personas (cada una en su grupo) en un periodo.
 * Registra pagos reales a la cuenta que corresponde (la mina, la contrata o la persona) por lo que falta,
 * uno por cada medio usado.
 */
export async function markCobros(db: ComedorDB, user: User, keys: CobroKey[], paidBy: (k: CobroKey, type: PayerType) => string, how: CobroHow = 'Efectivo'): Promise<Cents> {
  require(user, 'pagos')
  if (!keys.length) return 0
  let added = 0
  await db.transaction('rw', [db.consumptions, db.charges, db.payments, db.audit], async () => {
    const owed = await owedCobros(db, keys)
    added = owed.reduce((t, o) => t + o.amount, 0)
    const left = COBRO_METHODS.map((method) => ({ method, amount: typeof how === 'string' ? (how === method ? added : 0) : (how[method] ?? 0) }))
    if (left.some((m) => !Number.isInteger(m.amount) || m.amount < 0)) throw new BusinessError('validacion', 'Revisa los montos: hay uno que no es válido.')
    if (left.reduce((t, m) => t + m.amount, 0) !== added) throw new BusinessError('validacion', 'Los montos no suman lo que falta pagar. Revísalos y vuelve a intentar.')
    const fresh: Payment[] = []
    for (const o of owed) {
      // se reparte medio por medio: cuando uno se acaba, sigue el siguiente
      let need = o.amount
      for (const m of left) {
        const amount = Math.min(m.amount, need)
        if (amount <= 0) continue
        m.amount -= amount
        need -= amount
        fresh.push({ id: uid(), date: today(), amount, method: m.method, paidBy: paidBy(o.key, o.type), accountType: o.type, accountId: o.id, note: `Cobro del ${o.key.from} al ${o.key.to}`, cobro: { ...o.key }, status: 'vigente', createdBy: user.id, createdAt: now() })
      }
    }
    await db.payments.bulkAdd(fresh)
    await audit(db, user, 'marcar pagado', 'pago', '-', undefined, { personas: keys.length, pagos: fresh.length, importe: added, medio: how })
  })
  return added
}

/** Quita la marca de pagado: anula los pagos que se registraron al marcarla. */
export async function unmarkCobros(db: ComedorDB, user: User, keys: CobroKey[]): Promise<number> {
  require(user, 'pagos')
  let n = 0
  await db.transaction('rw', [db.payments, db.audit], async () => {
    const list = (await db.payments.toArray()).filter((p) => p.status === 'vigente' && keys.some((k) => cobroInside(k, p.cobro)))
    for (const p of list) await db.payments.update(p.id, { status: 'anulado', voidReason: 'Desmarcado en la tabla de cobros' })
    n = list.length
    await audit(db, user, 'quitar pagado', 'pago', '-', undefined, { personas: keys.length, pagos: n })
  })
  return n
}

/* ---------------------------------------------------------------- Platos extras */

export const EXTRA_MEAL = { id: 'extra', name: 'Plato extra', order: 9, startHour: 0, endHour: 24, maxPerDay: 999, active: false }
export const EXTRAS_GROUP = 'Platos extras'

/** Cada sector tiene un grupo "Platos extras" con una cuenta interna; su "¿Quién paga?" se cambia en Grupos. */
export async function ensureExtras(db: ComedorDB, companyId: string): Promise<{ groupId: string; workerId: string }> {
  return db.transaction('rw', [db.mealTypes, db.groups, db.workers, db.assignments], async () => {
    if (!(await db.mealTypes.get(EXTRA_MEAL.id))) await db.mealTypes.add(EXTRA_MEAL)
    let g = (await db.groups.where('companyId').equals(companyId).toArray()).find((x) => x.name === EXTRAS_GROUP)
    if (!g) {
      g = { id: uid(), companyId, name: EXTRAS_GROUP, active: true, createdAt: now() } as Group
      await db.groups.add(g)
    }
    const asg = await db.assignments.where('groupId').equals(g.id).toArray()
    let w = asg.length ? await db.workers.get(asg[0].workerId) : undefined
    if (!w) {
      w = { id: uid(), docNumber: `EXTRAS-${companyId.slice(0, 6)}`, firstNames: 'Platos extras', lastNames: '', status: 'activo', kind: 'extras', createdAt: now() }
      await db.workers.add(w)
      await db.assignments.add({ id: uid(), workerId: w.id, companyId, groupId: g.id, from: '2000-01-01', to: null, createdAt: now() } as Assignment)
    }
    return { groupId: g.id, workerId: w.id }
  })
}

export async function registerExtra(db: ComedorDB, user: User, data: { companyId: string; date: ISODate; dish: string; qty: number; unitPrice: Cents; forWhom?: string }): Promise<Consumption> {
  require(user, 'registrarConsumo')
  if (!data.dish.trim()) throw new BusinessError('validacion', 'Escribe qué plato fue.')
  if (!Number.isInteger(data.qty) || data.qty < 1) throw new BusinessError('validacion', 'La cantidad debe ser un número entero mayor que cero.')
  if (!Number.isInteger(data.unitPrice) || data.unitPrice <= 0) throw new BusinessError('validacion', 'Escribe el precio por plato.')
  const { groupId, workerId } = await ensureExtras(db, data.companyId)
  return db.transaction('rw', [db.payerRules, db.consumptions, db.charges, db.settlements, db.audit], async () => {
    if (await lockingSettlement(db, data.date, { workerId, groupId, companyId: data.companyId })) throw new BusinessError('cerrado', 'Ese periodo ya fue liquidado y está cerrado.')
    const rule = await payerRuleFor(db, EXTRA_MEAL.id, data.companyId, groupId, data.date, workerId)
    const c: Consumption = { id: uid(), date: data.date, createdAt: now(), workerId, companyId: data.companyId, groupId, mealTypeId: EXTRA_MEAL.id, qty: data.qty, unitPrice: data.unitPrice, total: data.unitPrice * data.qty, dish: data.dish.trim(), forWhom: data.forWhom?.trim() || undefined, status: 'vigente', createdBy: user.id }
    await db.consumptions.add(c)
    await db.charges.bulkAdd(splitCharges(rule, c))
    await audit(db, user, 'registrar plato extra', 'consumo', c.id, undefined, c)
    return c
  })
}

/* ---------------------------------------------------------------- Deuda por campaña */

export interface CampaignDebt { from: ISODate; to: ISODate; charged: Cents; paid: Cents; balance: Cents }
export interface AccountCampaigns { type: PayerType; id: string; campaigns: CampaignDebt[]; charged: Cents; paid: Cents; balance: Cents }

/**
 * Separa la deuda de cada cuenta por campaña de 14 días.
 * Un pago marcado en Cobrar va a su campaña; los demás pagos van a la campaña más antigua con deuda.
 * Lo que sobra queda como saldo a favor en la última campaña. La suma da siempre el saldo total.
 */
export function debtByCampaign(charges: Charge[], payments: Payment[], anchor: ISODate): AccountCampaigns[] {
  const acc = new Map<string, { type: PayerType; id: string; camps: Map<ISODate, CampaignDebt>; loose: Payment[] }>()
  const get = (type: PayerType, id: string) => {
    const k = `${type}:${id}`
    let a = acc.get(k)
    if (!a) acc.set(k, (a = { type, id, camps: new Map(), loose: [] }))
    return a
  }
  const camp = (a: ReturnType<typeof get>, date: ISODate) => {
    const p = fortnight14(date, anchor)
    let c = a.camps.get(p.from)
    if (!c) a.camps.set(p.from, (c = { from: p.from, to: p.to, charged: 0, paid: 0, balance: 0 }))
    return c
  }
  for (const c of charges) if (c.status === 'vigente') camp(get(c.payerType, c.payerId), c.date).charged += c.amount
  for (const p of payments) {
    if (p.status !== 'vigente') continue
    const a = get(p.accountType, p.accountId)
    if (p.cobro) camp(a, p.cobro.from).paid += p.amount
    else a.loose.push(p)
  }
  return [...acc.values()].map((a) => {
    const list = [...a.camps.values()].sort((x, y) => x.from.localeCompare(y.from))
    // un pago de más marcado en Cobrar pasa a la siguiente campaña con deuda
    let extra = a.loose.reduce((s, p) => s + p.amount, 0)
    for (const c of list) { const over = c.paid - c.charged; if (over > 0) { c.paid -= over; extra += over } }
    for (const c of list) {
      const owe = c.charged - c.paid
      if (owe > 0 && extra > 0) { const take = Math.min(owe, extra); c.paid += take; extra -= take }
    }
    if (extra > 0) {
      if (!list.length) list.push({ ...fortnight14(a.loose[0]?.date ?? today(), anchor), charged: 0, paid: 0, balance: 0 })
      list[list.length - 1].paid += extra
    }
    for (const c of list) c.balance = c.charged - c.paid
    const charged = list.reduce((s, c) => s + c.charged, 0)
    const paid = list.reduce((s, c) => s + c.paid, 0)
    return { type: a.type, id: a.id, campaigns: list, charged, paid, balance: charged - paid }
  })
}
