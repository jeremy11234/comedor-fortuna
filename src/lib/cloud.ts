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
  client ??= createClient(URL_!, KEY_!, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'fortuna-cloud-auth' } })
  return client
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
  saveTimer = setTimeout(() => {
    saveTimer = null
    localStorage.setItem(PENDING, JSON.stringify(pending))
  }, 50)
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
      pending[`${t}|${id}`] = v
      savePending()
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
  if (CLOUD_ENABLED) await cloud().auth.signOut()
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
        const session = await getSession()
        if (!session) return setState({ status: 'sin-sesion' })
        if (!navigator.onLine) return setState({ status: 'sin-internet' })
        setState({ status: 'sincronizando' })
        await push()
        await pull()
      } while (again)
      setState({ status: 'al-dia', at: new Date().toISOString(), error: undefined })
    } catch (e) {
      const offline = !navigator.onLine || /fetch|network/i.test(String((e as Error)?.message ?? e))
      setState({ status: offline ? 'sin-internet' : 'error', error: offline ? undefined : String((e as Error)?.message ?? e) })
    } finally {
      running = null
    }
  })()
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
  for (const [t, { put, del }] of byTable) {
    for (let i = 0; i < put.length; i += CHUNK) {
      const ids = put.slice(i, i + CHUNK)
      const rows = (await db.table(t).bulkGet(ids)) as (Record<string, unknown> | undefined)[]
      const payload = ids.map((id, j) => (rows[j] ? { tbl: t, id, data: rows[j], deleted: false } : { tbl: t, id, data: null, deleted: true }))
      const { error } = await cloud().from('records').upsert(payload, { onConflict: 'tbl,id' })
      if (error) throw new Error(error.message)
      for (const id of ids) delete pending[`${t}|${id}`]
      savePending()
      setState({})
    }
    for (let i = 0; i < del.length; i += CHUNK) {
      const ids = del.slice(i, i + CHUNK)
      const { error } = await cloud().from('records').upsert(ids.map((id) => ({ tbl: t, id, data: null, deleted: true })), { onConflict: 'tbl,id' })
      if (error) throw new Error(error.message)
      for (const id of ids) delete pending[`${t}|${id}`]
      savePending()
      setState({})
    }
  }
}

async function pull(onProgress?: (n: number) => void) {
  let last = Number(localStorage.getItem(LAST_SEQ) || 0)
  let total = 0
  for (;;) {
    const { data, error } = await cloud().from('records').select('tbl,id,data,deleted,seq').gt('seq', last).order('seq').limit(1000)
    if (error) throw new Error(error.message)
    if (!data?.length) break
    const tables = [...new Set(data.map((r) => r.tbl as SyncedTable))].filter((t) => (SYNCED as readonly string[]).includes(t))
    await db.transaction('rw', tables.map((t) => db.table(t)), async (tx) => {
      ;(tx as unknown as Record<string, unknown>)[REMOTE] = true
      for (const t of tables) {
        const rows = data.filter((r) => r.tbl === t)
        // si este equipo tiene un cambio sin enviar del mismo registro, gana el de este equipo
        const mine = (id: string) => `${t}|${id}` in pending
        const puts = rows.filter((r) => !r.deleted && r.data && !mine(r.id)).map((r) => r.data)
        const dels = rows.filter((r) => r.deleted && !mine(r.id)).map((r) => (t === 'settings' ? r.id : r.id))
        if (puts.length) await db.table(t).bulkPut(puts)
        if (dels.length) await db.table(t).bulkDelete(dels)
      }
    })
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
export function startAutoSync() {
  if (!CLOUD_ENABLED) return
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
  if (pendingCount() > 0) await push() // la copia lleva lo último de este equipo
  const day = limaDay()
  const list = await listBackups()
  if (!force && list.some((b) => b.date === day)) return 'ya-habia'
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
