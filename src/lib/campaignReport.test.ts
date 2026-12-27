import { expect, it } from 'vitest'
import { ComedorDB } from '../db/schema'
import { campaignPdf, campaignPdfName } from './campaignPdf'
import { buildCampaignReport } from './campaignReport'
import { createUser, createWorker, markCobros, registerConsumption, registerExtra, saveCompany, saveGroup, seedDefaults, setMark, setPayerRule, transferWorker, voidConsumption } from './engine'

const P = { from: '2026-03-02', to: '2026-03-15' }

it('reporte de campaña: cada grupo con su gente, comidas, marcas, extras y pagos', async () => {
  const db = new ComedorDB('reporte')
  await seedDefaults(db)
  const u = await createUser(db, null, { username: 'admin', name: 'Admin', role: 'admin', password: 'secreto123' })
  const mina = await saveCompany(db, u, { name: 'Minera Prueba' })
  const otra = await saveCompany(db, u, { name: 'Minera Otra' })
  const [planta, camp, vacio, ajeno] = await Promise.all([[mina, 'Planta'], [mina, 'Campañistas'], [mina, 'Vacío'], [otra, 'Ajeno']].map(([c, name]) => saveGroup(db, u, { companyId: (c as typeof mina).id, name: name as string })))
  await setPayerRule(db, u, { scope: 'general', mode: 'empresa', from: '2026-01-01' })
  await setPayerRule(db, u, { scope: 'grupo', scopeId: camp.id, mode: 'trabajador', from: '2026-01-01' })
  let doc = 10000000
  const person = (firstNames: string, companyId: string, groupId: string) => createWorker(db, u, { docNumber: String(doc++), firstNames, lastNames: 'Ñahui', companyId, groupId, startDate: '2026-01-01' })
  const ana = await person('Ana', mina.id, planta.id)
  const beto = await person('Beto', mina.id, planta.id)
  await person('Carla', mina.id, planta.id)
  await person('Dora', mina.id, vacio.id)
  const eva = await person('Eva', otra.id, ajeno.id)
  const eat = (w: { id: string }, date: string, ...meals: string[]) => Promise.all(meals.map((mealTypeId) => registerConsumption(db, u, { workerId: w.id, date, mealTypeId })))

  await eat(ana, '2026-03-02', 'desayuno', 'almuerzo', 'cena')
  const [bad] = await eat(ana, '2026-03-03', 'almuerzo')
  await voidConsumption(db, u, bad.id, 'error')
  await setMark(db, u, beto.id, '2026-03-02', 'DL')
  await eat(beto, '2026-03-04', 'cena')
  await transferWorker(db, u, beto.id, { date: '2026-03-10', companyId: mina.id, groupId: camp.id })
  await eat(beto, '2026-03-10', 'almuerzo', 'cena')
  await eat(beto, '2026-03-16', 'almuerzo') // campaña siguiente
  await eat(eva, '2026-03-02', 'almuerzo') // otro sector
  await registerExtra(db, u, { companyId: mina.id, date: '2026-03-05', dish: 'Pachamanca', qty: 2, unitPrice: 2500, forWhom: 'Sociedad' })
  await markCobros(db, u, [{ workerId: beto.id, groupId: camp.id, ...P }], () => 'Beto')

  const r = await buildCampaignReport(db, mina.id, P)
  expect(r.groups.map((g) => g.name)).toEqual(['Campañistas', 'Planta', 'Platos extras'])
  const [c, p, x] = r.groups
  expect(p.rows.map((w) => [w.name, w.qty])).toEqual([['Ñahui, Ana', 3], ['Ñahui, Beto', 1]])
  expect(p.rows[0].cells[0].qty).toBe(3)
  expect(p.rows[1].cells[0]).toEqual({ qty: 0, mark: 'DL' })
  expect(p.without).toEqual(['Ñahui, Carla'])
  expect(p.dayQty.slice(0, 3)).toEqual([3, 0, 1])
  expect(p.byMeal).toEqual([1, 1, 2])
  expect(c.payers).toEqual(['trabajador'])
  expect([c.qty, c.paid]).toEqual([2, c.total])
  expect(x.extras).toMatchObject([{ dish: 'Pachamanca', qty: 2, total: 5000 }])
  expect(r.emptyGroups).toEqual(['Vacío'])
  expect(r.people).toBe(2)

  const cons = (await db.consumptions.toArray()).filter((k) => k.status === 'vigente' && k.companyId === mina.id && k.date <= P.to)
  expect(r.total).toBe(cons.reduce((s, k) => s + k.total, 0))
  expect(r.due).toBe(r.total)

  const pdf = campaignPdf(r)
  expect(pdf.getNumberOfPages()).toBe(2)
  expect(pdf.output().startsWith('%PDF-')).toBe(true)
  expect(campaignPdfName(r)).toBe('reporte-prueba-2026-03-02-al-2026-03-15.pdf')
})
