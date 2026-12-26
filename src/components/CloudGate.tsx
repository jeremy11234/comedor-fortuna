import { useLiveQuery } from 'dexie-react-hooks'
import { Eye, EyeOff, LogIn, Upload } from 'lucide-react'
import { db } from '../db/schema'
import { useEffect, useState, type ReactNode } from 'react'
import { CLOUD_ENABLED, createCloudUser, deviceReady, firstSync, hasStoredSession, localDataLost, getSession, onSyncState, pendingCount, signInCloud, signOutCloud, startAutoSync, syncNow, syncState, uploadAll, localRows, readSeedFile, listBackups, dailyBackup, downloadBackup, restoreBackup, type CloudBackup } from '../lib/cloud'
import { Button, Field, Input } from './ui'

/**
 * Con la base en línea activada, nadie entra sin el usuario y la contraseña del comedor.
 * La primera vez en cada equipo baja los datos de la base (o los sube, si la base está vacía).
 */
export function CloudGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<'cargando' | 'entrar' | 'sincronizando' | 'vacia' | 'listo'>(CLOUD_ENABLED ? 'cargando' : 'listo')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

  async function afterLogin() {
    if (!deviceReady() || (await localDataLost())) {
      setPhase('sincronizando')
      setProgress('Preparando este equipo…')
      try {
        if ((await firstSync(setProgress)) === 'vacia') return setPhase('vacia')
      } catch (e) {
        setError(`No se pudo bajar los datos: ${(e as Error).message}. Revisa el internet e inténtalo otra vez.`)
        setPhase('entrar')
        return
      }
    }
    startAutoSync()
    setPhase('listo')
  }

  useEffect(() => {
    if (!CLOUD_ENABLED) return
    ;(async () => {
      // este equipo ya tenía sesión y datos: abre enseguida, con o sin internet, y se pone al día por detrás
      if (deviceReady() && hasStoredSession() && !(await localDataLost())) {
        startAutoSync()
        return setPhase('listo')
      }
      const s = await getSession().catch(() => null)
      if (s) await afterLogin()
      else setPhase('entrar')
    })().catch((e) => {
      setError(`No se pudo abrir: ${(e as Error).message}`)
      setPhase('entrar')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // la sesión terminó de verdad (por ejemplo, cambió la contraseña): se pide entrar otra vez; lo pendiente no se pierde
  useEffect(() => {
    const off = onSyncState((s) => {
      if (s.status !== 'sin-sesion' || hasStoredSession()) return
      setError('La sesión terminó. Entra otra vez: lo que marcaste sigue guardado en este equipo.')
      setPhase((p) => (p === 'listo' ? 'entrar' : p))
    })
    return () => { off() }
  }, [])

  if (phase === 'listo') return <>{children}</>
  if (phase === 'vacia') return <EmptyCloud onDone={() => { startAutoSync(); setPhase('listo') }} />
  if (phase === 'entrar') return <LoginScreen error={error} onDone={() => { setError(''); void afterLogin() }} />
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-6">
      <div role="status" className="w-full max-w-sm rounded-3xl bg-surface p-6 text-center shadow-xl">
        <div className="mx-auto mb-3 h-10 w-10 animate-spin rounded-full border-4 border-line border-t-primary" />
        <p className="text-lg font-semibold">{phase === 'cargando' ? 'Abriendo…' : 'Preparando este equipo'}</p>
        {progress && <p className="mt-1 text-sm text-muted">{progress}</p>}
      </div>
    </div>
  )
}

function LoginScreen({ onDone, error: outer }: { onDone: () => void; error?: string }) {
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [pass2, setPass2] = useState('')
  const [show, setShow] = useState(false)
  const [create, setCreate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!user.trim() || !pass) return setError('Escribe el usuario y la contraseña.')
    if (create) {
      if (pass.length < 8) return setError('La contraseña debe tener al menos 8 letras o números.')
      if (pass !== pass2) return setError('Las dos contraseñas no son iguales.')
    }
    setBusy(true)
    try {
      if (create) await createCloudUser(user, pass)
      else await signInCloud(user, pass)
      onDone()
    } catch (err) {
      setError(!navigator.onLine ? 'Necesitas internet para entrar la primera vez.' : (err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-5">
      <form onSubmit={submit} className="elev w-full max-w-sm rounded-3xl bg-surface p-6">
        <div className="mb-5 flex items-center gap-3">
          <img src="./icon.svg" alt="" className="h-16 w-16 rounded-2xl shadow-lg" />
          <div>
            <h1 className="text-xl font-bold">Comedor Fortuna</h1>
            <p className="text-sm text-muted">{create ? 'Crear el usuario del comedor' : 'Entra con el usuario del comedor'}</p>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <Field label="Usuario">
            <Input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={user} onChange={(e) => setUser(e.target.value)} placeholder="por ejemplo: comedor" />
          </Field>
          <Field label="Contraseña">
            <div className="relative">
              <Input type={show ? 'text' : 'password'} autoComplete={create ? 'new-password' : 'current-password'} value={pass} onChange={(e) => setPass(e.target.value)} className="pr-12" />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Ocultar contraseña' : 'Ver contraseña'} className="absolute inset-y-0 right-0 grid w-12 place-items-center text-muted">
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </Field>
          {create && (
            <Field label="Repite la contraseña">
              <Input type={show ? 'text' : 'password'} autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
            </Field>
          )}
          {(error || outer) && <p role="alert" className="rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">{error || outer}</p>}
          <Button type="submit" size="lg" disabled={busy}>
            <LogIn size={18} /> {busy ? 'Un momento…' : create ? 'Crear y entrar' : 'Entrar'}
          </Button>
          <button type="button" className="mt-1 text-sm text-primary underline-offset-2 hover:underline" onClick={() => { setCreate(!create); setError('') }}>
            {create ? 'Ya tengo usuario: entrar' : 'Primera vez: crear el usuario del comedor'}
          </button>
          {create && <p className="text-xs text-muted">Se crea un solo usuario para todo el comedor. Después ya no se pueden crear otros. Guarda bien la contraseña.</p>}
        </div>
      </form>
    </div>
  )
}

/** Tarjeta de Configuración: estado de la conexión y salir de este equipo. */
export function CloudCard() {
  const [st, setSt] = useState(syncState())
  useEffect(() => {
    const off = onSyncState(setSt)
    return () => { off() }
  }, [])
  if (!CLOUD_ENABLED) return null
  const text: Record<string, string> = {
    'sin-sesion': 'Sin sesión iniciada.',
    sincronizando: 'Enviando y recibiendo cambios…',
    'al-dia': st.pending ? `Faltan enviar ${st.pending} cambios.` : 'Todo al día: los otros equipos ven lo mismo.',
    'sin-internet': `Sin internet. Sigue trabajando normal${st.pending ? `: ${st.pending} cambios se enviarán cuando vuelva la señal` : ''}.`,
    error: `No se pudo enviar: ${st.error ?? ''}`,
  }
  return (
    <div className="elev rounded-2xl bg-surface p-4">
      <h2 className="mb-2 text-base font-semibold">Conexión entre equipos</h2>
      <p className="text-sm">{text[st.status] ?? ''}</p>
      {st.at && <p className="mt-1 text-xs text-muted">Última vez al día: {new Date(st.at).toLocaleString('es-PE')}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void syncNow()}>Enviar y recibir ahora</Button>
        <Button
          variant="secondary"
          onClick={async () => {
            if (pendingCount() && !confirm(`Hay ${pendingCount()} cambios sin enviar. Si sales ahora, se envían cuando vuelvas a entrar. ¿Salir igual?`)) return
            await signOutCloud()
            location.reload()
          }}
        >
          Salir de este equipo
        </Button>
      </div>
      <BackupsSection />
    </div>
  )
}

/** Copias diarias automáticas guardadas en la base en línea: ver, bajar al equipo o volver a una. */
function BackupsSection() {
  const [list, setList] = useState<CloudBackup[] | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const load = () => listBackups().then(setList).catch((e) => setMsg((e as Error).message))
  useEffect(() => { void load() }, [])
  async function now() {
    setMsg(''); setBusy('Guardando copia…')
    try { await dailyBackup(true); await load(); setMsg('Copia de hoy guardada.') } catch (e) { setMsg((e as Error).message) } finally { setBusy('') }
  }
  async function save(b: CloudBackup) {
    setBusy('Bajando…')
    try {
      const blob = await downloadBackup(b.name)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob); a.download = `comedor-copia-${b.name}`; a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    } catch (e) { setMsg((e as Error).message) } finally { setBusy('') }
  }
  async function restore(b: CloudBackup) {
    const d = b.date.split('-').reverse().join('/')
    if (!confirm(`¿Volver todo al ${d}? Lo que se registró después de esa copia se perderá en TODOS los equipos.`)) return
    if (!confirm('Confirma otra vez: ¿volver a la copia del ' + d + '?')) return
    setMsg('')
    try { await restoreBackup(b.name, setBusy); setMsg(`Listo: los datos volvieron al ${d}.`) } catch (e) { setMsg('No se pudo restaurar: ' + (e as Error).message) } finally { setBusy('') }
  }
  return (
    <div className="mt-5 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Copias de seguridad automáticas</h3>
      <p className="mt-1 text-xs text-muted">Cada día se guarda sola una copia completa en la base en línea. Se guardan las de los últimos 14 días.</p>
      {busy && <p role="status" className="mt-2 text-sm font-medium text-primary">{busy}</p>}
      {msg && <p className="mt-2 text-sm">{msg}</p>}
      <ul className="mt-2 divide-y divide-line text-sm">
        {list === null && <li className="py-2 text-muted">Cargando copias…</li>}
        {list?.length === 0 && <li className="py-2 text-muted">Aún no hay copias. La primera se hace sola en unos segundos.</li>}
        {list?.map((b) => (
          <li key={b.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="tnum">{b.date.split('-').reverse().join('/')} <span className="text-xs text-muted">· {(b.size / 1048576).toFixed(1)} MB</span></span>
            <span className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void save(b)}>Bajar</Button>
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void restore(b)}>Volver a esta</Button>
            </span>
          </li>
        ))}
      </ul>
      <Button className="mt-2" variant="secondary" disabled={!!busy} onClick={() => void now()}>Guardar copia ahora</Button>
    </div>
  )
}

/** La base en línea está vacía: se sube lo de este equipo o el archivo de datos de los Excel. */
function EmptyCloud({ onDone }: { onDone: () => void }) {
  const local = useLiveQuery(() => db.consumptions.count())
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  async function run(get: () => Promise<Parameters<typeof uploadAll>[0]>) {
    setError('')
    setBusy('Leyendo los datos…')
    try {
      await uploadAll(await get(), setBusy)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-5">
      <div className="elev w-full max-w-md rounded-3xl bg-surface p-6">
        <h1 className="text-xl font-bold">La base en línea está vacía</h1>
        <p className="mt-2 text-sm text-muted">Sube los datos del comedor una sola vez. Después, todos los equipos que entren con el usuario del comedor verán lo mismo.</p>
        {busy ? (
          <div role="status" className="mt-6 flex flex-col items-center gap-3 text-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-line border-t-primary" />
            <p className="text-sm">{busy}</p>
            <p className="text-xs text-muted">No cierres la app. Tarda unos minutos.</p>
          </div>
        ) : (
          <div className="mt-5 flex flex-col gap-3">
            <label className="flex h-14 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-4 text-base font-medium text-on-primary">
              <Upload size={18} /> Elegir el archivo de datos
              <input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(() => readSeedFile(f)) }} />
            </label>
            <p className="text-xs text-muted">Es el archivo <b>comedor-base.json.gz</b> que te mandé. Guárdalo antes en tu iPhone o iPad (app Archivos).</p>
            {!!local && (
              <Button variant="secondary" onClick={() => void run(localRows)}>Subir los datos que tiene este equipo ({local.toLocaleString('es-PE')} comidas)</Button>
            )}
            {error && <p role="alert" className="rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
