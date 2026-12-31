import { beforeEach, describe, expect, it } from 'vitest'
import { ComedorDB, type User } from '../db/schema'
import {
  accountView,
  approveSettlement,
  BusinessError,
  createUser,
  createWorker,
  exportBackup,
  importBackup,
  login,
  reactivateWorker,
  registerConsumption,
  registerPayment,
  reopenSettlement,
  retireWorker,
  saveCompany,
  saveGroup,
  seedDefaults,
  setPayerRule,
  setPrice,
  transferWorker,
  updateWorkerData,
  voidConsumption,
  voidPayment,
} from './engine'
import { fortnight14, quincena } from './dates'
import { markCobros, pendingCobros, registerExtra, setMark, setMealPrice, unmarkCobros } from './engine'

let db: ComedorDB
let admin: User
let n = 0

async function setup() {
  db = new ComedorDB(`test-${++n}`)
  await seedDefaults(db)
  admin = await createUser(db, null, { username: 'admin', name: 'Admin', role: 'admin', password: 'secreto123' })
  const abc = await saveCompany(db, admin, { name: 'Contratista ABC' })
  const xyz = await saveCompany(db, admin, { name: 'Minera XYZ', ruc: '20123456789' })
  const mant = await saveGroup(db, admin, { companyId: abc.id, name: 'Mantenimiento' })
  const oper = await saveGroup(db, admin, { companyId: abc.id, name: 'Operaciones' })
  const seg = await saveGroup(db, admin, { companyId: xyz.id, name: 'Seguridad' })
  await setPayerRule(db, admin, { scope: 'empresa', scopeId: abc.id, mode: 'empresa', from: '2026-01-01' })
  await setPayerRule(db, admin, { scope: 'empresa', scopeId: xyz.id, mode: 'trabajador', from: '2026-01-01' })
  const juan = await createWorker(db, admin, { docNumber: '12345678', firstNames: 'Juan', lastNames: 'Pérez', companyId: abc.id, groupId: mant.id, startDate: '2026-01-01' })
  const ana = await createWorker(db, admin, { docNumber: '87654321', firstNames: 'Ana', lastNames: 'Quispe', companyId: abc.id, groupId: oper.id, startDate: '2026-01-01' })
  const luis = await createWorker(db, admin, { docNumber: '11112222', firstNames: 'Luis', lastNames: 'Mamani', companyId: xyz.id, groupId: seg.id, startDate: '2026-01-01' })
  return { abc, xyz, mant, oper, seg, juan, ana, luis }
}

const reg = (workerId: string, date: string, mealTypeId: string, extra = {}) => registerConsumption(db, admin, { workerId, date, mealTypeId, ...extra })

async function expectError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof BusinessError && e.code === code)
}

describe('sistema contable mixto', () => {
  let d: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    d = await setup()
  })

  it('P1-P3: trabajador, grupo y empresa son vistas del mismo consumo, sin duplicar', async () => {
    for (let day = 1; day <= 4; day++) {
      const date = `2026-03-0${day}`
      for (const m of ['desayuno', 'almuerzo', 'cena']) await reg(d.juan.id, date, m)
    }
    await reg(d.ana.id, '2026-03-02', 'almuerzo')
    await reg(d.luis.id, '2026-03-02', 'cena')
    const q = quincena(2026, 3, 1)
    const juan = await accountView(db, 'trabajador', d.juan.id, q.from, q.to)
    const mant = await accountView(db, 'grupo', d.mant.id, q.from, q.to)
    const abc = await accountView(db, 'empresa', d.abc.id, q.from, q.to)
    const all = await accountView(db, 'todo', null, q.from, q.to)
    expect(juan.consumed).toBe(12 * 1500)
    expect(mant.consumed).toBe(juan.consumed)
    expect(abc.consumed).toBe(juan.consumed + 1500)
    expect(all.consumed).toBe(14 * 1500) // 12 Juan + 1 Ana + 1 Luis, contados una sola vez
    // ABC paga por sus trabajadores: Juan no debe nada, la empresa sí
    expect(juan.balance).toBe(0)
    expect(abc.balance).toBe(13 * 1500)
    // XYZ: paga el trabajador
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(1500)
    expect((await accountView(db, 'empresa', d.xyz.id)).balance).toBe(0)
    expect((await accountView(db, 'empresa', d.xyz.id)).workersCharged).toBe(1500)
    // total por cobrar = total consumido
    expect(all.charged).toBe(all.consumed)
  })

  it('P13: regla mixta — la empresa cubre un monto fijo y el trabajador el resto; la suma es igual al importe', async () => {
    await setPayerRule(db, admin, { scope: 'empresa', scopeId: d.abc.id, mode: 'mixto', companyShare: 1000, from: '2026-03-01' })
    await reg(d.juan.id, '2026-03-05', 'almuerzo')
    expect((await accountView(db, 'empresa', d.abc.id)).balance).toBe(1000)
    expect((await accountView(db, 'trabajador', d.juan.id)).balance).toBe(500)
    const charges = await db.charges.toArray()
    expect(charges.reduce((s, c) => s + c.amount, 0)).toBe(1500)
  })

  it('cambiar quién paga reparte otra vez lo ya marcado, y no toca lo que sigue igual', async () => {
    await reg(d.juan.id, '2026-03-05', 'almuerzo')
    await reg(d.luis.id, '2026-03-05', 'almuerzo')
    const luis = (await db.charges.toArray()).find((c) => c.payerId === d.luis.id)!
    await setPayerRule(db, admin, { scope: 'trabajador', scopeId: d.juan.id, mode: 'trabajador', from: '2000-01-01' })
    expect((await accountView(db, 'trabajador', d.juan.id)).balance).toBe(1500)
    expect((await accountView(db, 'empresa', d.abc.id)).balance).toBe(0)
    expect(await db.charges.get(luis.id)).toEqual(luis)
    expect(await db.charges.count()).toBe(2)
  })

  it('regla por tipo de comida y por grupo tiene prioridad sobre la de empresa', async () => {
    await setPayerRule(db, admin, { scope: 'grupo', scopeId: d.mant.id, mealTypeId: 'cena', mode: 'trabajador', from: '2026-01-01' })
    await reg(d.juan.id, '2026-03-05', 'almuerzo')
    await reg(d.juan.id, '2026-03-05', 'cena')
    await reg(d.ana.id, '2026-03-05', 'cena')
    expect((await accountView(db, 'trabajador', d.juan.id)).balance).toBe(1500)
    expect((await accountView(db, 'empresa', d.abc.id)).balance).toBe(3000)
  })

  it('P4: pagos parciales se descuentan del saldo', async () => {
    for (const m of ['desayuno', 'almuerzo', 'cena']) await reg(d.luis.id, '2026-03-03', m)
    await registerPayment(db, admin, { date: '2026-03-10', amount: 2000, method: 'Efectivo', paidBy: 'Luis Mamani', accountType: 'trabajador', accountId: d.luis.id })
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(4500 - 2000)
  })

  it('P5: no permite el mismo número de operación dos veces', async () => {
    const p = { date: '2026-03-10', amount: 5000, method: 'Transferencia', reference: 'OP-991', paidBy: 'ABC', accountType: 'empresa' as const, accountId: d.abc.id }
    await registerPayment(db, admin, p)
    await expectError(registerPayment(db, admin, p), 'duplicado')
  })

  it('un pago anulado deja de contar y conserva evidencia', async () => {
    await reg(d.luis.id, '2026-03-03', 'cena')
    const p = await registerPayment(db, admin, { date: '2026-03-10', amount: 1500, method: 'Yape', reference: '555', paidBy: 'Luis', accountType: 'trabajador', accountId: d.luis.id })
    await voidPayment(db, admin, p.id, 'Registrado por error')
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(1500)
    expect((await db.payments.get(p.id))?.status).toBe('anulado')
  })

  it('evita registrar dos veces la misma comida el mismo día', async () => {
    await reg(d.juan.id, '2026-03-05', 'almuerzo')
    await expectError(reg(d.juan.id, '2026-03-05', 'almuerzo'), 'duplicado')
    // un supervisor o administrador puede forzarlo con motivo
    await reg(d.juan.id, '2026-03-05', 'almuerzo', { overrideReason: 'Doble turno autorizado' })
    expect(await db.consumptions.count()).toBe(2)
  })

  it('P11: la misma operación enviada varias veces se guarda una sola vez', async () => {
    const id = crypto.randomUUID()
    await reg(d.juan.id, '2026-03-05', 'almuerzo', { id })
    await reg(d.juan.id, '2026-03-05', 'almuerzo', { id })
    await reg(d.juan.id, '2026-03-05', 'almuerzo', { id })
    expect(await db.consumptions.count()).toBe(1)
    expect(await db.charges.count()).toBe(1)
  })

  it('anular un consumo lo quita de todas las cuentas', async () => {
    const c = await reg(d.juan.id, '2026-03-05', 'almuerzo')
    await voidConsumption(db, admin, c.id, 'Error de registro')
    expect((await accountView(db, 'empresa', d.abc.id)).balance).toBe(0)
    expect((await accountView(db, 'grupo', d.mant.id)).consumed).toBe(0)
  })
})

describe('administración de trabajadores', () => {
  let d: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    d = await setup()
  })

  it('no permite trabajadores con DNI duplicado', async () => {
    await expectError(createWorker(db, admin, { docNumber: ' 12345678 ', firstNames: 'Otro', lastNames: 'Pérez', companyId: d.abc.id, groupId: d.mant.id, startDate: '2026-02-01' }), 'duplicado')
  })

  it('el DNI es opcional: sin DNI cada persona recibe un código interno distinto', async () => {
    const base = { lastNames: 'Rojas', companyId: d.abc.id, groupId: d.mant.id, startDate: '2026-02-01' }
    const a = await createWorker(db, admin, { ...base, docNumber: '  ', firstNames: 'Uno' })
    const b = await createWorker(db, admin, { ...base, firstNames: 'Dos' })
    expect(a.docNumber).toMatch(/^SD-[0-9A-F]{6}$/)
    expect(b.docNumber).toMatch(/^SD-[0-9A-F]{6}$/)
    expect(a.docNumber).not.toBe(b.docNumber)
    // al editar: vacío conserva el código, el DNI se puede poner después y también quitar
    await updateWorkerData(db, admin, a.id, { docNumber: '' })
    expect((await db.workers.get(a.id))!.docNumber).toBe(a.docNumber)
    await updateWorkerData(db, admin, a.id, { docNumber: '44445555' })
    expect((await db.workers.get(a.id))!.docNumber).toBe('44445555')
    await updateWorkerData(db, admin, a.id, { docNumber: '' })
    expect((await db.workers.get(a.id))!.docNumber).toMatch(/^SD-/)
  })

  it('el apellido es opcional, pero nadie queda sin nombre', async () => {
    const base = { companyId: d.abc.id, groupId: d.mant.id, startDate: '2026-02-01' }
    const w = await createWorker(db, admin, { ...base, firstNames: 'Kevin', lastNames: ' ' })
    expect(w).toMatchObject({ firstNames: 'Kevin', lastNames: '' })
    await expectError(createWorker(db, admin, { ...base, firstNames: ' ', lastNames: 'Rojas' }), 'validacion')
    await expectError(updateWorkerData(db, admin, w.id, { firstNames: ' ' }), 'validacion')
    await updateWorkerData(db, admin, w.id, { lastNames: 'Rojas' })
    expect((await db.workers.get(w.id))!.lastNames).toBe('Rojas')
  })

  it('P6: un trabajador retirado no genera consumos nuevos y conserva su historial', async () => {
    await reg(d.luis.id, '2026-03-01', 'almuerzo')
    await retireWorker(db, admin, d.luis.id, { date: '2026-03-10', reason: 'Fin de contrato' })
    await reg(d.luis.id, '2026-03-10', 'cena') // el día del retiro aún está en servicio
    await expectError(reg(d.luis.id, '2026-03-11', 'almuerzo'), 'retirado')
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(3000)
    expect((await db.workers.get(d.luis.id))?.status).toBe('retirado')
  })

  it('reactivar mantiene la misma ficha y el historial', async () => {
    await reg(d.luis.id, '2026-03-01', 'almuerzo')
    await retireWorker(db, admin, d.luis.id, { date: '2026-03-10' })
    await reactivateWorker(db, admin, d.luis.id, { date: '2026-05-01', companyId: d.abc.id, groupId: d.oper.id })
    await reg(d.luis.id, '2026-05-02', 'almuerzo')
    expect(await db.workers.count()).toBe(3)
    const c = await db.consumptions.where('workerId').equals(d.luis.id).sortBy('date')
    expect(c.map((x) => x.companyId)).toEqual([d.xyz.id, d.abc.id])
    await expectError(reg(d.luis.id, '2026-04-01', 'almuerzo'), 'retirado') // periodo sin servicio
  })

  it('P7: un traslado no altera los consumos anteriores', async () => {
    await reg(d.juan.id, '2026-03-09', 'almuerzo')
    await transferWorker(db, admin, d.juan.id, { date: '2026-03-10', companyId: d.xyz.id, groupId: d.seg.id })
    await reg(d.juan.id, '2026-03-10', 'almuerzo')
    // registro tardío de un día anterior al traslado: va al grupo anterior
    await reg(d.juan.id, '2026-03-08', 'cena')
    expect((await accountView(db, 'grupo', d.mant.id)).consumed).toBe(3000)
    expect((await accountView(db, 'grupo', d.seg.id)).consumed).toBe(1500)
    // XYZ paga el trabajador, así que Juan ahora debe su almuerzo del día 10
    expect((await accountView(db, 'trabajador', d.juan.id)).balance).toBe(1500)
  })

  it('P8: un cambio de precio no modifica los consumos históricos', async () => {
    await reg(d.juan.id, '2026-03-15', 'almuerzo')
    await setPrice(db, admin, { mealTypeId: 'almuerzo', scope: 'general', amount: 1800, from: '2026-03-16' })
    await reg(d.juan.id, '2026-03-16', 'almuerzo')
    await setPrice(db, admin, { mealTypeId: 'almuerzo', scope: 'empresa', scopeId: d.abc.id, amount: 1400, from: '2026-03-20' })
    await reg(d.juan.id, '2026-03-20', 'almuerzo')
    await reg(d.luis.id, '2026-03-20', 'almuerzo')
    const all = await db.consumptions.toArray()
    const price = (w: string, date: string) => all.find((c) => c.workerId === w && c.date === date)?.unitPrice
    expect([price(d.juan.id, '2026-03-15'), price(d.juan.id, '2026-03-16'), price(d.juan.id, '2026-03-20'), price(d.luis.id, '2026-03-20')]).toEqual([1500, 1800, 1400, 1800])
  })
})

describe('cierres y liquidaciones', () => {
  let d: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    d = await setup()
  })

  it('P9: quincenas exactas en febrero bisiesto y meses de 31 días', () => {
    expect(quincena(2028, 2, 2)).toMatchObject({ from: '2028-02-16', to: '2028-02-29' })
    expect(quincena(2027, 2, 2)).toMatchObject({ from: '2027-02-16', to: '2027-02-28' })
    expect(quincena(2026, 12, 1)).toMatchObject({ from: '2026-12-01', to: '2026-12-15' })
    expect(quincena(2026, 12, 2)).toMatchObject({ from: '2026-12-16', to: '2026-12-31' })
  })

  it('P10: un periodo liquidado queda cerrado; la reapertura se registra', async () => {
    await reg(d.juan.id, '2026-03-15', 'almuerzo')
    await reg(d.juan.id, '2026-03-16', 'almuerzo')
    const q = quincena(2026, 3, 1)
    const s = await approveSettlement(db, admin, { scopeType: 'empresa', scopeId: d.abc.id, from: q.from, to: q.to })
    expect(s.totals.consumed).toBe(1500)
    expect(s.totals.byMeal.almuerzo).toEqual({ qty: 1, amount: 1500 })
    await expectError(reg(d.ana.id, '2026-03-10', 'cena'), 'cerrado')
    await expectError(approveSettlement(db, admin, { scopeType: 'empresa', scopeId: d.abc.id, from: q.from, to: q.to }), 'duplicado')
    await reg(d.luis.id, '2026-03-10', 'cena') // otra empresa no está cerrada
    await reopenSettlement(db, admin, s.id, 'Faltó registrar consumo')
    await reg(d.ana.id, '2026-03-10', 'cena')
    const log = await db.audit.where('entity').equals('liquidación').toArray()
    expect(log.map((l) => l.action)).toEqual(['aprobar', 'reabrir'])
  })

  it('cierre mensual coincide con la suma de sus dos quincenas', async () => {
    const days = ['2026-04-01', '2026-04-15', '2026-04-16', '2026-04-30']
    for (const day of days) await reg(d.juan.id, day, 'cena')
    const a = await accountView(db, 'empresa', d.abc.id, '2026-04-01', '2026-04-15')
    const b = await accountView(db, 'empresa', d.abc.id, '2026-04-16', '2026-04-30')
    const m = await accountView(db, 'empresa', d.abc.id, '2026-04-01', '2026-04-30')
    expect(a.consumed + b.consumed).toBe(m.consumed)
    expect(m.consumed).toBe(6000)
  })
})

describe('seguridad y copias', () => {
  beforeEach(async () => {
    await setup()
  })

  it('las contraseñas no se guardan en texto plano y se bloquea tras 5 intentos', async () => {
    const u = await db.users.where('username').equals('admin').first()
    expect(JSON.stringify(u)).not.toContain('secreto123')
    expect((await login(db, 'ADMIN', 'secreto123')).id).toBe(u!.id)
    for (let i = 0; i < 5; i++) await expectError(login(db, 'admin', 'mal'), 'login')
    await expectError(login(db, 'admin', 'secreto123'), 'bloqueado')
  })

  it('un encargado no puede anular consumos ni registrar pagos', async () => {
    const enc = await createUser(db, admin, { username: 'cocina', name: 'Encargado', role: 'encargado', password: 'cocina123' })
    const w = (await db.workers.toArray())[0]
    const c = await registerConsumption(db, enc, { workerId: w.id, date: '2026-03-01', mealTypeId: 'desayuno' })
    await expectError(voidConsumption(db, enc, c.id, 'x'), 'permiso')
    await expectError(registerPayment(db, enc, { date: '2026-03-01', amount: 100, method: 'Efectivo', paidBy: 'x', accountType: 'trabajador', accountId: w.id }), 'permiso')
  })

  it('la copia de seguridad restaura exactamente los datos', async () => {
    const w = (await db.workers.toArray())[0]
    await registerConsumption(db, admin, { workerId: w.id, date: '2026-03-01', mealTypeId: 'desayuno' })
    const backup = JSON.parse(JSON.stringify(await exportBackup(db)))
    await db.consumptions.clear()
    await importBackup(db, admin, backup)
    expect(await db.consumptions.count()).toBe(1)
  })
})

describe('periodos de 14 días y marcas', () => {
  it('coinciden con las liquidaciones reales del comedor', () => {
    expect(fortnight14('2026-11-15')).toMatchObject({ from: '2026-11-09', to: '2026-11-22' })
    expect(fortnight14('2026-11-23')).toMatchObject({ from: '2026-11-23', to: '2026-12-06' })
    expect(fortnight14('2026-12-06')).toMatchObject({ from: '2026-11-23', to: '2026-12-06' })
    expect(fortnight14('2026-12-07')).toMatchObject({ from: '2026-12-07', to: '2026-12-20' })
    expect(fortnight14('2026-11-08')).toMatchObject({ from: '2026-10-26', to: '2026-11-08' })
  })

  it('cambio de precio S/ 12 → S/ 15 el 01/12 dentro del mismo periodo', async () => {
    const d = await setup()
    await setPrice(db, admin, { mealTypeId: 'almuerzo', scope: 'general', amount: 1200, from: '2026-01-01' })
    await setPrice(db, admin, { mealTypeId: 'almuerzo', scope: 'general', amount: 1500, from: '2026-12-01' })
    await reg(d.juan.id, '2026-11-30', 'almuerzo')
    await reg(d.juan.id, '2026-12-01', 'almuerzo')
    const p = fortnight14('2026-11-30')
    expect((await accountView(db, 'empresa', d.abc.id, p.from, p.to)).consumed).toBe(2700)
  })

  it('una marca DL no genera importe y no se mezcla con comidas', async () => {
    const d = await setup()
    await setMark(db, admin, d.juan.id, '2026-03-05', 'DL')
    expect((await accountView(db, 'trabajador', d.juan.id)).consumed).toBe(0)
    await reg(d.juan.id, '2026-03-06', 'cena')
    await expectError(setMark(db, admin, d.juan.id, '2026-03-06', 'DL'), 'validacion')
    await setMark(db, admin, d.juan.id, '2026-03-05', null)
    expect(await db.marks.count()).toBe(0)
  })
})

describe('Cambiar el precio de las comidas', () => {
  it('recalcula lo marcado desde la fecha y no toca lo anterior', async () => {
    const d = await setup()
    const ids: string[] = []
    for (const date of ['2026-03-09', '2026-03-10', '2026-03-11']) ids.push((await reg(d.juan.id, date, 'almuerzo')).id)
    const before = (await db.consumptions.get(ids[0]))!.total
    const r = await setMealPrice(db, admin, { amount: 1300, from: '2026-03-10' })
    expect(r.repriced).toBe(2)
    const totals = await Promise.all(ids.map(async (id) => (await db.consumptions.get(id))!.total))
    expect(totals).toEqual([before, 1300, 1300])
    const charges = (await db.charges.toArray()).filter((x) => x.status === 'vigente' && ids.slice(1).includes(x.consumptionId))
    expect(charges.reduce((a, x) => a + x.amount, 0)).toBe(2600)
    // otra vez desde el mismo día: reemplaza, sin error
    await setMealPrice(db, admin, { amount: 1500, from: '2026-03-10' })
    expect((await db.consumptions.get(ids[2]))!.total).toBe(1500)
    expect((await reg(d.juan.id, '2026-03-12', 'cena')).unitPrice).toBe(1500)
  })
})

describe('Platos extras', () => {
  it('se registran con su precio, van a la cuenta de la empresa y se pueden anular', async () => {
    const d = await setup()
    await setPayerRule(db, admin, { scope: 'general', mode: 'empresa', from: '2000-01-01' })
    const c = await registerExtra(db, admin, { companyId: d.abc.id, date: '2026-03-10', dish: 'Pachamanca', qty: 3, unitPrice: 2500, forWhom: 'Sociedad' })
    expect(c.total).toBe(7500)
    const ch = await db.charges.where('consumptionId').equals(c.id).toArray()
    expect(ch).toHaveLength(1)
    expect(ch[0]).toMatchObject({ payerType: 'empresa', payerId: d.abc.id, amount: 7500 })
    // otro precio otro día, mismo grupo interno
    const c2 = await registerExtra(db, admin, { companyId: d.abc.id, date: '2026-03-11', dish: 'Trucha', qty: 1, unitPrice: 3000 })
    expect(c2.groupId).toBe(c.groupId)
    await voidConsumption(db, admin, c.id, 'error')
    expect((await db.charges.where('consumptionId').equals(c.id).first())!.status).toBe('anulado')
    // cambiar el precio de las comidas no toca los extras
    await setMealPrice(db, admin, { amount: 1300, from: '2026-03-01' })
    expect((await db.consumptions.get(c2.id))!.total).toBe(3000)
  })
})

describe('Cobrar: marcar quién pagó', () => {
  it('dos cobros de 14 días cuentan dentro de un mes, y no se cobra dos veces', async () => {
    const d = await setup()
    const price = (await db.consumptions.toArray()).length // 0
    expect(price).toBe(0)
    await reg(d.luis.id, '2026-03-02', 'almuerzo')
    await reg(d.luis.id, '2026-03-20', 'almuerzo')
    const one = (await db.consumptions.toArray())[0].total
    const k = (from: string, to: string) => ({ workerId: d.luis.id, groupId: d.seg.id, from, to })
    const who = () => 'Luis'
    expect(await markCobros(db, admin, [k('2026-03-01', '2026-03-14')], who)).toBe(one)
    expect(await markCobros(db, admin, [k('2026-03-15', '2026-03-28')], who)).toBe(one)
    // mirar el mes completo: ya está todo pagado
    expect(await markCobros(db, admin, [k('2026-03-01', '2026-03-31')], who)).toBe(0)
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(0)
    // quitar la marca del mes quita las dos
    expect(await unmarkCobros(db, admin, [k('2026-03-01', '2026-03-31')])).toBe(2)
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(2 * one)
  })
})

describe('Cobrar con efectivo, Yape y BCP', () => {
  const k = (d: Awaited<ReturnType<typeof setup>>, workerId: string) => ({ workerId, groupId: workerId === d.luis.id ? d.seg.id : workerId === d.juan.id ? d.mant.id : d.oper.id, from: '2026-03-01', to: '2026-03-14' })
  const live = async () => (await db.payments.toArray()).filter((p) => p.status === 'vigente')

  it('una parte en cada uno: dos pagos que suman lo que debía, y quitar la marca anula los dos', async () => {
    const d = await setup()
    await reg(d.luis.id, '2026-03-02', 'almuerzo')
    await reg(d.luis.id, '2026-03-02', 'cena')
    const key = k(d, d.luis.id)
    expect(await pendingCobros(db, [key])).toBe(3000)
    await markCobros(db, admin, [key], () => 'Luis', { Efectivo: 1000, Yape: 2000 })
    expect((await live()).map((p) => [p.method, p.amount]).sort()).toEqual([['Efectivo', 1000], ['Yape', 2000]])
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(0)
    expect(await unmarkCobros(db, admin, [key])).toBe(2)
    expect((await accountView(db, 'trabajador', d.luis.id)).balance).toBe(3000)
  })

  it('todo en Yape, y completar solo lo que falta', async () => {
    const d = await setup()
    const key = k(d, d.luis.id)
    await reg(d.luis.id, '2026-03-02', 'almuerzo')
    await markCobros(db, admin, [key], () => 'Luis', 'Yape')
    await reg(d.luis.id, '2026-03-03', 'almuerzo')
    await markCobros(db, admin, [key], () => 'Luis', { Efectivo: 500, BCP: 1000 })
    expect((await live()).map((p) => [p.method, p.amount]).sort()).toEqual([['BCP', 1000], ['Efectivo', 500], ['Yape', 1500]])
  })

  it('un grupo reparte los montos entre su gente sin perder céntimos', async () => {
    const d = await setup()
    await reg(d.juan.id, '2026-03-02', 'almuerzo')
    await reg(d.ana.id, '2026-03-02', 'almuerzo')
    await markCobros(db, admin, [k(d, d.juan.id), k(d, d.ana.id)], () => 'ABC', { Efectivo: 1999, Yape: 501, BCP: 500 })
    const sum = async (f: (p: Awaited<ReturnType<typeof live>>[number]) => boolean) => (await live()).filter(f).reduce((t, p) => t + p.amount, 0)
    expect([await sum((p) => p.method === 'Efectivo'), await sum((p) => p.method === 'Yape'), await sum((p) => p.method === 'BCP')]).toEqual([1999, 501, 500])
    expect([await sum((p) => p.cobro!.workerId === d.juan.id), await sum((p) => p.cobro!.workerId === d.ana.id)]).toEqual([1500, 1500])
  })

  it('no guarda nada si las partes no suman lo que falta o alguna no es válida', async () => {
    const d = await setup()
    await reg(d.luis.id, '2026-03-02', 'almuerzo')
    for (const how of [{ Efectivo: 700, Yape: 700 }, { Efectivo: 1600, Yape: -100 }, { Efectivo: 800.5, BCP: 699.5 }, {}]) await expectError(markCobros(db, admin, [k(d, d.luis.id)], () => 'Luis', how), 'validacion')
    expect(await db.payments.count()).toBe(0)
  })
})

describe('Deuda por campaña', () => {
  it('separa por campaña de 14 días y los pagos van a su campaña o a la más antigua', async () => {
    const { debtByCampaign } = await import('./engine')
    const ch = (date: string, amount: number) => ({ id: date + amount, consumptionId: 'x', payerType: 'trabajador', payerId: 'w', amount, date, status: 'vigente' }) as never
    const pay = (amount: number, cobro?: { from: string; to: string }) => ({ id: 'p' + amount + (cobro?.from ?? ''), date: '2026-12-20', amount, accountType: 'trabajador', accountId: 'w', status: 'vigente', ...(cobro ? { cobro: { workerId: 'w', groupId: 'g', ...cobro } } : {}) }) as never
    const [a] = debtByCampaign(
      [ch('2026-11-10', 4500), ch('2026-11-24', 4500), ch('2026-12-08', 4500)],
      [pay(4500, { from: '2026-12-07', to: '2026-12-20' }), pay(1000)],
      '2026-11-09',
    )
    expect(a.campaigns.map((c) => [c.from, c.to, c.balance])).toEqual([
      ['2026-11-09', '2026-11-22', 3500],
      ['2026-11-23', '2026-12-06', 4500],
      ['2026-12-07', '2026-12-20', 0],
    ])
    expect(a.balance).toBe(8000)
  })
})
