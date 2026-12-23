import { useLiveQuery } from 'dexie-react-hooks'
import { Check, Search, UsersRound, UserRound } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useUser } from '../auth'
import { Badge, Button, Card, Field, Input, Modal, PageHeader, Select, cx, useToast } from '../components/ui'
import { db, type Worker } from '../db/schema'
import { formatDate, today } from '../lib/dates'
import { BusinessError, can, registerConsumption, undoConsumption } from '../lib/engine'
import { fullName, mealForHour, useLookups } from '../lib/hooks'

export function Register() {
  const user = useUser()
  const L = useLookups()
  const toast = useToast()
  const [date, setDate] = useState(today())
  const [mealId, setMealId] = useState<string>('')
  const [mode, setMode] = useState<'individual' | 'grupo'>('individual')
  const [query, setQuery] = useState('')
  const [groupId, setGroupId] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [override, setOverride] = useState<{ worker: Worker; reason: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const meal = L?.meal(mealId) ?? (L ? mealForHour(L.meals) : undefined)
  const dayCons = useLiveQuery(async () => (await db.consumptions.where('date').equals(date).toArray()).filter((c) => c.status === 'vigente'), [date])
  const doneSet = useMemo(() => new Set((dayCons ?? []).filter((c) => c.mealTypeId === meal?.id).map((c) => c.workerId)), [dayCons, meal?.id])

  const active = useMemo(() => (L?.workers ?? []).filter((w) => w.status === 'activo'), [L])
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return active.filter((w) => w.docNumber.toLowerCase().includes(q) || `${w.firstNames} ${w.lastNames}`.toLowerCase().includes(q) || `${w.lastNames} ${w.firstNames}`.toLowerCase().includes(q)).slice(0, 12)
  }, [active, query])
  const groupWorkers = useMemo(() => active.filter((w) => L?.current.get(w.id)?.groupId === groupId), [active, L, groupId])

  if (!L || !meal) return null

  async function registerOne(w: Worker, overrideReason?: string) {
    setBusy(true)
    try {
      const c = await registerConsumption(db, user, { workerId: w.id, date, mealTypeId: meal!.id, overrideReason })
      toast.ok(`${meal!.name} registrado: ${w.firstNames} ${w.lastNames}`, {
        label: 'Deshacer',
        run: () => undoConsumption(db, user, c.id).then(() => toast.info('Registro deshecho.'), toast.error),
      })
      setQuery('')
      setOverride(null)
      searchRef.current?.focus()
    } catch (e) {
      if (e instanceof BusinessError && e.code === 'duplicado' && can(user, 'forzarDuplicado') && !overrideReason) setOverride({ worker: w, reason: '' })
      else toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  async function registerGroup() {
    setBusy(true)
    let ok = 0
    const errors: string[] = []
    for (const id of selected) {
      try {
        await registerConsumption(db, user, { workerId: id, date, mealTypeId: meal!.id })
        ok++
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    setSelected(new Set())
    setBusy(false)
    if (ok) toast.ok(`${ok} ${meal!.name.toLowerCase()}(s) registrados.`)
    if (errors.length) toast.error(new BusinessError('lote', `${errors.length} no se registraron: ${errors[0]}`))
  }

  const counts = L.meals.map((m) => ({ m, n: (dayCons ?? []).filter((c) => c.mealTypeId === m.id).reduce((s, c) => s + c.qty, 0) }))

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Registrar consumo" subtitle="Elige la comida, busca al trabajador y tócalo para registrar." />

      <div className="grid gap-3 md:grid-cols-[1fr_auto]">
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Tipo de comida">
          {L.meals
            .filter((m) => m.active)
            .map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={m.id === meal.id}
                onClick={() => setMealId(m.id)}
                className={cx('flex h-16 flex-col items-center justify-center rounded-xl border text-base font-semibold transition-colors', m.id === meal.id ? 'border-primary bg-primary text-on-primary' : 'border-line bg-surface hover:bg-bg')}
              >
                {m.name}
                <span className={cx('text-xs font-normal', m.id === meal.id ? 'opacity-80' : 'text-muted')}>{counts.find((c) => c.m.id === m.id)?.n ?? 0} registrados</span>
              </button>
            ))}
        </div>
        <Field label="Fecha del servicio" className="md:w-48">
          <Input type="date" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
      </div>
      {date !== today() && <div className="rounded-lg bg-warn/10 p-2 text-sm text-warn">Estás registrando para el {formatDate(date)}, no para hoy.</div>}

      <div className="flex gap-2">
        <Button variant={mode === 'individual' ? 'primary' : 'secondary'} onClick={() => setMode('individual')}>
          <UserRound size={16} /> Individual
        </Button>
        <Button variant={mode === 'grupo' ? 'primary' : 'secondary'} onClick={() => setMode('grupo')}>
          <UsersRound size={16} /> Por grupo
        </Button>
      </div>

      {mode === 'individual' ? (
        <Card>
          <div className="relative">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input
              ref={searchRef}
              autoFocus
              className="h-14 pl-10 text-lg"
              placeholder="Nombre, apellido o DNI"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                const exact = active.find((w) => w.docNumber === query.trim().toUpperCase())
                const target = exact ?? (results.length === 1 ? results[0] : undefined)
                if (target && !busy) registerOne(target)
              }}
              inputMode="search"
              autoComplete="off"
            />
          </div>
          <p className="mt-2 text-xs text-muted">Con un lector de códigos o escribiendo el DNI completo, presiona Enter para registrar directamente.</p>
          <ul className="mt-3 flex flex-col gap-2">
            {results.map((w) => {
              const a = L.current.get(w.id)
              const done = doneSet.has(w.id)
              return (
                <li key={w.id}>
                  <button disabled={busy} onClick={() => registerOne(w)} className={cx('flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors', done ? 'border-ok/40 bg-ok/5' : 'border-line hover:border-primary hover:bg-primary/5')}>
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{fullName(w)}</div>
                      <div className="truncate text-sm text-muted">
                        {w.docNumber} · {L.group(a?.groupId)?.name} · {L.company(a?.companyId)?.name}
                      </div>
                    </div>
                    {done ? <Badge tone="ok">Ya tiene {meal.name.toLowerCase()}</Badge> : <span className="shrink-0 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-on-primary">Registrar</span>}
                  </button>
                </li>
              )
            })}
            {query.trim() && !results.length && <li className="p-3 text-sm text-muted">No hay trabajadores activos que coincidan. Los retirados no pueden registrar consumos.</li>}
          </ul>
        </Card>
      ) : (
        <Card>
          <Field label="Grupo">
            <Select
              value={groupId}
              onChange={(e) => {
                setGroupId(e.target.value)
                setSelected(new Set())
              }}
            >
              <option value="">Selecciona un grupo…</option>
              {L.companies
                .filter((c) => c.active)
                .map((c) => (
                  <optgroup key={c.id} label={c.name}>
                    {L.groups
                      .filter((g) => g.companyId === c.id && g.active)
                      .map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
            </Select>
          </Field>
          {groupId && (
            <>
              <div className="mt-3 flex items-center justify-between">
                <span className="text-sm text-muted">{groupWorkers.length} trabajadores activos</span>
                <Button variant="ghost" size="sm" onClick={() => setSelected(new Set(groupWorkers.filter((w) => !doneSet.has(w.id)).map((w) => w.id)))}>
                  Marcar todos
                </Button>
              </div>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {groupWorkers.map((w) => {
                  const done = doneSet.has(w.id)
                  const on = selected.has(w.id)
                  return (
                    <li key={w.id}>
                      <button
                        disabled={done}
                        onClick={() => {
                          const s = new Set(selected)
                          if (on) s.delete(w.id)
                          else s.add(w.id)
                          setSelected(s)
                        }}
                        className={cx('flex w-full items-center gap-3 rounded-xl border p-3 text-left', done ? 'border-ok/40 bg-ok/5 opacity-80' : on ? 'border-primary bg-primary/5' : 'border-line')}
                      >
                        <span className={cx('flex h-6 w-6 shrink-0 items-center justify-center rounded-md border', on || done ? 'border-primary bg-primary text-on-primary' : 'border-line')}>{(on || done) && <Check size={16} />}</span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{fullName(w)}</span>
                          <span className="block text-xs text-muted">{done ? `Ya tiene ${meal.name.toLowerCase()}` : w.docNumber}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <div className="sticky bottom-20 mt-3 lg:bottom-4">
                <Button size="lg" className="w-full" disabled={!selected.size || busy} onClick={registerGroup}>
                  Registrar {selected.size} {meal.name.toLowerCase()}(s)
                </Button>
                <p className="mt-1 text-center text-xs text-muted">El importe se calcula con el precio vigente de cada empresa o grupo.</p>
              </div>
            </>
          )}
        </Card>
      )}

      <Modal
        open={!!override}
        onClose={() => setOverride(null)}
        title="Ya tiene esta comida registrada"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOverride(null)}>
              Cancelar
            </Button>
            <Button variant="danger" disabled={!override?.reason.trim() || busy} onClick={() => override && registerOne(override.worker, override.reason)}>
              Registrar de todos modos
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {override && fullName(override.worker)} ya tiene {meal.name.toLowerCase()} el {formatDate(date)}. Si es correcto (por ejemplo, doble turno autorizado), escribe el motivo. Quedará en el registro de auditoría.
        </p>
        <Field label="Motivo" className="mt-3">
          <Input autoFocus value={override?.reason ?? ''} onChange={(e) => override && setOverride({ ...override, reason: e.target.value })} />
        </Field>
      </Modal>
    </div>
  )
}
