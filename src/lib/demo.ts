import type { ComedorDB } from '../db/schema'
import { addDays, today } from './dates'
import { createUser, createWorker, registerConsumption, registerPayment, saveCompany, saveGroup, seedDefaults, setMark, setPayerRule, setPrice } from './engine'

const NAMES = ['Juan', 'Ana', 'Luis', 'Rosa', 'Carlos', 'María', 'Pedro', 'Lucía', 'Jorge', 'Elena', 'Víctor', 'Carmen', 'Raúl', 'Sonia', 'Hugo', 'Diana', 'Iván', 'Gladys']
const SURNAMES = ['Pérez Quispe', 'Mamani Huamán', 'Condori Flores', 'Rojas Ccopa', 'Huanca Ramos', 'Torres Apaza', 'Chávez Vargas', 'Ticona Mendoza', 'Gutiérrez Cruz']

/** Datos ficticios para probar la aplicación. Devuelve el administrador de prueba. */
export async function seedDemo(db: ComedorDB) {
  await seedDefaults(db)
  const admin = await createUser(db, null, { username: 'admin', name: 'Administrador de prueba', role: 'admin', password: 'fortuna2026' })
  await createUser(db, admin, { username: 'cocina', name: 'Encargado de prueba', role: 'encargado', password: 'cocina2026' })
  await createUser(db, admin, { username: 'contador', name: 'Contador de prueba', role: 'contador', password: 'contador2026' })
  const start = addDays(today(), -40)
  if (start < '2026-12-01' && today() >= '2026-12-01') {
    for (const m of ['desayuno', 'almuerzo', 'cena']) {
      await setPrice(db, admin, { mealTypeId: m, scope: 'general', amount: 1200, from: start })
      await setPrice(db, admin, { mealTypeId: m, scope: 'general', amount: 1500, from: '2026-12-01' })
    }
  }
  const abc = await saveCompany(db, admin, { name: 'Contratista Andino SAC (ejemplo)', ruc: '20100000001', contact: 'Responsable ABC', phone: '999 000 001' })
  const min = await saveCompany(db, admin, { name: 'Servicios Mineros del Sur (ejemplo)', ruc: '20100000002', contact: 'Responsable SMS' })
  const tra = await saveCompany(db, admin, { name: 'Transportes Cordillera (ejemplo)' })
  await setPayerRule(db, admin, { scope: 'empresa', scopeId: abc.id, mode: 'empresa', from: start })
  await setPayerRule(db, admin, { scope: 'empresa', scopeId: min.id, mode: 'mixto', companyShare: 1000, from: start })
  await setPayerRule(db, admin, { scope: 'empresa', scopeId: tra.id, mode: 'trabajador', from: start })
  const groups = [
    await saveGroup(db, admin, { companyId: abc.id, name: 'Mantenimiento', responsible: 'Supervisor de mantenimiento' }),
    await saveGroup(db, admin, { companyId: abc.id, name: 'Operaciones' }),
    await saveGroup(db, admin, { companyId: min.id, name: 'Seguridad' }),
    await saveGroup(db, admin, { companyId: min.id, name: 'Geología' }),
    await saveGroup(db, admin, { companyId: tra.id, name: 'Transporte' }),
  ]
  const workers = []
  for (let i = 0; i < 24; i++) {
    const g = groups[i % groups.length]
    workers.push(
      await createWorker(db, admin, {
        docNumber: String(40000000 + i * 137),
        firstNames: NAMES[i % NAMES.length],
        lastNames: SURNAMES[(i * 5) % SURNAMES.length],
        companyId: g.companyId,
        groupId: g.id,
        area: g.name,
        startDate: start,
      }),
    )
  }
  for (let d = 30; d >= 0; d--) {
    const date = addDays(today(), -d)
    for (const [i, w] of workers.entries()) {
      for (const meal of ['desayuno', 'almuerzo', 'cena']) {
        if ((i * 7 + d * 3 + meal.length) % 5 === 0) continue // algunos no comen
        if ((i + d) % 9 === 0) break // día libre
        await registerConsumption(db, admin, { workerId: w.id, date, mealTypeId: meal })
      }
    }
  }
  for (let d = 30; d >= 0; d--) for (const [i, w] of workers.entries()) if ((i + d) % 9 === 0) await setMark(db, admin, w.id, addDays(today(), -d), 'DL').catch(() => {})
  await registerPayment(db, admin, { date: addDays(today(), -12), amount: 150000, method: 'Transferencia', reference: 'DEMO-0001', paidBy: abc.name, accountType: 'empresa', accountId: abc.id })
  await registerPayment(db, admin, { date: addDays(today(), -5), amount: 5000, method: 'Efectivo', paidBy: 'El mismo trabajador', accountType: 'trabajador', accountId: workers[4].id })
  await db.settings.put({ key: 'demo', value: true })
  return admin
}
