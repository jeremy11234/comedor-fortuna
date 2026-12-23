import Dexie, { type EntityTable } from 'dexie'

/** Importes siempre en céntimos (enteros) para evitar errores de redondeo. */
export type Cents = number
/** Fecha local en formato AAAA-MM-DD. */
export type ISODate = string

export type Role = 'admin' | 'contador' | 'encargado' | 'supervisor' | 'consulta'
export type PayerType = 'trabajador' | 'grupo' | 'empresa'
export type PayerMode = PayerType | 'mixto'

export interface Company {
  id: string
  name: string
  ruc?: string
  contact?: string
  phone?: string
  email?: string
  address?: string
  active: boolean
  createdAt: string
}

export interface Group {
  id: string
  companyId: string
  name: string
  responsible?: string
  active: boolean
  createdAt: string
}

export type WorkerStatus = 'activo' | 'retirado' | 'inactivo'

export interface Worker {
  id: string
  docNumber: string
  firstNames: string
  lastNames: string
  status: WorkerStatus
  /** 'extras': cuenta interna para los platos extras (no es una persona; no sale en Marcar ni en Personal). */
  kind?: 'extras'
  createdAt: string
}

/** Asignación vigente entre `from` y `to` (inclusive). `to` vacío = vigente. */
export interface Assignment {
  id: string
  workerId: string
  companyId: string
  groupId: string
  area?: string
  from: ISODate
  to?: ISODate | null
  createdAt: string
}

export interface ServicePeriod {
  id: string
  workerId: string
  start: ISODate
  end?: ISODate | null
  reason?: string
}

export interface MealType {
  id: string
  name: string
  order: number
  startHour: number
  endHour: number
  maxPerDay: number
  active: boolean
}

export interface PriceRule {
  id: string
  mealTypeId: string
  scope: 'general' | 'empresa' | 'grupo'
  scopeId?: string | null
  amount: Cents
  from: ISODate
  to?: ISODate | null
  active: boolean
  createdAt: string
}

/**
 * Quién responde por el pago de un consumo.
 * mixto: la empresa cubre `companyShare` céntimos por unidad y el trabajador el resto.
 */
export interface PayerRule {
  id: string
  scope: 'general' | 'empresa' | 'grupo' | 'trabajador'
  scopeId?: string | null
  mealTypeId?: string | null
  mode: PayerMode
  companyShare?: Cents
  from: ISODate
  to?: ISODate | null
  active: boolean
  createdAt: string
}

export interface Consumption {
  id: string
  date: ISODate
  createdAt: string
  workerId: string
  companyId: string
  groupId: string
  area?: string
  mealTypeId: string
  qty: number
  unitPrice: Cents
  total: Cents
  /** Solo platos extras: qué plato y para quién. */
  dish?: string
  forWhom?: string
  status: 'vigente' | 'anulado'
  voidReason?: string
  voidedBy?: string
  createdBy: string
}

export interface Charge {
  id: string
  consumptionId: string
  date: ISODate
  payerType: PayerType
  payerId: string
  amount: Cents
  status: 'vigente' | 'anulado'
}

export interface Payment {
  id: string
  date: ISODate
  amount: Cents
  method: string
  reference?: string
  paidBy: string
  accountType: PayerType
  accountId: string
  settlementId?: string | null
  note?: string
  /** Marcado como pagado en la tabla de cobros: de qué persona, grupo y periodo. */
  cobro?: { workerId: string; groupId: string; from: ISODate; to: ISODate }
  status: 'vigente' | 'anulado'
  voidReason?: string
  createdBy: string
  createdAt: string
}

export interface SettlementTotals {
  byMeal: Record<string, { qty: number; amount: Cents }>
  qty: number
  consumed: Cents
  charged: Cents
  paid: Cents
  balance: Cents
}

export interface Settlement {
  id: string
  number: number
  scopeType: PayerType | 'todo'
  scopeId?: string | null
  from: ISODate
  to: ISODate
  totals: SettlementTotals
  status: 'aprobada' | 'reabierta'
  reopenReason?: string
  approvedBy: string
  createdAt: string
}

export interface User {
  id: string
  username: string
  name: string
  role: Role
  salt: string
  passwordHash: string
  active: boolean
  failedAttempts: number
  createdAt: string
}

export interface AuditEntry {
  id?: number
  at: string
  userId: string
  action: string
  entity: string
  entityId: string
  before?: unknown
  after?: unknown
}

/** Marca de asistencia sin consumo: DL día libre, DM descanso médico, V vacaciones, etc. No genera importes. */
export interface DayMark {
  id: string
  workerId: string
  date: ISODate
  code: string
  createdBy: string
  createdAt: string
}

export interface Setting {
  key: string
  value: unknown
}

export class ComedorDB extends Dexie {
  companies!: EntityTable<Company, 'id'>
  groups!: EntityTable<Group, 'id'>
  workers!: EntityTable<Worker, 'id'>
  assignments!: EntityTable<Assignment, 'id'>
  servicePeriods!: EntityTable<ServicePeriod, 'id'>
  mealTypes!: EntityTable<MealType, 'id'>
  priceRules!: EntityTable<PriceRule, 'id'>
  payerRules!: EntityTable<PayerRule, 'id'>
  consumptions!: EntityTable<Consumption, 'id'>
  charges!: EntityTable<Charge, 'id'>
  payments!: EntityTable<Payment, 'id'>
  settlements!: EntityTable<Settlement, 'id'>
  users!: EntityTable<User, 'id'>
  audit!: EntityTable<AuditEntry, 'id'>
  settings!: EntityTable<Setting, 'key'>
  marks!: EntityTable<DayMark, 'id'>

  constructor(name = 'comedor-fortuna') {
    super(name)
    this.version(1).stores({
      companies: 'id, name, active',
      groups: 'id, companyId, name, active',
      workers: 'id, &docNumber, status, lastNames',
      assignments: 'id, workerId, companyId, groupId, from',
      servicePeriods: 'id, workerId, start',
      mealTypes: 'id, order',
      priceRules: 'id, mealTypeId, scope, from',
      payerRules: 'id, scope, from',
      consumptions: 'id, date, workerId, companyId, groupId, mealTypeId, status, [workerId+date]',
      charges: 'id, consumptionId, date, [payerType+payerId], status',
      payments: 'id, date, [accountType+accountId], &[method+reference], status',
      settlements: 'id, &number, scopeType, from, status',
      users: 'id, &username',
      audit: '++id, at, entity, entityId',
      settings: 'key',
    })
    this.version(2).stores({ marks: 'id, &[workerId+date], date' })
  }
}

export const db = new ComedorDB()
