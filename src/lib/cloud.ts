import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import Dexie, { type Transaction } from 'dexie'
import { db, type ComedorDB } from '../db/schema'

/**
 * Base de datos en línea (Supabase) para que varios equipos compartan los datos.
 *
 * - Cada equipo sigue trabajando con su copia local (IndexedDB), con o sin señal.
 * - Lo que cambia en el equipo se marca y se envía cuando hay internet.
 * - Lo que cambiaron otros equipos se recibe por orden (número `seq` del servidor).
 *
 * La dirección y la clave pública del proyecto llegan al compilar (VITE_SUPABASE_URL y
 * VITE_SUPABASE_KEY). Sin ellas la app funciona como antes, solo en este equipo.
 * La clave pública no da acceso a nada sin iniciar sesión: el servidor solo deja leer y
 * escribir al usuario del comedor (reglas RLS).
 */

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined
const KEY_ = import.meta.env.VITE_SUPABASE_KEY as string | undefined
export let CLOUD_ENABLED = !!(URL_ && KEY_)

/** El usuario se escribe como una palabra; Supabase pide un correo, así que se arma uno interno. */
const EMAIL_DOMAIN = 'comedor-fortuna.app'
export const toEmail = (user: string) => `${user.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '')}@${EMAIL_DOMAIN}`

let client: SupabaseClient | null = null
/** Solo para pruebas: usar un cliente falso. */
export function __useTestClient(c: unknown) {
  client = c as SupabaseClient
  CLOUD_ENABLED = true
}
export function cloud(): SupabaseClient {
  if (client) return client
  if (!CLOUD_ENABLED) throw new Error('La conexión en línea no está configurada.')
  client ??= createClient(URL_!, KEY_!, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: AUTH_KEY },
    global: { fetch: fetchWithTimeout },
  })
  return client
}

const AUTH_KEY = 'fortuna-cloud-auth'
/** Este equipo ya entró alguna vez y no ha salido (aunque ahora no haya internet para renovar la sesión). */
export const hasStoredSession = () => !!localStorage.getItem(AUTH_KEY)

/** Con mala señal un pedido puede quedar colgado para siempre y frenar los envíos: se corta y se reintenta después. */
const fetchWithTimeout: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const ctl = new AbortController()
  const stop = () => ctl.abort()
  if (init?.signal?.aborted) stop()
  init?.signal?.addEventListener('abort', stop)
  // las copias diarias pesan varios MB: se les da más tiempo
  const t = setTimeout(stop, url.includes('/storage/') ? 300_000 : 45_000)
  try {
    const res = await fetch(input, { ...init, signal: ctl.signal })
    // el tiempo también cuenta mientras baja el contenido
    const body = res.status === 204 || res.status === 304 || init?.method === 'HEAD' ? null : await res.blob()
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  } finally {
    clearTimeout(t)
    init?.signal?.removeEventListener('abort', stop)
  }
}

/** Tablas que se comparten entre equipos. La auditoría queda en cada equipo. */
export const SYNCED = ['companies', 'groups', 'workers', 'assignments', 'servicePeriods', 'mealTypes', 'priceRules', 'payerRules', 'consumptions', 'charges', 'payments', 'settlements', 'users', 'settings', 'marks'] as const
type SyncedTable = (typeof SYNCED)[number]
/** Ajustes propios de cada equipo, que no se comparten. */
const LOCAL_SETTINGS = new Set(['lastBackupAt', 'resetOffer'])

const keyOf = (table: SyncedTable, obj: Record<string, unknown>) => String(table === 'settings' ? obj.key : obj.id)

/* ---------------------------------------------------------------- Cambios pendientes */

const PENDING = 'fortuna-cloud-pending'
const LAST_SEQ = 'fortuna-cloud-seq'
/** Último cambio de la base que ya recibió este equipo. */
export const lastSeq = () => localStorage.getItem(LAST_SEQ) ?? '0'
type Pending = Record<string, 1 | 0> // "tabla|id" -> 1 (enviar el registro) / 0 (enviar borrado)

let pending: Pending = (() => {
  try {
    return JSON.parse(localStorage.getItem(PENDING) || '{}') as Pending
  } catch {
    return {}
  }
})()
let saveTimer: ReturnType<typeof setTimeout> | null = null
function savePending() {
  // se guarda enseguida (el equipo puede apagarse); varias escrituras seguidas se juntan
  if (saveTimer) return
  saveTimer = setTimeout(flushPending, 50)
}
function flushPending() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  localStorage.setItem(PENDING, JSON.stringify(pending))
}
/** Número del último cambio de cada registro: si cambia mientras se envía, se vuelve a enviar. */
const stamps = new Map<string, number>()
let stamp = 0
function markPending(table: SyncedTable, id: string, v: 1 | 0) {
  const k = `${table}|${id}`
  pending[k] = v
  stamps.set(k, ++stamp)
  savePending()
}
/** Quita de pendientes lo ya enviado, salvo lo que cambió mientras se enviaba. */
function clearSent(sent: [key: string, stamp: number | undefined][]) {
  for (const [k, n] of sent) {
    if (stamps.get(k) !== n) continue
    delete pending[k]
    stamps.delete(k)
  }
  savePending()
}
export const pendingCount = () => Object.keys(pending).length

const REMOTE = '__fromCloud'
const isRemote = (tx?: Transaction) => !!(tx as unknown as Record<string, unknown> | undefined)?.[REMOTE]

/** Anota cada cambio local para enviarlo. Los cambios que llegan del servidor no se anotan. */
export function trackChanges(d: ComedorDB = db) {
  if (!CLOUD_ENABLED) return
  for (const t of SYNCED) {
    const table = d.table(t)
    const mark = (id: string, v: 1 | 0, tx?: Transaction) => {
      if (isRemote(tx)) return
      if (t === 'settings' && LOCAL_SETTINGS.has(id)) return
      markPending(t, id, v)
      scheduleSync()
    }
    table.hook('creating', function (key, obj, tx) {
      mark(String(key ?? keyOf(t, obj as Record<string, unknown>)), 1, tx)
    })
    table.hook('updating', function (_mods, key, _obj, tx) {
      mark(String(key), 1, tx)
    })
    table.hook('deleting', function (key, _obj, tx) {
      mark(String(key), 0, tx)
    })
  }
}

/* ---------------------------------------------------------------- Sesión */

export async function getSession(): Promise<Session | null> {
  if (!CLOUD_ENABLED) return null
  return (await cloud().auth.getSession()).data.session
}

export async function signInCloud(user: string, password: string) {
  const { data, error } = await cloud().auth.signInWithPassword({ email: toEmail(user), password })
  if (error) throw new Error(error.message.includes('Invalid login') ? 'Usuario o contraseña incorrectos.' : `No se pudo entrar: ${error.message}`)
  await rememberPassword(user, password)
  return data.session
}

/* ---------------------------------------------------------------- Contraseña para cambiar de sector */

const PW_KEY = 'fortuna-cloud-pw'
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
async function pbkdf2(password: string, saltHex: string) {
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150_000, hash: 'SHA-256' }, key, 256))
}

/** Guarda en el equipo solo una huella de la contraseña (no la contraseña), para comprobarla sin internet. */
async function rememberPassword(user: string, password: string) {
  try {
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer)
    localStorage.setItem(PW_KEY, JSON.stringify({ user, salt, hash: await pbkdf2(password, salt) }))
  } catch { /* sin crypto: se comprobará con internet */ }
}

/**
 * Comprueba la contraseña del comedor (para cambiar de sector).
 * Con internet la confirma la base; sin internet, la huella guardada al entrar.
 */
export async function checkPassword(password: string): Promise<boolean> {
  if (!CLOUD_ENABLED) return true // vista de prueba sin usuario
  const saved = JSON.parse(localStorage.getItem(PW_KEY) ?? 'null') as { user: string; salt: string; hash: string } | null
  const user = saved?.user ?? (await getSession())?.user?.email?.split('@')[0]
  if (!user) return false
  if (navigator.onLine) {
    const { error } = await cloud().auth.signInWithPassword({ email: toEmail(user), password })
    if (!error) { await rememberPassword(user, password); return true }
    if (/invalid login/i.test(error.message)) return false
    // error de red: se comprueba con la huella
  }
  if (!saved) throw new Error('Sin internet no se puede comprobar la contraseña en este equipo. Conéctate y vuelve a intentar.')
  return (await pbkdf2(password, saved.salt)) === saved.hash
}

/** Solo la primera vez: crea el único usuario del comedor. Luego el servidor no deja crear otros. */
export async function createCloudUser(user: string, password: string) {
  const { data, error } = await cloud().auth.signUp({ email: toEmail(user), password })
  if (error) throw new Error(error.message.toLowerCase().includes('signup') ? 'Ya existe el usuario del comedor. Entra con su usuario y contraseña.' : `No se pudo crear: ${error.message}`)
  if (data.session) return data.session
  // la base deja al usuario activo enseguida: se entra con la misma contraseña
  return signInCloud(user, password)
}

export async function signOutCloud() {
  localStorage.removeItem(PW_KEY)
  // 'local': solo sale este equipo. Sin eso, Supabase cierra la sesión de todos los equipos del comedor.
  if (CLOUD_ENABLED) await cloud().auth.signOut({ scope: 'local' })
}

/* ---------------------------------------------------------------- Envío y recepción */

export type SyncState = { status: 'apagado' | 'sin-sesion' | 'sincronizando' | 'al-dia' | 'sin-internet' | 'error'; pending: number; at?: string; error?: string }
let state: SyncState = { status: CLOUD_ENABLED ? 'sin-sesion' : 'apagado', pending: pendingCount() }
const listeners = new Set<(s: SyncState) => void>()
const setState = (s: Partial<SyncState>) => {
  state = { ...state, ...s, pending: pendingCount() }
  for (const l of listeners) l(state)
}
export const syncState = () => state
export function onSyncState(f: (s: SyncState) => void) {
  listeners.add(f)
  return () => listeners.delete(f)
}

let running: Promise<void> | null = null
let again = false
let timer: ReturnType<typeof setTimeout> | null = null
export function scheduleSync(ms = 1500) {
  if (!CLOUD_ENABLED) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), ms)
}

/** Envía lo pendiente y recibe lo nuevo. Si ya está corriendo, vuelve a correr al terminar. */
export function syncNow(): Promise<void> {
  if (!CLOUD_ENABLED) return Promise.resolve()
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    try {
      do {
        again = false
        if (!navigator.onLine) return setState({ status: 'sin-internet' })
        const session = await getSession()
        // si la sesión sigue guardada, solo faltó señal para renovarla: no hay que volver a entrar
        if (!session) return setState({ status: hasStoredSession() ? 'sin-internet' : 'sin-sesion' })
        setState({ status: 'sincronizando' })
        await push()
        await pull()
      } while (again)
      setState({ status: 'al-dia', at: new Date().toISOString(), error: undefined })
    } catch (e) {
      const offline = !navigator.onLine || /fetch|network|abort|load failed/i.test(String((e as Error)?.message ?? e))
      setState({ status: offline ? 'sin-internet' : 'error', error: offline ? undefined : String((e as Error)?.message ?? e) })
    }
  })().finally(() => {
    // aquí y no dentro: sin internet termina al instante y quedaría marcado como "corriendo" para siempre
    running = null
    // quedó algo por enviar y hay señal: se reintenta pronto, sin esperar al minuto
    if (pendingCount() && navigator.onLine && (state.status === 'sin-internet' || state.status === 'error')) scheduleSync(15_000)
  })
  return running
}

const CHUNK = 500

async function push() {
  const keys = Object.keys(pending)
  if (!keys.length) return
  const byTable = new Map<SyncedTable, { put: string[]; del: string[] }>()
  for (const k of keys) {
    const [t, ...rest] = k.split('|')
    const id = rest.join('|')
    const e = byTable.get(t as SyncedTable) ?? { put: [], del: [] }
    ;(pending[k] ? e.put : e.del).push(id)
    byTable.set(t as SyncedTable, e)
  }
  const send = async (rows: { tbl: string; id: string; data: unknown; deleted: boolean }[]) => {
    if (!rows.length) return
    const { error } = await cloud().from('records').upsert(rows, { onConflict: 'tbl,id' })
    if (error) throw new Error(error.message)
  }
  const stamped = (t: string, ids: string[]) => ids.map((id) => [`${t}|${id}`, stamps.get(`${t}|${id}`)] as [string, number | undefined])
  // primero los borrados: así una marca cambiada (borrar + crear) llega en orden a los otros equipos
  for (const [t, { del }] of byTable) {
    for (let i = 0; i < del.length; i += CHUNK) {
      const ids = del.slice(i, i + CHUNK)
      const sent = stamped(t, ids)
      await send(ids.map((id) => ({ tbl: t, id, data: null, deleted: true })))
      clearSent(sent)
      setState({})
    }
  }
  for (const [t, { put }] of byTable) {
    for (let i = 0; i < put.length; i += CHUNK) {
      const ids = put.slice(i, i + CHUNK)
      const sent = stamped(t, ids)
      const rows = (await db.table(t).bulkGet(ids)) as (Record<string, unknown> | undefined)[]
      // si el registro no está en el equipo (no llegó a guardarse) no se envía nada: nunca se borra de la base por eso
      await send(ids.flatMap((id, j) => (rows[j] ? [{ tbl: t, id, data: rows[j], deleted: false }] : [])))
      clearSent(sent)
      setState({})
    }
  }
}

/* Reglas de "no repetido" de cada tabla del equipo (ver schema.ts). */
type Data = Record<string, unknown>
const UNIQUE: Partial<Record<SyncedTable, { index: string; fields: string[] }>> = {
  marks: { index: '[workerId+date]', fields: ['workerId', 'date'] },
  workers: { index: 'docNumber', fields: ['docNumber'] },
  payments: { index: '[method+reference]', fields: ['method', 'reference'] },
  settlements: { index: 'number', fields: ['number'] },
  users: { index: 'username', fields: ['username'] },
}
type Fix = { table: SyncedTable; id: string; v: 1 | 0 }

/**
 * Dos equipos sin señal pueden crear el mismo dato (la misma marca, el mismo DNI…). El navegador no deja
 * guardar los dos y antes el equipo dejaba de recibir. Aquí se resuelve igual en todos los equipos:
 * - marcas del día: queda la más nueva;
 * - lo demás (personas, pagos, liquidaciones, usuarios): se conservan los dos y el más nuevo se
 *   distingue con "repetido", para que alguien lo revise. Nunca se pierde un registro con dinero.
 */
async function putUnique(t: SyncedTable, rule: { index: string; fields: string[] }, incoming: Data[]): Promise<Fix[]> {
  const table = db.table(t)
  const fixes: Fix[] = []
  const valueOf = (r: Data) => (rule.fields.length === 1 ? r[rule.fields[0]] : rule.fields.map((f) => r[f]))
  const usable = (r: Data) => rule.fields.every((f) => r[f] !== undefined && r[f] !== null)
  const newer = (a: Data, b: Data) => {
    const x = `${String(a.createdAt ?? '')}|${String(a.id)}`
    return x > `${String(b.createdAt ?? '')}|${String(b.id)}`
  }
  // las versiones anteriores de lo que llega ya no cuentan
  await table.bulkDelete(incoming.map((r) => String(r.id)))
  const values = incoming.filter(usable).map(valueOf)
  const local = values.length ? ((await table.where(rule.index).anyOf(values as string[]).toArray()) as Data[]) : []
  const taken = new Map<string, Data>(local.map((r) => [JSON.stringify(valueOf(r)), r]))
  const out = new Map<string, Data>()
  let top = 0
  if (t === 'settlements') top = Number(((await table.orderBy('number').last()) as Data | undefined)?.number ?? 0)
  for (const r of incoming) top = t === 'settlements' ? Math.max(top, Number(r.number)) : top
  for (const row of incoming) {
    if (!usable(row)) { out.set(String(row.id), row); continue }
    const key = JSON.stringify(valueOf(row))
    const other = taken.get(key)
    if (!other) { taken.set(key, row); out.set(String(row.id), row); continue }
    const [first, last] = newer(row, other) ? [other, row] : [row, other]
    const keep = t === 'marks' ? last : first
    const lose = t === 'marks' ? first : last
    taken.set(key, keep)
    out.set(String(keep.id), keep)
    if (t === 'marks') {
      out.delete(String(lose.id))
      await table.delete(String(lose.id))
      fixes.push({ table: t, id: String(lose.id), v: 0 })
    } else {
      const tag = String(lose.id).slice(0, 8)
      const f = rule.fields[rule.fields.length - 1]
      out.set(String(lose.id), { ...lose, [f]: t === 'settlements' ? ++top : `${String(lose[f])}-repetido-${tag}` })
      fixes.push({ table: t, id: String(lose.id), v: 1 })
    }
  }
  await table.bulkDelete([...out.keys()])
  await table.bulkPut([...out.values()])
  return fixes
}

async function pull(onProgress?: (n: number) => void) {
  let last = Number(localStorage.getItem(LAST_SEQ) || 0)
  let total = 0
  for (;;) {
    let data: { tbl: string; id: string; data: Data | null; deleted: boolean; seq: number }[] = []
    for (let tries = 1; ; tries++) {
      const res = await cloud().from('records').select('tbl,id,data,deleted,seq').gt('seq', last).order('seq').limit(1000)
      if (!res.error) { data = (res.data ?? []) as typeof data; break }
      // un corte breve de señal no obliga a empezar de nuevo
      if (tries >= 3) throw new Error(res.error.message)
      await new Promise((ok) => setTimeout(ok, 1500 * tries))
    }
    if (!data.length) break
    const fixes: Fix[] = []
    const tables = [...new Set(data.map((r) => r.tbl as SyncedTable))].filter((t) => (SYNCED as readonly string[]).includes(t))
    await db.transaction('rw', tables.map((t) => db.table(t)), async (tx) => {
      ;(tx as unknown as Record<string, unknown>)[REMOTE] = true
      for (const t of tables) {
        const rows = data.filter((r) => r.tbl === t)
        // si este equipo tiene un cambio sin enviar del mismo registro, gana el de este equipo
        const mine = (id: string) => `${t}|${id}` in pending
        const puts = rows.flatMap((r) => (!r.deleted && r.data && !mine(r.id) ? [r.data] : []))
        const dels = rows.filter((r) => r.deleted && !mine(r.id)).map((r) => r.id)
        // los borrados van primero: una marca cambiada llega como borrar + crear
        if (dels.length) await db.table(t).bulkDelete(dels)
        const rule = UNIQUE[t]
        if (puts.length && rule) fixes.push(...(await putUnique(t, rule, puts)))
        else if (puts.length) await db.table(t).bulkPut(puts)
      }
    })
    // lo que se arregló por estar repetido se envía a los demás equipos
    for (const f of fixes) markPending(f.table, f.id, f.v)
    if (fixes.length) scheduleSync()
    last = Number(data[data.length - 1].seq)
    localStorage.setItem(LAST_SEQ, String(last))
    total += data.length
    onProgress?.(total)
    if (data.length < 1000) break
  }
}

/* ---------------------------------------------------------------- Primera vez en cada equipo */

const FIRST = 'fortuna-cloud-ready'
export const deviceReady = () => !!localStorage.getItem(FIRST)
/** El navegador borró los datos del equipo (pasa si falta espacio): hay que bajarlos otra vez, no trabajar en vacío. */
export const localDataLost = async () => (await db.workers.count()) === 0

/**
 * La primera vez que un equipo entra:
 * - si la base en línea ya tiene datos, este equipo borra los suyos y baja los de la base;
 * - si está vacía, este equipo sube todo lo que tiene (así se carga la base por primera vez).
 */
export async function firstSync(onProgress: (text: string) => void): Promise<'bajado' | 'vacia'> {
  const { count, error } = await cloud().from('records').select('id', { count: 'exact', head: true })
  if (error) throw new Error(error.message)
  if ((count ?? 0) > 0) {
    onProgress('Bajando los datos de la base en línea…')
    await db.transaction('rw', SYNCED.map((t) => db.table(t)), async (tx) => {
      ;(tx as unknown as Record<string, unknown>)[REMOTE] = true
      for (const t of SYNCED) await db.table(t).clear()
    })
    pending = {}
    localStorage.setItem(PENDING, '{}')
    localStorage.setItem(LAST_SEQ, '0')
    await pull((n) => onProgress(`Bajando los datos… ${n.toLocaleString('es-PE')} registros`))
    localStorage.setItem(FIRST, new Date().toISOString())
    return 'bajado'
  }
  return 'vacia'
}

type SeedRow = { tbl: string; id: string; data: Record<string, unknown> }

/** Sube a la base vacía todos los registros dados (de este equipo o de un archivo) y los deja en este equipo. */
export async function uploadAll(rows: SeedRow[], onProgress: (text: string) => void) {
  const { count, error } = await cloud().from('records').select('id', { count: 'exact', head: true })
  if (error) throw new Error(error.message)
  if ((count ?? 0) > 0) throw new Error('La base en línea ya tiene datos. Sal y vuelve a entrar para bajarlos.')
  const valid = rows.filter((r) => (SYNCED as readonly string[]).includes(r.tbl) && r.id && r.data && !(r.tbl === 'settings' && LOCAL_SETTINGS.has(r.id)))
  const BIG = 1000
  for (let i = 0; i < valid.length; i += BIG) {
    const part = valid.slice(i, i + BIG).map((r) => ({ tbl: r.tbl, id: r.id, data: r.data, deleted: false }))
    let tries = 0
    for (;;) {
      const { error: e } = await cloud().from('records').upsert(part, { onConflict: 'tbl,id' })
      if (!e) break
      if (++tries >= 3) throw new Error(e.message)
      await new Promise((r) => setTimeout(r, 1500 * tries))
    }
    onProgress(`Subiendo los datos… ${Math.min(i + BIG, valid.length).toLocaleString('es-PE')} de ${valid.length.toLocaleString('es-PE')}`)
  }
  // dejar este equipo igual que la base
  onProgress('Guardando en este equipo…')
  await db.transaction('rw', SYNCED.map((t) => db.table(t)), async (tx) => {
    ;(tx as unknown as Record<string, unknown>)[REMOTE] = true
    for (const t of SYNCED) {
      if (t === 'settings') await db.table(t).where('key').noneOf([...LOCAL_SETTINGS]).delete()
      else await db.table(t).clear()
      const mine = valid.filter((r) => r.tbl === t).map((r) => r.data)
      if (mine.length) await db.table(t).bulkPut(mine)
    }
  })
  const { data: top, error: e2 } = await cloud().from('records').select('seq').order('seq', { ascending: false }).limit(1)
  if (e2) throw new Error(e2.message)
  pending = {}
  localStorage.setItem(PENDING, '{}')
  localStorage.setItem(LAST_SEQ, String(top?.[0]?.seq ?? 0))
  localStorage.setItem(FIRST, new Date().toISOString())
}

/** Todos los registros de este equipo, para subirlos a la base vacía. */
export async function localRows(): Promise<SeedRow[]> {
  const rows: SeedRow[] = []
  for (const t of SYNCED) for (const r of (await db.table(t).toArray()) as Record<string, unknown>[]) rows.push({ tbl: t, id: keyOf(t, r), data: r })
  return rows
}

/** Lee el archivo de datos para la base (comedor-base.json o .json.gz). */
export async function readSeedFile(file: File): Promise<SeedRow[]> {
  // se reconoce por el contenido, no por el nombre (el iPhone a veces cambia el nombre o la extensión)
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer())
  let text: string
  if (head[0] === 0x1f && head[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador no puede abrir el archivo comprimido. Actualiza el iPhone o iPad, o usa el archivo comedor-base.json.')
    const stream = file.stream().pipeThrough(new DecompressionStream('gzip'))
    text = await new Response(stream).text()
  } else text = await file.text()
  let rows: SeedRow[]
  try {
    rows = JSON.parse(text) as SeedRow[]
  } catch {
    throw new Error(`No pude leer "${file.name}". Elige el archivo comedor-base.json.gz que te mandé.`)
  }
  if (!Array.isArray(rows) || !rows.length || !rows[0].tbl) throw new Error(`"${file.name}" no es el archivo de datos del comedor. Elige comedor-base.json.gz.`)
  return rows
}

/** Al volver la señal o al volver a la app, sincroniza. */
let started = false
export function startAutoSync() {
  if (!CLOUD_ENABLED) return
  if (started) return scheduleSync(0)
  started = true
  window.addEventListener('pagehide', flushPending)
  window.addEventListener('online', () => scheduleSync(200))
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && scheduleSync(200))
  setInterval(() => scheduleSync(0), 60_000)
  scheduleSync(300)
  // copia diaria automática: al abrir y luego cada hora (se hace una sola vez por día entre todos los equipos)
  const backup = () => { if (navigator.onLine) dailyBackup().catch(() => {}) }
  setTimeout(backup, 20_000)
  setInterval(backup, 3_600_000)
}

export { Dexie }

/* ---------------------------------------------------------------- Copias de seguridad automáticas */

const BUCKET = 'copias'
const KEEP_DAYS = 14

export interface CloudBackup { name: string; date: string; size: number }

/** Copias guardadas en la base en línea, la más nueva primero. */
export async function listBackups(): Promise<CloudBackup[]> {
  const { data, error } = await cloud().storage.from(BUCKET).list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } })
  if (error) throw new Error(error.message)
  return (data ?? [])
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f.name))
    .map((f) => ({ name: f.name, date: f.name.slice(0, 10), size: Number((f.metadata as { size?: number } | null)?.size ?? 0) }))
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Response(stream).blob()
}

const limaDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())

/**
 * Una vez al día, el primer equipo que abre la app guarda una copia completa en la base
 * (comprimida, unos 6 MB) y borra las de más de 14 días. No hay que tocar nada.
 */
export async function dailyBackup(force = false): Promise<'hecha' | 'ya-habia' | 'omitida'> {
  if (!CLOUD_ENABLED || typeof CompressionStream === 'undefined') return 'omitida'
  const day = limaDay()
  const list = await listBackups()
  if (!force && list.some((b) => b.date === day)) return 'ya-habia'
  // la copia lleva lo último de todos los equipos: si no se pudo poner al día, se intenta más tarde
  await syncNow()
  if (state.status !== 'al-dia') {
    if (force) throw new Error('No se pudo poner al día este equipo. Revisa el internet e inténtalo otra vez.')
    return 'omitida'
  }
  const rows = await localRows()
  if (!rows.some((r) => r.tbl === 'consumptions')) return 'omitida' // equipo vacío: no pisar una copia buena
  const blob = await gzip(JSON.stringify(rows))
  const { error } = await cloud().storage.from(BUCKET).upload(`${day}.json.gz`, blob, { upsert: true, contentType: 'application/gzip' })
  if (error) throw new Error(error.message)
  const old = list.filter((b) => b.date < addDaysISO(day, -KEEP_DAYS)).map((b) => b.name)
  if (old.length) await cloud().storage.from(BUCKET).remove(old)
  localStorage.setItem('fortuna-cloud-backup', new Date().toISOString())
  return 'hecha'
}

function addDaysISO(d: string, n: number) {
  const t = new Date(`${d}T12:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

/** Descarga una copia guardada (para guardarla aparte, en el equipo). */
export async function downloadBackup(name: string): Promise<Blob> {
  const { data, error } = await cloud().storage.from(BUCKET).download(name)
  if (error || !data) throw new Error(error?.message ?? 'No se pudo bajar la copia.')
  return data
}

/**
 * Vuelve todos los equipos al estado de una copia: lo que no está en la copia se borra
 * y lo de la copia se vuelve a poner. Los demás equipos lo reciben solos.
 */
export async function restoreBackup(name: string, onProgress: (t: string) => void) {
  onProgress('Bajando la copia…')
  const blob = await downloadBackup(name)
  const rows = await readSeedFile(new File([blob], name))
  onProgress('Comparando con los datos actuales…')
  await syncNow()
  const keep = new Set(rows.map((r) => `${r.tbl}|${r.id}`))
  const gone: { tbl: string; id: string; data: null; deleted: true }[] = []
  for (const t of SYNCED) for (const k of (await db.table(t).toCollection().primaryKeys()) as string[]) if (!keep.has(`${t}|${k}`) && !(t === 'settings' && LOCAL_SETTINGS.has(String(k)))) gone.push({ tbl: t, id: String(k), data: null, deleted: true })
  const all = [...rows.map((r) => ({ tbl: r.tbl, id: r.id, data: r.data, deleted: false })), ...gone]
  for (let i = 0; i < all.length; i += 1000) {
    const { error } = await cloud().from('records').upsert(all.slice(i, i + 1000), { onConflict: 'tbl,id' })
    if (error) throw new Error(error.message)
    onProgress(`Restaurando… ${Math.min(i + 1000, all.length).toLocaleString('es-PE')} de ${all.length.toLocaleString('es-PE')}`)
  }
  // este equipo queda igual que la copia
  await db.transaction('rw', SYNCED.map((t) => db.table(t)), async (tx) => {
    ;(tx as unknown as Record<string, unknown>)[REMOTE] = true
    for (const t of SYNCED) {
      if (t === 'settings') await db.table(t).where('key').noneOf([...LOCAL_SETTINGS]).delete()
      else await db.table(t).clear()
      const mine = rows.filter((r) => r.tbl === t).map((r) => r.data)
      if (mine.length) await db.table(t).bulkPut(mine)
    }
  })
  pending = {}
  localStorage.setItem(PENDING, '{}')
  const { data: top } = await cloud().from('records').select('seq').order('seq', { ascending: false }).limit(1)
  localStorage.setItem(LAST_SEQ, String(top?.[0]?.seq ?? 0))
}
