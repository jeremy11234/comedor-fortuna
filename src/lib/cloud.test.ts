import { describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'

// navegador mínimo para las pruebas
const store = new Map<string, string>()
const g = globalThis as Record<string, unknown>
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() }
if (!('navigator' in g) || !(g.navigator as { onLine?: boolean }).onLine) Object.defineProperty(g, 'navigator', { value: { onLine: true }, configurable: true })

// Servidor falso con la misma lógica que la tabla records (seq crece en cada cambio)
function fakeServer() {
  const rows = new Map<string, { tbl: string; id: string; data: unknown; deleted: boolean; seq: number }>()
  let seq = 0
  const q = () => {
    const st: { gt?: number; limit?: number; head?: boolean; desc?: boolean } = {}
    const api = {
      select(_c: string, o?: { count?: string; head?: boolean }) { st.head = !!o?.head; return api },
      gt(_f: string, v: number) { st.gt = v; return api },
      order(_f: string, o?: { ascending?: boolean }) { st.desc = o?.ascending === false; return api },
      limit(n: number) { st.limit = n; return api },
      upsert(list: { tbl: string; id: string; data: unknown; deleted: boolean }[]) {
        for (const r of list) rows.set(`${r.tbl}|${r.id}`, { ...r, seq: ++seq })
        return Promise.resolve({ error: null })
      },
      then(res: (v: unknown) => void) {
        let all = [...rows.values()].sort((a, b) => a.seq - b.seq)
        if (st.head) return res({ count: all.length, error: null })
        if (st.gt !== undefined) all = all.filter((r) => r.seq > st.gt!)
        if (st.desc) all.reverse()
        if (st.limit) all = all.slice(0, st.limit)
        res({ data: JSON.parse(JSON.stringify(all)), error: null })
      },
    }
    return api
  }
  return { rows, client: { from: () => q(), auth: { getSession: async () => ({ data: { session: { user: {} } } }) } } }
}

describe('compartir datos entre equipos', () => {
  it('lo que marca un equipo llega al otro, y un borrado también', async () => {
    const server = fakeServer()
    // equipo A
    localStorage.clear()
    const A = await import('./cloud')
    A.__useTestClient(server.client)
    const { ComedorDB } = await import('../db/schema')
    const dbA = new ComedorDB('A-' + Math.random())
    // el módulo usa el db por defecto: probamos con él
    const { db } = await import('../db/schema')
    A.trackChanges(db)
    await db.companies.add({ id: 'c1', name: 'Minera', active: true, createdAt: 'x' })
    await db.workers.add({ id: 'w1', docNumber: 'D1', firstNames: 'Ana', lastNames: '', status: 'activo', createdAt: 'x' })
    await new Promise((r) => setTimeout(r, 80))
    expect(A.pendingCount()).toBe(2)
    await A.syncNow()
    expect(A.pendingCount()).toBe(0)
    expect(server.rows.size).toBe(2)
    // un cambio y un borrado
    await db.workers.update('w1', { firstNames: 'Ana María' })
    await db.companies.delete('c1')
    await A.syncNow()
    expect((server.rows.get('workers|w1')!.data as { firstNames: string }).firstNames).toBe('Ana María')
    expect(server.rows.get('companies|c1')!.deleted).toBe(true)
    // otro equipo (B): primera vez baja todo
    await db.delete()
    await db.open()
    localStorage.clear()
    const r = await A.firstSync(() => {})
    expect(r).toBe('bajado')
    expect((await db.workers.get('w1'))!.firstNames).toBe('Ana María')
    expect(await db.companies.get('c1')).toBeUndefined()
    expect(A.pendingCount()).toBe(0) // lo bajado no se vuelve a enviar
    // un cambio en el servidor (de otro equipo) llega con syncNow
    await server.client.from().upsert([{ tbl: 'workers', id: 'w2', data: { id: 'w2', docNumber: 'D2', firstNames: 'Beto', lastNames: '', status: 'activo', createdAt: 'x' }, deleted: false }])
    await A.syncNow()
    expect((await db.workers.get('w2'))!.firstNames).toBe('Beto')
    expect(A.pendingCount()).toBe(0)
    void dbA
  })

  it('sube a la base vacía todo junto y deja el equipo listo', async () => {
    const server = fakeServer()
    localStorage.clear()
    const A = await import('./cloud')
    A.__useTestClient(server.client)
    const { db } = await import('../db/schema')
    const rows = Array.from({ length: 2500 }, (_, i) => ({ tbl: 'marks', id: `m${i}`, data: { id: `m${i}`, workerId: `w${i}`, date: '2026-12-01', code: 'DL', createdBy: 'u', createdAt: 'x' } }))
    expect(await A.firstSync(() => {})).toBe('vacia')
    await A.uploadAll(rows, () => {})
    expect(server.rows.size).toBe(2500)
    expect(await db.marks.count()).toBe(2500)
    expect(A.deviceReady()).toBe(true)
    await A.syncNow()
    expect(A.pendingCount()).toBe(0)
  })
})

describe('copias de seguridad automáticas', () => {
  it('guarda una copia por día y al volver a ella borra lo posterior', async () => {
    const server = fakeServer()
    const files = new Map<string, Blob>()
    const storage = {
      from: () => ({
        list: async () => ({ data: [...files.keys()].sort().reverse().map((name) => ({ name, metadata: { size: files.get(name)!.size } })), error: null }),
        upload: async (name: string, b: Blob) => { files.set(name, b); return { error: null } },
        download: async (name: string) => ({ data: files.get(name) ?? null, error: files.has(name) ? null : { message: 'no' } }),
        remove: async (names: string[]) => { names.forEach((n) => files.delete(n)); return { error: null } },
      }),
    }
    localStorage.clear()
    const C = await import('./cloud')
    C.__useTestClient({ ...server.client, storage })
    const { db } = await import('../db/schema')
    C.trackChanges(db)
    for (const t of db.tables) await t.clear()
    await db.workers.add({ id: 'k1', docNumber: 'K1', firstNames: 'Rosa', lastNames: '', status: 'activo', createdAt: 'x' })
    await db.consumptions.add({ id: 'c1', workerId: 'k1' } as never)
    await db.settings.put({ key: 'lastBackupAt', value: 'local' } as never)
    await new Promise((r) => setTimeout(r, 50))
    await C.syncNow()
    expect(await C.dailyBackup()).toBe('hecha')
    expect(await C.dailyBackup()).toBe('ya-habia') // una sola por día
    const [copy] = await C.listBackups()
    expect(copy.name).toMatch(/^\d{4}-\d{2}-\d{2}\.json\.gz$/)
    // después de la copia se registra algo más
    await db.workers.add({ id: 'k2', docNumber: 'K2', firstNames: 'Luis', lastNames: '', status: 'activo', createdAt: 'x' })
    await new Promise((r) => setTimeout(r, 50))
    await C.syncNow()
    expect(server.rows.get('workers|k2')?.deleted).toBe(false)
    await C.restoreBackup(copy.name, () => {})
    expect(server.rows.get('workers|k2')?.deleted).toBe(true)
    expect(server.rows.get('workers|k1')?.deleted).toBe(false)
    expect(await db.workers.get('k2')).toBeUndefined()
    expect((await db.workers.get('k1'))?.firstNames).toBe('Rosa')
    expect((await db.settings.get('lastBackupAt'))?.value).toBe('local')
    expect(C.pendingCount()).toBe(0)
  })
})

describe('contraseña para cambiar de sector', () => {
  it('con internet la confirma la base; sin internet, la huella guardada', async () => {
    const server = fakeServer()
    const auth = {
      ...server.client.auth,
      signInWithPassword: async ({ password }: { password: string }) => (password === 'clave-buena' ? { data: { session: {} }, error: null } : { data: {}, error: { message: 'Invalid login credentials' } }),
    }
    localStorage.clear()
    const C = await import('./cloud')
    C.__useTestClient({ ...server.client, auth })
    await C.signInCloud('comedor', 'clave-buena')
    expect(localStorage.getItem('fortuna-cloud-pw')).not.toContain('clave-buena')
    expect(await C.checkPassword('clave-buena')).toBe(true)
    expect(await C.checkPassword('otra')).toBe(false)
    const nav = globalThis.navigator as { onLine: boolean }
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
    expect(await C.checkPassword('clave-buena')).toBe(true)
    expect(await C.checkPassword('otra')).toBe(false)
    Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true })
  })
})
