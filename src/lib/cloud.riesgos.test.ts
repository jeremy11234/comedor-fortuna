import { expect, it } from 'vitest'
import 'fake-indexeddb/auto'
const store = new Map<string, string>()
const g = globalThis as Record<string, unknown>
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() }
Object.defineProperty(g, 'navigator', { value: { onLine: true }, configurable: true })

type Row = { tbl: string; id: string; data: Record<string, unknown> | null; deleted: boolean; seq: number }
function server() {
  const rows = new Map<string, Row>()
  let seq = 0
  const hooks: { during?: () => Promise<void> } = {}
  const upsert = async (list: Omit<Row, 'seq'>[]) => {
    const copy = JSON.parse(JSON.stringify(list)) as Omit<Row, 'seq'>[]
    const h = hooks.during; hooks.during = undefined
    if (h) await h()
    for (const r of copy) rows.set(`${r.tbl}|${r.id}`, { ...r, seq: ++seq })
    return { error: null }
  }
  const from = () => {
    let gt = 0
    const api = { select: () => api, gt: (_: string, v: number) => { gt = v; return api }, order: () => api, limit: () => api, upsert, then: (res: (v: unknown) => void) => res({ data: JSON.parse(JSON.stringify([...rows.values()].filter((r) => r.seq > gt).sort((a, b) => a.seq - b.seq))), error: null }) }
    return api
  }
  return { rows, hooks, upsert, client: { from, auth: { getSession: async () => ({ data: { session: { user: {} } } }) } } }
}

const C = await import('./cloud')
const { db } = await import('../db/schema')
C.__useTestClient(server().client)
C.trackChanges(db)
async function fresh() {
  const s = server()
  C.__useTestClient(s.client)
  for (const t of db.tables) await t.clear()
  await C.syncNow()
  localStorage.setItem('fortuna-cloud-seq', '0')
  s.rows.clear()
  return s
}
const worker = (id: string, name: string, doc = id) => ({ id, docNumber: doc, firstNames: name, lastNames: '', status: 'activo' as const, createdAt: 'x' })

it('un cambio hecho mientras se envía el anterior no se pierde', async () => {
  const s = await fresh()
  await db.workers.add(worker('w1', 'Ana'))
  s.hooks.during = async () => { await db.workers.update('w1', { firstNames: 'Ana María' }) }
  await C.syncNow()
  await C.syncNow()
  expect(s.rows.get('workers|w1')!.data!.firstNames).toBe('Ana María')
  expect(C.pendingCount()).toBe(0)
})

it('dos equipos marcan "No vino" a la misma persona el mismo día: se sigue recibiendo', async () => {
  const s = await fresh()
  const mark = (id: string) => ({ id, workerId: 'w1', date: '2026-12-25', code: 'X', createdBy: 'u', createdAt: id })
  await db.marks.add(mark('m-aqui'))
  await s.upsert([{ tbl: 'marks', id: 'm-otro', data: mark('m-otro'), deleted: false }, { tbl: 'workers', id: 'w9', data: worker('w9', 'Rosa'), deleted: false }])
  await C.syncNow()
  await C.syncNow()
  expect(C.syncState().status).toBe('al-dia')
  expect((await db.workers.get('w9'))?.firstNames).toBe('Rosa')
  expect(await db.marks.count()).toBe(1)
})

it('cambiar una marca (borrar + crear) llega al otro equipo', async () => {
  const s = await fresh()
  const mark = (id: string, code: string) => ({ id, workerId: 'w1', date: '2026-12-25', code, createdBy: 'u', createdAt: id })
  await s.upsert([{ tbl: 'marks', id: 'm1', data: mark('m1', 'X'), deleted: false }])
  await C.syncNow()
  // el otro equipo la cambia: el alta puede llegar antes que el borrado
  await s.upsert([{ tbl: 'marks', id: 'm2', data: mark('m2', 'DL'), deleted: false }, { tbl: 'marks', id: 'm1', data: null, deleted: true }])
  await C.syncNow()
  expect(C.syncState().status).toBe('al-dia')
  expect((await db.marks.toArray()).map((m) => m.code)).toEqual(['DL'])
})

it('el mismo DNI o el mismo pago creado en dos equipos: se conservan los dos', async () => {
  const s = await fresh()
  const pay = (id: string) => ({ id, date: '2026-12-25', amount: 1500, method: 'Yape', reference: '123', paidBy: 'Ana', accountType: 'trabajador', accountId: 'a', status: 'vigente', createdBy: 'u', createdAt: id })
  await db.workers.add(worker('b-aqui', 'Ana', '777'))
  await db.payments.add(pay('p2') as never)
  await s.upsert([{ tbl: 'workers', id: 'a-otro', data: worker('a-otro', 'Ana', '777'), deleted: false }, { tbl: 'payments', id: 'p1', data: pay('p1'), deleted: false }])
  await C.syncNow()
  await C.syncNow()
  expect(C.syncState().status).toBe('al-dia')
  expect((await db.workers.toArray()).map((w) => w.docNumber).sort()).toEqual(['777', '777-repetido-b-aqui'])
  expect(await db.payments.count()).toBe(2)
  expect(s.rows.get('workers|b-aqui')!.data!.docNumber).toBe('777-repetido-b-aqui')
  expect(C.pendingCount()).toBe(0)
})

it('un registro que no está en el equipo nunca se borra de la base', async () => {
  const s = await fresh()
  await s.upsert([{ tbl: 'workers', id: 'w1', data: worker('w1', 'Ana'), deleted: false }])
  await db.transaction('rw', db.workers, async () => { await db.workers.add(worker('w1', 'Ana')); throw new Error('se cortó') }).catch(() => {})
  await C.syncNow()
  expect(s.rows.get('workers|w1')!.deleted).toBe(false)
  expect((await db.workers.get('w1'))?.firstNames).toBe('Ana')
})

it('después de estar sin internet, lo marcado se envía al volver la señal', async () => {
  const s = await fresh()
  const nav = globalThis.navigator
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
  await C.syncNow()
  expect(C.syncState().status).toBe('sin-internet')
  await db.workers.add(worker('w1', 'Ana'))
  await C.syncNow()
  expect(C.pendingCount()).toBe(1)
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true })
  await C.syncNow()
  expect(C.pendingCount()).toBe(0)
  expect(s.rows.get('workers|w1')!.data!.firstNames).toBe('Ana')
})

it('la inasistencia automática se envía, y una marca puesta a mano en otro equipo le gana', async () => {
  const { markAbsentCampanistas } = await import('./autoAbsent')
  const s = await fresh()
  const at = '2026-12-01T00:00:00.000Z'
  await db.groups.add({ id: 'camp', companyId: 'c', name: 'Campañistas', active: true, createdAt: at })
  for (const id of ['ana', 'beto', 'caro']) {
    await db.workers.add(worker(id, id))
    await db.assignments.add({ id, workerId: id, companyId: 'c', groupId: 'camp', from: '2026-12-01', createdAt: at })
    await db.servicePeriods.add({ id, workerId: id, start: '2026-12-01' })
  }
  await db.consumptions.add({ id: 'c1', date: '2026-12-28', createdAt: at, workerId: 'caro', companyId: 'c', groupId: 'camp', mealTypeId: 'cena', qty: 1, unitPrice: 1500, total: 1500, status: 'vigente', createdBy: 'u' })
  await markAbsentCampanistas(db, '2026-12-29')
  await C.syncNow()
  expect(s.rows.get('marks|auto-2026-12-28-ana')!.deleted).toBe(false)
  // otro equipo, sin internet ese día, había puesto "día libre" a Ana
  await s.upsert([{ tbl: 'marks', id: 'dl', data: { id: 'dl', workerId: 'ana', date: '2026-12-28', code: 'DL', createdBy: 'u', createdAt: '2026-12-28T15:00:00.000Z' }, deleted: false }])
  await C.syncNow()
  await C.syncNow()
  expect((await db.marks.toArray()).map((m) => `${m.workerId} ${m.code}`).sort()).toEqual(['ana DL', 'beto X'])
  expect(s.rows.get('marks|auto-2026-12-28-ana')!.deleted).toBe(true)
})

it('salir de este equipo no cierra la sesión de los demás', async () => {
  const s = server()
  const calls: unknown[] = []
  C.__useTestClient({ ...s.client, auth: { ...s.client.auth, signOut: async (o: unknown) => { calls.push(o); return { error: null } } } })
  await C.signOutCloud()
  expect(calls).toEqual([{ scope: 'local' }])
})
