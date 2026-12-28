import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { ComedorDB } from '../db/schema'
import { isAuto, markAbsentCampanistas } from './autoAbsent'

let db: ComedorDB
let n = 0
const at = '2026-12-01T00:00:00.000Z'
const D = '2026-12-28'
const NEXT = '2026-12-29'

beforeEach(async () => {
  db = new ComedorDB(`auto-${++n}`)
  await db.groups.bulkAdd([
    { id: 'camp', companyId: 'cortada', name: 'Campañistas', active: true, createdAt: at },
    { id: 'camp0', companyId: 'f0', name: 'Campañistas', active: true, createdAt: at },
    { id: 'plan', companyId: 'cortada', name: 'Planilla', active: true, createdAt: at },
  ])
  for (const [id, groupId, companyId, end] of [['ana', 'camp', 'cortada'], ['beto', 'camp', 'cortada'], ['caro', 'camp', 'cortada'], ['retirado', 'camp', 'cortada', '2026-12-20'], ['pepe', 'plan', 'cortada'], ['rosa', 'plan', 'cortada'], ['fito', 'camp0', 'f0']] as const) {
    await db.workers.add({ id, docNumber: id, firstNames: id, lastNames: '', status: 'activo', createdAt: at })
    await db.assignments.add({ id: `a-${id}`, workerId: id, groupId, companyId, from: '2026-12-01', to: null, createdAt: at })
    await db.servicePeriods.add({ id: `s-${id}`, workerId: id, start: '2026-12-01', end: end ?? null })
  }
})
const eat = (workerId: string, date = D, companyId = 'cortada') =>
  db.consumptions.add({ id: `${workerId}-${date}`, date, createdAt: at, workerId, companyId, groupId: 'g', mealTypeId: 'cena', qty: 1, unitPrice: 1500, total: 1500, status: 'vigente', createdBy: 'u' })
const list = async () => (await db.marks.toArray()).map((m) => `${m.workerId} ${m.date} ${m.code}`).sort()

it('solo al terminar el día, y solo a campañistas sin ninguna comida ni marca', async () => {
  await eat('ana') // una sola comida: se queda como está
  await db.marks.add({ id: 'dl', workerId: 'caro', date: D, code: 'DL', createdBy: 'u', createdAt: at })
  await markAbsentCampanistas(db, D)
  expect(await list()).toEqual([`caro ${D} DL`])
  expect(await markAbsentCampanistas(db, NEXT)).toEqual({ added: 1, removed: 0 })
  expect(await list()).toEqual([`beto ${D} X`, `caro ${D} DL`])
  expect(await markAbsentCampanistas(db, NEXT)).toEqual({ added: 0, removed: 0 })
})

it('no marca un sector sin comidas anotadas ni los días anteriores al 28/12', async () => {
  await eat('pepe', '2026-12-27')
  await eat('pepe')
  await markAbsentCampanistas(db, NEXT)
  expect(await list()).toEqual([`ana ${D} X`, `beto ${D} X`, `caro ${D} X`])
})

it('si llega tarde una comida, la marca automática se quita; la puesta a mano no', async () => {
  await eat('pepe')
  await db.marks.add({ id: 'x', workerId: 'ana', date: D, code: 'X', createdBy: 'u', createdAt: at })
  await markAbsentCampanistas(db, NEXT)
  await eat('beto')
  await eat('ana')
  expect(await markAbsentCampanistas(db, NEXT)).toEqual({ added: 0, removed: 1 })
  const marks = await db.marks.toArray()
  expect(marks.find((m) => m.workerId === 'beto')).toBeUndefined()
  expect(isAuto(marks.find((m) => m.workerId === 'ana'))).toBe(false)
})
