import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useUser } from '../auth'
import { usePeriod } from '../components/PeriodPicker'
import { CampaignPdfButton } from '../components/CampaignPdfButton'
import { ScopeOptions } from '../components/ScopeSelect'
import { sectorOfScope, useSector } from '../components/Sector'
import { Button, Card, Field, Modal, PageHeader, Select, cx, useToast, Loading } from '../components/ui'
import { db, type Consumption, type Worker } from '../db/schema'
import { daysOf, dow, formatDate, inRange, today } from '../lib/dates'
import { can, MARK_CODES, registerConsumption, setMark, undoConsumption, voidConsumption } from '../lib/engine'
import { fullName, useLookups } from '../lib/hooks'
import { money } from '../lib/money'

/** Registro tipo planilla: trabajadores en filas, días en columnas, como el cuadro de Excel del comedor. */
export function Grid() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const { period, picker, shift } = usePeriod('c14')
  const [scope, setScope] = useState('')
  const [sector] = useSector(L)
  useEffect(() => setScope(''), [sector])
  const [cell, setCell] = useState<{ w: Worker; date: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const days = daysOf(period)

  const data = useLiveQuery(async () => {
    const cons = (await db.consumptions.where('date').between(period.from, period.to, true, true).toArray()).filter((c) => c.status === 'vigente')
    const marks = await db.marks.where('date').between(period.from, period.to, true, true).toArray()
    const assignments = await db.assignments.toArray()
    const periods = await db.servicePeriods.toArray()
    return { cons, marks, assignments, periods }
  }, [period.from, period.to])

  const [kind, id] = scope.split(':')
  const rows = useMemo(() => {
    if (!L || !data || !scope) return []
    // Trabajadores asignados a este grupo o empresa en algún día del periodo
    const ids = new Set(
      data.assignments
        .filter((a) => (kind === 'g' ? a.groupId === id : a.companyId === id) && a.from <= period.to && (!a.to || a.to >= period.from))
        .map((a) => a.workerId),
    )
    return L.workers.filter((w) => ids.has(w.id) && w.kind !== 'extras')
  }, [L, data, scope, kind, id, period.from, period.to])

  if (!L || !data) return <Loading />

  // índices para que el cuadro sea rápido aunque el grupo tenga cientos de personas
  const consIx = new Map<string, Consumption[]>()
  for (const c of data.cons) {
    const k = `${c.workerId}|${c.date}`
    const arr = consIx.get(k)
    if (arr) arr.push(c)
    else consIx.set(k, [c])
  }
  const markIx = new Map(data.marks.map((m) => [`${m.workerId}|${m.date}`, m]))
  const perW = new Map<string, typeof data.periods>()
  for (const p of data.periods) perW.set(p.workerId, [...(perW.get(p.workerId) ?? []), p])
  const asgW = new Map<string, typeof data.assignments>()
  for (const a of data.assignments) asgW.set(a.workerId, [...(asgW.get(a.workerId) ?? []), a])
  const consOf = (wid: string, date: string) => consIx.get(`${wid}|${date}`) ?? []
  const markOf = (wid: string, date: string) => markIx.get(`${wid}|${date}`)
  const inService = (wid: string, date: string) => (perW.get(wid) ?? []).some((p) => inRange(date, p.start, p.end))
  const belongs = (wid: string, date: string) => (asgW.get(wid) ?? []).some((a) => inRange(date, a.from, a.to) && (kind === 'g' ? a.groupId === id : a.companyId === id))
  const rowTotal = (wid: string) => days.reduce((s, d) => (belongs(wid, d) ? s + consOf(wid, d).reduce((x, c) => x + c.total, 0) : s), 0)
  const dayTotal = (date: string) => rows.reduce((s, w) => (belongs(w.id, date) ? s + consOf(w.id, date).reduce((x, c) => x + c.total, 0) : s), 0)

  async function toggleMeal(w: Worker, date: string, mealTypeId: string, existing?: Consumption) {
    setBusy(true)
    try {
      if (existing) {
        const recent = existing.createdBy === user.id && Date.now() - new Date(existing.createdAt).getTime() < 60_000
        if (recent) await undoConsumption(db, user, existing.id)
        else if (can(user, 'anularConsumo')) await voidConsumption(db, user, existing.id, 'Corrección en planilla')
        else throw new Error('Para quitar una comida ya registrada, pide a un supervisor que la anule.')
      } else await registerConsumption(db, user, { workerId: w.id, date, mealTypeId })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  async function fillDay(w: Worker, date: string) {
    setBusy(true)
    try {
      for (const m of L!.meals.filter((x) => x.active)) if (!consOf(w.id, date).some((c) => c.mealTypeId === m.id)) await registerConsumption(db, user, { workerId: w.id, date, mealTypeId: m.id })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  const sel = cell ? { cons: consOf(cell.w.id, cell.date), mark: markOf(cell.w.id, cell.date) } : null

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Cuadro de 14 días" subtitle="Como tu Excel: cada casilla dice cuántas comidas tuvo la persona ese día. Tócala para corregirla." actions={<CampaignPdfButton period={period} label="Descargar todo en PDF" />} />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        <Field label="Grupo">
          <Select value={scope && sectorOfScope(L, scope) === sector ? scope : ''} onChange={(e) => setScope(e.target.value)} className="w-full sm:w-72">
            <option value="">Elige un grupo…</option>
            <ScopeOptions companies={L.companies.filter((c) => c.id === sector)} groups={L.groups} />
          </Select>
        </Field>
        {picker}
        <div className="grid grid-cols-2 gap-2 pb-0.5 sm:flex sm:gap-1">
          <Button variant="secondary" aria-label="Periodo anterior" onClick={() => shift(-1)}><ChevronLeft size={18} /><span className="sm:hidden">Anterior</span></Button>
          <Button variant="secondary" aria-label="Periodo siguiente" onClick={() => shift(1)}><span className="sm:hidden">Siguiente</span><ChevronRight size={18} /></Button>
        </div>
      </div>
      <Card>
        {!scope ? (
          <p className="text-sm text-muted">Elige un grupo o una empresa.</p>
        ) : !rows.length ? (
          <p className="text-sm text-muted">No hay trabajadores asignados en este periodo.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4">
            <table className="text-sm">
              <thead>
                <tr className="text-xs text-muted">
                  <th className="sticky left-0 z-10 bg-surface px-2 py-1 text-left">Trabajador</th>
                  {days.map((d) => (
                    <th key={d} className={cx('px-0.5 py-1 text-center font-semibold', d === today() && 'text-primary')}>
                      <div>{dow(d)}</div>
                      <div className="num">{d.slice(8)}</div>
                    </th>
                  ))}
                  <th className="px-2 py-1 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => (
                  <tr key={w.id} className="border-t border-line/70">
                    <td className="sticky left-0 z-10 max-w-28 truncate bg-surface px-2 py-1 font-medium sm:max-w-44" title={fullName(w)}>{fullName(w)}</td>
                    {days.map((d) => {
                      const cs = consOf(w.id, d)
                      const mk = markOf(w.id, d)
                      const ok = d <= today() && inService(w.id, d) && belongs(w.id, d)
                      const n = cs.reduce((s, c) => s + c.qty, 0)
                      return (
                        <td key={d} className="p-0.5">
                          <button
                            disabled={!ok}
                            onClick={() => setCell({ w, date: d })}
                            title={ok ? [cs.map((c) => L.meal(c.mealTypeId)?.name).join(', '), mk?.code].filter(Boolean).join(' · ') || 'Sin registro' : 'Día futuro, fuera de servicio o de otro grupo'}
                            className={cx(
                              'num h-10 w-10 rounded-md border text-sm font-semibold',
                              !ok ? 'border-transparent bg-bg text-muted/40' : mk && !n ? 'border-warn/40 bg-warn/10 text-warn' : n >= 3 ? 'border-ok/40 bg-ok/15 text-ok' : n > 0 ? 'border-primary/40 bg-primary/10 text-primary' : 'border-line hover:border-primary',
                            )}
                          >
                            {/* Si ese día tiene comidas se muestra cuántas, aunque tenga marca: así se saca la cuenta fácil */}
                            {!ok ? '·' : n || mk?.code || ''}
                          </button>
                        </td>
                      )
                    })}
                    <td className="num whitespace-nowrap px-2 text-right font-semibold">{money(rowTotal(w.id))}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line text-xs font-semibold">
                  <td className="sticky left-0 bg-surface px-2 py-2">Total del día</td>
                  {days.map((d) => <td key={d} className="num px-0.5 text-center">{dayTotal(d) ? Math.round(dayTotal(d) / 100) : ''}</td>)}
                  <td className="num whitespace-nowrap px-2 text-right">{money(rows.reduce((s, w) => s + rowTotal(w.id), 0))}</td>
                </tr>
              </tfoot>
            </table>
            <p className="mt-2 text-xs text-muted">Números: comidas del día (3 = desayuno, almuerzo y cena). Totales del día en soles. Las casillas grises son días futuros, fuera de servicio o en otro grupo.</p>
          </div>
        )}
      </Card>

      <Modal open={!!cell} onClose={() => setCell(null)} title={cell ? `${fullName(cell.w)} · ${dow(cell.date)} ${formatDate(cell.date)}` : ''}>
        {cell && sel && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-3 gap-2">
              {L.meals.filter((m) => m.active).map((m) => {
                const c = sel.cons.find((x) => x.mealTypeId === m.id)
                return (
                  <button key={m.id} disabled={busy || !!sel.mark} onClick={() => toggleMeal(cell.w, cell.date, m.id, c)} className={cx('flex h-16 flex-col items-center justify-center rounded-xl border font-semibold disabled:opacity-50', c ? 'border-ok bg-ok/15 text-ok' : 'border-line')}>
                    {m.name}
                    <span className="text-xs font-normal">{c ? money(c.total) : 'no registrado'}</span>
                  </button>
                )
              })}
            </div>
            {!sel.mark && sel.cons.length < L.meals.filter((m) => m.active).length && (
              <Button disabled={busy} onClick={() => fillDay(cell.w, cell.date)}>Registrar las 3 comidas</Button>
            )}
            <div>
              <div className="mb-2 text-sm font-medium">Marca del día (no genera importe)</div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(MARK_CODES).map(([code, label]) => (
                  <Button key={code} size="sm" variant={sel.mark?.code === code ? 'primary' : 'secondary'} disabled={busy} onClick={() => setMark(db, user, cell.w.id, cell.date, sel.mark?.code === code ? null : code).catch(toast.error)}>
                    {code}{label !== code && ` · ${label}`}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
