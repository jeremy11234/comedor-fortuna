// @ts-ignore: módulo de Node solo para pruebas
import { existsSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { ComedorDB } from '../db/schema'
import { accountView } from './engine'
import { importExcelData, importSectorData, type ExcelData, type SectorData } from './importExcel'

// Usa el archivo real solo si está en este equipo (contiene datos personales y no va en el código).
// @ts-ignore: variable de Node solo para pruebas
const FILE: string = process.env.COMEDOR_DATOS ?? '/tmp/out/datos.json'
const real = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as ExcelData) : null

const tiny: ExcelData = {
  app: 'comedor-fortuna', kind: 'excel-import', version: 1, generatedAt: '2026-12-22T00:00:00',
  prices: [{ amount: 1200, from: '2026-01-01', to: '2026-11-30' }, { amount: 1500, from: '2026-12-01' }],
  companies: [{ key: 'c', name: 'Contrata A' }],
  groups: [{ key: 'c/g', companyKey: 'c', name: 'Grupo' }],
  workers: [
    { key: 'w1', firstNames: 'Ana', lastNames: 'Prueba', doc: '12345678', companyKey: 'c', groupKey: 'c/g', placeholder: false, start: '2026-11-30', retired: null },
    { key: 'w2', firstNames: 'Kevin', lastNames: '', doc: '12345678', companyKey: 'c', groupKey: 'c/g', placeholder: false, start: '2026-11-30', retired: '2026-12-02' },
  ],
  consumptions: [
    { workerKey: 'w1', date: '2026-11-30', meal: 'almuerzo', qty: 1, unit: 1200, sheet: 'x' },
    { workerKey: 'w1', date: '2026-12-01', meal: 'almuerzo', qty: 1, unit: 1500, sheet: 'x' },
    { workerKey: 'w2', date: '2026-12-01', meal: 'cena', qty: 1, unit: 1500, sheet: 'x' },
  ],
  marks: [{ workerKey: 'w1', date: '2026-12-02', code: 'DL' }],
  checks: [], notes: [],
}

describe('importar datos de los Excel', () => {
  let db: ComedorDB
  beforeEach(async () => {
    db = new ComedorDB(`t-${crypto.randomUUID()}`)
  })

  it('carga empresas, trabajadores, consumos y marcas, y cobra a la empresa', async () => {
    const { summary } = await importExcelData(db, tiny)
    expect(summary).toMatchObject({ companies: 1, workers: 2, consumptions: 3, total: 4200, marks: 1, withoutDoc: 1 })
    const c = await db.companies.toCollection().first()
    const acc = await accountView(db, 'empresa', c!.id)
    expect(acc.charged).toBe(4200)
    const kevin = await db.workers.filter((w) => w.firstNames === 'Kevin').first()
    expect(kevin).toMatchObject({ status: 'retirado', lastNames: '' })
    expect(kevin!.docNumber).toMatch(/^SD-/)
    expect((await db.servicePeriods.where('workerId').equals(kevin!.id).first())!.end).toBe('2026-12-01')
    expect(await db.users.count()).toBe(1)
  })

  it.skipIf(!real)('el archivo real cuadra con los totales de cada hoja', async () => {
    const { summary } = await importExcelData(db, real!)
    const expected = real!.checks.reduce((s, c) => s + c.imported, 0) * 100
    expect(summary.total).toBe(expected)
    const all = await accountView(db, 'todo', null)
    expect(all.consumed).toBe(expected)
    expect(all.charged).toBe(expected)
    // liquidación del 23/11 al 06/12 de la planilla (minera)
    const minera = await db.companies.filter((c) => c.name === 'Minera Fortuna 0').first()
    const dic = await accountView(db, 'empresa', minera!.id, '2026-11-23', '2026-12-06')
    // ahora todo está en la mina, que incluye a las contratas: el consumo es de todos
    // dos sectores: Fortuna 0 con todo lo cargado, y Fortuna Cortada vacío
    expect((await db.companies.toArray()).map((c) => c.name).sort()).toEqual(['Minera Fortuna 0', 'Minera Fortuna Cortada'])
    expect(minera!.name).toBe('Minera Fortuna 0')
    const nov = await accountView(db, 'empresa', minera!.id, '2026-11-09', '2026-11-22')
    // la mina paga planilla, Diovic, Planta, visitantes e IMM
    expect(nov.charged).toBe((60732 + 2520 + 3240 + 708 + 2592) * 100)
    const lay = await db.groups.filter((g) => g.name === 'Layme').first()
    expect((await accountView(db, 'grupo', lay!.id)).charged).toBe(4536 * 100)
    const imm = await db.groups.filter((g) => g.name === 'IMM').first()
    expect((await accountView(db, 'grupo', imm!.id)).charged).toBe(0)
    const camp = await db.groups.filter((g) => g.name === 'Campañistas').first()
    expect((await accountView(db, 'grupo', camp!.id)).charged).toBe(0)
    const campCharges = (await db.charges.toArray()).filter((c) => c.payerType === 'trabajador').reduce((s, c) => s + c.amount, 0)
    // solo los campañistas pagan cada uno lo suyo
    expect(campCharges).toBe(5976 * 100)
    expect(dic.consumed).toBeGreaterThan(0)
  }, 240000)
})

describe('cargar un sector desde sus Excel (Fortuna Cortada)', () => {
  const cortada: SectorData = {
    app: 'comedor-fortuna', kind: 'sector-import', version: 1, sector: 'Minera Fortuna Cortada', generatedAt: '2026-12-23T00:00:00',
    groups: [
      { key: 'P', name: 'Planilla sociedad', payer: 'empresa' },
      { key: 'C', name: 'Contrata Colca', payer: 'grupo' },
      { key: 'K', name: 'Campañistas', payer: 'trabajador' },
    ],
    workers: [
      { key: 'a', firstNames: 'ANA CORTADA', lastNames: '', doc: null, companyKey: 'cortada', groupKey: 'P', placeholder: false, start: '2026-12-01', retired: null },
      { key: 'b', firstNames: 'BETO COLCA', lastNames: '', doc: null, companyKey: 'cortada', groupKey: 'C', placeholder: false, start: '2026-12-01', retired: null },
      { key: 'c', firstNames: 'CARLA CAMPO', lastNames: '', doc: null, companyKey: 'cortada', groupKey: 'K', placeholder: false, start: '2026-12-01', retired: null },
    ],
    consumptions: [
      { workerKey: 'a', date: '2026-12-01', meal: 'almuerzo', qty: 1, unit: 1500, sheet: 'x' },
      { workerKey: 'b', date: '2026-12-01', meal: 'almuerzo', qty: 1, unit: 1500, sheet: 'x' },
      { workerKey: 'c', date: '2026-12-01', meal: 'cena', qty: 1, unit: 1500, sheet: 'x' },
    ],
    marks: [{ workerKey: 'a', date: '2026-12-02', code: 'DL' }],
    extras: [{ date: '2026-12-01', dish: 'Pachamanca', forWhom: 'Sociedad', qty: 2, unit: 3000 }],
    checks: [], notes: [],
  }

  it('agrega el sector sin tocar Fortuna 0, y cada grupo paga según su regla', async () => {
    const db = new ComedorDB(`t-${crypto.randomUUID()}`)
    const { user } = await importExcelData(db, tiny)
    const before = await accountView(db, 'todo', null)
    const s = await importSectorData(db, user, cortada)
    expect(s).toMatchObject({ workers: 3, consumptions: 3, total: 4500, marks: 1, extras: 1, extrasTotal: 6000 })
    // lo de antes sigue igual
    const other = (await db.consumptions.toArray()).filter((c) => c.companyId !== s.sectorId)
    expect(other.reduce((t, c) => t + c.total, 0)).toBe(before.consumed)
    // la empresa paga la planilla y los extras; la contrata y la campañista, lo suyo
    expect((await accountView(db, 'empresa', s.sectorId)).charged).toBe(1500 + 6000)
    const colca = await db.groups.filter((g) => g.name === 'Contrata Colca').first()
    expect((await accountView(db, 'grupo', colca!.id)).charged).toBe(1500)
    const carla = await db.workers.filter((w) => w.firstNames === 'CARLA CAMPO').first()
    expect((await accountView(db, 'trabajador', carla!.id)).charged).toBe(1500)
    // volver a cargar no duplica
    await importSectorData(db, user, cortada)
    expect((await db.consumptions.where('companyId').equals(s.sectorId).count())).toBe(4)
    expect((await db.groups.where('companyId').equals(s.sectorId).count())).toBe(4)
    expect((await db.consumptions.toArray()).filter((c) => c.companyId !== s.sectorId).length).toBe(other.length)
  })

  const realCortada = existsSync('/tmp/out/cortada.json') ? (JSON.parse(readFileSync('/tmp/out/cortada.json', 'utf8')) as SectorData) : null
  it.skipIf(!real || !realCortada)('el archivo real de Cortada se suma sin cambiar Fortuna 0', async () => {
    const db = new ComedorDB(`t-${crypto.randomUUID()}`)
    const { user, summary } = await importExcelData(db, real!)
    const s = await importSectorData(db, user, realCortada!)
    expect(s.total).toBe(Math.round(realCortada!.checks.reduce((t, c) => t + c.imported, 0) * 100))
    const main = await db.companies.filter((c) => c.name === 'Minera Fortuna 0').first()
    const mainCons = await db.consumptions.where('companyId').equals(main!.id).toArray()
    expect(mainCons.reduce((t, c) => t + c.total, 0)).toBe(summary.total)
  }, 240000)
})
