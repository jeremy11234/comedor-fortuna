import { useLiveQuery } from 'dexie-react-hooks'
import { LockKeyhole } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { LOGIN_ENABLED, useAuth } from '../auth'
import { Button, Field, Input, useToast } from '../components/ui'
import { db } from '../db/schema'
import { createUser, login } from '../lib/engine'
import { seedDemo } from '../lib/demo'
import { ExcelImportButtons } from '../components/ExcelImport'

export function Login() {
  const userCount = useLiveQuery(() => db.users.count())
  const { signIn } = useAuth()
  const toast = useToast()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [password2, setPassword2] = useState('')
  const [busy, setBusy] = useState(false)
  const firstRun = userCount === 0

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      if (firstRun) {
        if (password !== password2) throw new Error('Las contraseñas no coinciden.')
        const u = await createUser(db, null, { username, name, role: 'admin', password })
        signIn(u)
      } else signIn(await login(db, username, password))
    } catch (err) {
      toast.error(err)
    } finally {
      setBusy(false)
    }
  }

  async function demo() {
    setBusy(true)
    try {
      const u = await seedDemo(db)
      await db.settings.put({ key: 'resetOffer', value: 'no aplica' })
      signIn(u)
      toast.ok('Datos de ejemplo cargados.')
    } catch (err) {
      toast.error(err)
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    setBusy(true)
    try {
      const pw = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
      signIn(await createUser(db, null, { username: 'admin', name: 'Administrador', role: 'admin', password: pw }))
      await db.settings.put({ key: 'resetOffer', value: 'no aplica' })
    } catch (err) {
      toast.error(err)
    } finally {
      setBusy(false)
    }
  }

  if (userCount === undefined) return null
  if (!LOGIN_ENABLED)
    return (
      <div className="flex min-h-full items-center justify-center bg-brand p-6 text-white">
        <div className="w-full max-w-md text-center">
          <img src="./icon.svg" alt="" className="mx-auto h-14 w-14 rounded-2xl ring-1 ring-white/20" />
          <h1 className="mt-4 text-2xl font-semibold">Comedor Fortuna</h1>
          <p className="mt-2 text-white/70">Consumos, cuentas y liquidaciones del comedor. Funciona sin internet: los datos se guardan en este equipo.</p>
          <div className="mt-8 flex flex-col gap-3">
            <ExcelImportButtons variant="primary" size="lg" confirm={false} />
            <Button size="lg" variant="secondary" disabled={busy} onClick={start}>Empezar con el comedor vacío</Button>
            <Button size="lg" variant="secondary" disabled={busy} onClick={demo}>Probar con datos de ejemplo</Button>
          </div>
        </div>
      </div>
    )
  return (
    <div className="grid min-h-full lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-brand p-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <img src="./icon.svg" alt="" className="h-10 w-10 rounded-xl ring-1 ring-white/20" />
          <span className="text-lg font-semibold">Comedor Fortuna</span>
        </div>
        <div>
          <h1 className="text-3xl font-semibold leading-tight">Consumos, cuentas y liquidaciones del comedor, en un solo lugar.</h1>
          <p className="mt-3 max-w-md text-white/70">Cada consumo se registra una vez y se refleja en la cuenta del trabajador, de su grupo y de su empresa, sin duplicarse.</p>
        </div>
        <div className="text-xs text-white/50">Funciona sin internet. Los datos se guardan en este equipo.</div>
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <img src="./icon.svg" alt="" className="h-10 w-10 rounded-xl" />
            <span className="text-lg font-semibold">Comedor Fortuna</span>
          </div>
          <div className="mb-6">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <LockKeyhole size={22} />
            </div>
            <h2 className="text-2xl font-semibold">{firstRun ? 'Crear administrador' : 'Iniciar sesión'}</h2>
            <p className="mt-1 text-sm text-muted">{firstRun ? 'Es la primera vez que se usa la aplicación en este equipo. Crea la cuenta del administrador general.' : 'Ingresa con tu usuario y contraseña.'}</p>
          </div>
          <div className="flex flex-col gap-4">
            {firstRun && (
              <Field label="Nombre completo">
                <Input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </Field>
            )}
            <Field label="Usuario">
              <Input required value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" />
            </Field>
            <Field label="Contraseña" hint={firstRun ? 'Mínimo 8 caracteres.' : undefined}>
              <Input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={firstRun ? 'new-password' : 'current-password'} />
            </Field>
            {firstRun && (
              <Field label="Repetir contraseña">
                <Input required type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" />
              </Field>
            )}
            <Button size="lg" disabled={busy} type="submit">
              {firstRun ? 'Crear y entrar' : 'Entrar'}
            </Button>
            {firstRun && (
              <div className="mt-2 rounded-lg border border-line p-3 text-sm">
                <p className="text-muted">¿Solo quieres probar? Carga empresas, grupos, trabajadores y consumos ficticios.</p>
                <Button type="button" variant="secondary" className="mt-2 w-full" disabled={busy} onClick={demo}>
                  Probar con datos de ejemplo
                </Button>
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
