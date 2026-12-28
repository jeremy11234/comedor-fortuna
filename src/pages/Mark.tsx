import { useLiveQuery } from 'dexie-react-hooks'
import { Link } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, Coffee, Moon, Search, Soup, UserX, UtensilsCrossed, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useUser } from '../auth'
import { ScopeOptions } from '../components/ScopeSelect'
import { defaultScope, sectorLabel, sectorOfScope, useScope, useSector } from '../components/Sector'
import { Button, cx, Modal, useToast, Loading } from '../components/ui'
import { db, type Consumption, type Worker } from '../db/schema'
import { addDays, inRange, today } from '../lib/dates'
import { isAuto } from '../lib/autoAbsent'
import { can, registerConsumption, setMark, undoConsumption, voidConsumption } from '../lib/engine'
import { useLookups } from '../lib/hooks'

const MEALS: { id: string; label: string; icon: ReactNode }[] = [
  { id: 'desayuno', label: 'Desayuno', icon: <Coffee size={20} /> },
  { id: 'almuerzo', label: 'Almuerzo', icon: <Soup size={20} /> },
  { id: 'cena', label: 'Cena', icon: <Moon size={20} /> },
]
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
function longDate(d: string) {
  const [y, m, dd] = d.split('-').map(Number)
  const dt = new Date(y, m - 1, dd)
  const base = `${DAYS[dt.getDay()]} ${dd} de ${MONTHS[m - 1]}`
  if (d === today()) return `Hoy, ${base}`
  if (d === addDays(today(), -1)) return `Ayer, ${base}`
  return base.charAt(0).toUpperCase() + base.slice(1)
}
const NO_VINO = 'X'

/** Pantalla principal: un día, un grupo, y por persona tres botones grandes. */
export function Mark() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const [date, setDate] = useState(today())
  const [sector] = useSector(L)
  const [scope, setScope] = useScope(sector)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [onlyMissing, setOnlyMissing] = useState(false)
  const [bulk, setBulk] = useState<string | null>(null)

  const data = useLiveQuery(async () => {
    const cons = (await db.consumptions.where('date').equals(date).toArray()).filter((c) => c.status === 'vigente')
    const marks = await db.marks.where('date').equals(date).toArray()
    const assignments = await db.assignments.toArray()
    const periods = await db.servicePeriods.toArray()
    return { cons, marks, assignments, periods }
  }, [date])

  // con un nombre escrito se busca en todo el sector, sin elegir grupo
  const searching = q.trim().length > 0
  const { people, groupOf } = useMemo(() => {
    const groupOf = new Map<string, string>()
    if (!L || !data || (!scope && !searching)) return { people: [] as Worker[], groupOf }
    const [kind, id] = scope.split(':')
    const ids = new Set<string>()
    for (const a of data.assignments) {
      if (!inRange(date, a.from, a.to)) continue
      const ok = searching ? a.companyId === sector : kind === 'g' ? a.groupId === id : a.companyId === id
      if (ok) { ids.add(a.workerId); groupOf.set(a.workerId, a.groupId) }
    }
    const words = q.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean)
    const people = L.workers
      .filter((w) => w.kind !== 'extras' && ids.has(w.id) && data.periods.some((p) => p.workerId === w.id && inRange(date, p.start, p.end)))
      .filter((w) => {
        if (!words.length) return true
        const t = `${w.firstNames} ${w.lastNames} ${w.docNumber}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        return words.every((x) => t.includes(x))
      })
      .sort((a, b) => (a.lastNames || a.firstNames).localeCompare(b.lastNames || b.firstNames))
    return { people, groupOf }
  }, [L, data, scope, q, date, searching, sector])

  if (!L || !data) return <Loading />
  // un grupo elegido que ya no existe en la lista (p. ej. tras ordenar las empresas)
  if (scope && scope !== defaultScope(sector)) {
    const [k, sid] = scope.split(':')
    const g = k === 'g' ? L.group(sid) : undefined
    const fixed = k === 'g' ? (!g ? '' : L.groups.filter((x) => x.companyId === g.companyId && x.active).length <= 1 ? `c:${g.companyId}` : scope) : L.company(sid) ? scope : ''
    const inSector = fixed && sectorOfScope(L, fixed) === sector ? fixed : ''
    if (inSector !== scope) setTimeout(() => setScope(inSector || defaultScope(sector)))
  }
  const sectorCompany = L.company(sector)
  const sectorGroups = L.groups.filter((g) => g.companyId === sector && g.active)
  const allGroups = !!sectorCompany && scope === `c:${sector}` && sectorGroups.filter((g) => g.name !== 'Platos extras').length > 1
  const name = (w: Worker) => (w.lastNames ? `${w.firstNames} ${w.lastNames}` : w.firstNames)
  const consOf = (wid: string) => data.cons.filter((c) => c.workerId === wid)
  const markOf = (wid: string) => data.marks.find((m) => m.workerId === wid)
  const done = (wid: string) => consOf(wid).length > 0 || !!markOf(wid)
  const doneCount = people.filter((p) => done(p.id)).length
  const shown = onlyMissing ? people.filter((p) => !done(p.id)) : people
  const visible = new Set(people.map((p) => p.id))
  const bulkTargets = (meal: string) => people.filter((p) => (!markOf(p.id) || isAuto(markOf(p.id))) && !consOf(p.id).some((c) => c.mealTypeId === meal))

  const bulkAuto = bulk ? bulkTargets(bulk).filter((p) => markOf(p.id)).length : 0

  async function markAll(meal: string) {
    setBulk(null)
    setBusy('*')
    const made: string[] = []
    try {
      for (const w of bulkTargets(meal)) {
        if (markOf(w.id)) await setMark(db, user, w.id, date, null) // "No vino" automático
        made.push((await registerConsumption(db, user, { workerId: w.id, date, mealTypeId: meal })).id)
      }
      toast.ok(`${MEALS.find((m) => m.id === meal)?.label} marcado a ${made.length} persona(s).`, {
        label: 'Deshacer',
        run: () => {
          ;(async () => {
            for (const id of made) await undoConsumption(db, user, id).catch(() => voidConsumption(db, user, id, 'Deshacer marcado a todos'))
          })().catch(toast.error)
        },
      })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }
  const count = (meal: string) => data.cons.filter((c) => visible.has(c.workerId) && c.mealTypeId === meal).reduce((s, c) => s + c.qty, 0)
  const total = data.cons.filter((c) => visible.has(c.workerId)).reduce((s, c) => s + c.total, 0)

  async function remove(c: Consumption) {
    const recent = c.createdBy === user.id && Date.now() - new Date(c.createdAt).getTime() < 60_000
    if (recent) await undoConsumption(db, user, c.id)
    else if (can(user, 'anularConsumo')) await voidConsumption(db, user, c.id, 'Desmarcado en Marcar comidas')
    else throw new Error('Para quitar una comida ya registrada, pide a un supervisor que la anule.')
  }

  async function toggle(w: Worker, meal: string) {
    setBusy(w.id)
    try {
      const c = consOf(w.id).find((x) => x.mealTypeId === meal)
      if (c) await remove(c)
      else {
        if (markOf(w.id)) await setMark(db, user, w.id, date, null)
        await registerConsumption(db, user, { workerId: w.id, date, mealTypeId: meal })
      }
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }

  async function noVino(w: Worker) {
    setBusy(w.id)
    try {
      if (markOf(w.id)) await setMark(db, user, w.id, date, null)
      else {
        for (const c of consOf(w.id)) await remove(c)
        await setMark(db, user, w.id, date, NO_VINO)
      }
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Marcar comidas</h1>
        <Link to="/extras" className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-sm font-semibold hover:border-primary"><UtensilsCrossed size={18} /> Plato extra</Link>
      </div>

      {/* Día */}
      <div className="flex items-center gap-2 rounded-xl border border-line bg-surface p-2">
        <button aria-label="Día anterior" className="flex h-12 w-12 items-center justify-center rounded-lg hover:bg-bg" onClick={() => setDate(addDays(date, -1))}>
          <ChevronLeft size={24} />
        </button>
        <label className="relative min-w-0 flex-1 overflow-hidden text-center">
          <span className="text-base font-semibold sm:text-lg">{longDate(date)}</span>
          <input type="date" max={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value > today() ? today() : e.target.value)} className="absolute inset-0 h-full w-full appearance-none opacity-0" aria-label="Elegir día" />
        </label>
        <button aria-label="Día siguiente" disabled={date >= today()} className="flex h-12 w-12 items-center justify-center rounded-lg hover:bg-bg disabled:opacity-30" onClick={() => setDate(addDays(date, 1))}>
          <ChevronRight size={24} />
        </button>
      </div>

      {/* Grupo y búsqueda */}
      {sectorGroups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line bg-surface p-4 text-center text-muted">
          {sectorCompany ? sectorLabel(sectorCompany.name) : 'Este sector'} todavía no tiene trabajadores. Se cargarán cuando envíes su Excel.
        </p>
      ) : (
        <>
        <div className="relative">
          <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Buscar por nombre en todo ${sectorCompany ? sectorLabel(sectorCompany.name) : 'el sector'}`} className="h-12 w-full rounded-xl border border-line bg-surface pl-10 pr-10 text-base" aria-label="Buscar trabajador" />
          {searching && <button aria-label="Borrar búsqueda" onClick={() => setQ('')} className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:bg-bg"><X size={18} /></button>}
        </div>
        {!searching && <select value={scope} onChange={(e) => setScope(e.target.value)} className="h-12 w-full rounded-xl border border-line bg-surface px-3 text-base font-medium">
          <option value="">¿Qué grupo vas a marcar?</option>
          <ScopeOptions companies={L.companies.filter((c) => c.id === sector)} groups={L.groups} />
        </select>}
        {!searching && !scope && <p className="text-center text-sm text-muted">Escribe un nombre para buscar en todos los grupos, o elige un grupo.</p>}
        </>
      )}

      {(scope || searching) && (
        <>
          {searching && <p className="text-sm font-medium">{people.length ? `${people.length} ${people.length === 1 ? 'persona encontrada' : 'personas encontradas'} en todos los grupos` : ''}</p>}
          <div className="grid grid-cols-4 gap-2 text-center text-sm">
            {MEALS.map((m) => (
              <div key={m.id} className="elev rounded-2xl bg-surface p-2 ring-1 ring-line">
                <div className="num text-xl font-semibold">{count(m.id)}</div>
                <div className="text-muted">{m.label}s</div>
              </div>
            ))}
            <div className="elev rounded-2xl bg-surface p-2 ring-1 ring-line">
              <div className="num text-xl font-semibold">{Math.round(total / 100).toLocaleString('es-PE')}</div>
              <div className="text-muted">Soles</div>
            </div>
          </div>

          <div className="elev rounded-2xl bg-surface p-3 ring-1 ring-line">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">Marcados: {doneCount} de {people.length}</span>
              <span className="text-muted">{people.length - doneCount > 0 ? `Faltan ${people.length - doneCount}` : people.length ? '¡Todos listos!' : ''}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg" role="progressbar" aria-valuemin={0} aria-valuemax={people.length} aria-valuenow={doneCount}>
              <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${people.length ? (doneCount / people.length) * 100 : 0}%` }} />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button onClick={() => setOnlyMissing(false)} className={cx('h-10 rounded-full px-4 text-sm font-medium', !onlyMissing ? 'bg-brand text-white' : 'bg-bg text-ink')}>Todos ({people.length})</button>
              <button onClick={() => setOnlyMissing(true)} className={cx('h-10 rounded-full px-4 text-sm font-medium', onlyMissing ? 'bg-brand text-white' : 'bg-bg text-ink')}>Faltan marcar ({people.length - doneCount})</button>
              {!searching && <span className="mx-1 hidden w-px bg-line sm:block" />}
              {!searching && MEALS.map((m) => (
                <button key={m.id} disabled={busy === '*' || !bulkTargets(m.id).length} onClick={() => setBulk(m.id)} className="flex h-10 items-center gap-1.5 rounded-full border border-line px-3 text-sm font-medium hover:border-primary disabled:opacity-40">
                  {m.icon} {m.label} a todos
                </button>
              ))}
            </div>
          </div>

          <p className="text-sm text-muted">Toca lo que comió cada persona. Se vuelve verde ✓. Toca otra vez para quitarlo. Si no comió nada, toca <b>No vino</b>. A los campañistas sin ninguna comida se les pone solo al terminar el día.</p>

          <ul className="flex flex-col gap-2">
            {shown.map((w) => {
              const cs = consOf(w.id)
              const mk = markOf(w.id)
              const off = busy === w.id
              return (
                <li key={w.id} className={cx('elev rounded-2xl bg-surface p-3 ring-1', mk ? 'ring-warn/40' : cs.length ? 'ring-ok/40' : 'ring-line')}>
                  <div className="mb-2 flex items-baseline justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{name(w)}</span>
                      {(searching || scope.startsWith('c:')) && <span className="block truncate text-sm text-muted">{L.group(groupOf.get(w.id))?.name ?? 'Sin grupo'}</span>}
                    </span>
                    {mk && <span className="shrink-0 text-sm font-medium text-warn">{isAuto(mk) ? 'No vino (automático)' : mk.code === NO_VINO ? 'No vino' : mk.code === 'DL' ? 'Día libre' : mk.code}</span>}
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {MEALS.map((m) => {
                      const on = cs.some((c) => c.mealTypeId === m.id)
                      return (
                        <button
                          key={m.id}
                          disabled={off}
                          aria-pressed={on}
                          onClick={() => toggle(w, m.id)}
                          className={cx('flex h-16 flex-col items-center justify-center gap-0.5 rounded-lg border-2 text-sm font-semibold transition-colors disabled:opacity-60', on ? 'border-ok bg-ok text-white' : 'border-line bg-bg text-ink')}
                        >
                          {on ? <Check size={20} strokeWidth={3} /> : m.icon}
                          {m.label}
                        </button>
                      )
                    })}
                    <button
                      disabled={off}
                      aria-pressed={!!mk}
                      onClick={() => noVino(w)}
                      className={cx('flex h-16 flex-col items-center justify-center gap-0.5 rounded-lg border-2 text-sm font-semibold disabled:opacity-60', mk ? 'border-warn bg-warn text-white' : 'border-line bg-bg text-muted')}
                    >
                      <UserX size={20} />
                      No vino
                    </button>
                  </div>
                </li>
              )
            })}
            {!!people.length && !shown.length && <li className="elev rounded-2xl bg-surface p-4 text-center text-ok ring-1 ring-line">No falta nadie por marcar.</li>}
            {!people.length && <li className="elev rounded-2xl bg-surface p-4 text-center text-muted ring-1 ring-line">{searching ? 'Nadie con ese nombre en este sector ese día.' : 'No hay personas en este grupo ese día.'}</li>}
          </ul>
        </>
      )}
      <Modal
        open={!!bulk}
        onClose={() => setBulk(null)}
        title={`Marcar ${MEALS.find((m) => m.id === bulk)?.label.toLowerCase()} a todos`}
        footer={<><Button variant="secondary" onClick={() => setBulk(null)}>Cancelar</Button><Button onClick={() => bulk && markAll(bulk)}>Sí, marcar a {bulk ? bulkTargets(bulk).length : 0}</Button></>}
      >
        <p className="text-sm">Se marcará {MEALS.find((m) => m.id === bulk)?.label.toLowerCase()} a las <b>{bulk ? bulkTargets(bulk).length : 0} personas</b> {allGroups ? <b>de todos los grupos de {sectorLabel(sectorCompany!.name)}</b> : 'de este grupo'} que aún no lo tienen el {longDate(date).toLowerCase()}. {allGroups && 'Si es solo para un grupo, cancela y elígelo primero en la lista. '}{bulkAuto > 0 && <b>Incluye a {bulkAuto} con "No vino" automático. </b>}No se toca a quienes les pusiste "No vino" o día libre. Luego puedes quitar a quien no comió.</p>
      </Modal>
    </div>
  )
}
