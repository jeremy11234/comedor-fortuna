import { useLiveQuery } from 'dexie-react-hooks'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useKept } from '../lib/autoUpdate'
import { useUser } from '../auth'
import { METHOD_ICON, PayHow } from '../components/PayHow'
import { usePeriod } from '../components/PeriodPicker'
import { sectorLabel, useSector } from '../components/Sector'
import { Button, Modal, PageHeader, cx, useToast, Loading } from '../components/ui'
import { db, type PayerType, type Worker } from '../db/schema'
import { formatDate } from '../lib/dates'
import { COBRO_METHODS, markCobros, unmarkCobros, type CobroHow, type CobroKey } from '../lib/engine'
import { useLookups } from '../lib/hooks'
import { money } from '../lib/money'

interface Row { worker: Worker; groupId: string; qty: number; due: number; paid: number; by: Partial<Record<string, number>>; payer: PayerType }
interface GroupBlock { id: string; name: string; rows: Row[]; due: number; paid: number; payer: PayerType }
type Filter = 'todos' | 'falta' | 'pagaron'

const PAYER_TEXT: Record<PayerType, string> = { empresa: 'Paga Minera Fortuna', grupo: 'Paga su contrata', trabajador: 'Cada uno paga lo suyo' }
const status = (due: number, paid: number) => (due <= 0 ? 'nada' : paid >= due ? 'pagado' : paid > 0 ? 'parcial' : 'debe')

const methodsText = (by: Partial<Record<string, number>>) => Object.entries(by).filter(([, v]) => v).map(([m, v]) => `${m} ${money(v!)}`).join(' · ')

/** Tabla de cobros: todos los grupos del sector con su gente; se marca quién ya pagó. */
export function Cobrar() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const [sector] = useSector(L)
  const { period, picker, shift } = usePeriod('c14')
  const [filter, setFilter] = useKept<Filter>('filter', 'todos')
  const [q, setQ] = useKept('q', '')
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [ask, setAsk] = useState<GroupBlock | null>(null)
  const [paying, setPaying] = useState<{ title: string; id: string; rows: Row[]; group?: string } | null>(null)

  const data = useLiveQuery(async () => {
    const cons = (await db.consumptions.where('date').between(period.from, period.to, true, true).toArray()).filter((c) => c.status === 'vigente' && c.companyId === sector)
    const byId = new Map(cons.map((c) => [c.id, c]))
    const charges = (await db.charges.where('date').between(period.from, period.to, true, true).toArray()).filter((x) => x.status === 'vigente' && byId.has(x.consumptionId))
    const pays = (await db.payments.toArray()).filter((p) => p.status === 'vigente' && p.cobro && p.cobro.from >= period.from && p.cobro.to <= period.to)
    return { cons, byId, charges, pays }
  }, [period.from, period.to, sector])

  const groups = useMemo(() => {
    if (!L || !data) return [] as GroupBlock[]
    const rows = new Map<string, Row>()
    const key = (w: string, g: string) => `${g}|${w}`
    for (const c of data.cons) {
      const k = key(c.workerId, c.groupId)
      const worker = L.worker(c.workerId)
      if (!worker) continue
      const r = rows.get(k) ?? { worker, groupId: c.groupId, qty: 0, due: 0, paid: 0, by: {}, payer: 'empresa' as PayerType }
      r.qty += c.qty
      rows.set(k, r)
    }
    for (const x of data.charges) {
      const c = data.byId.get(x.consumptionId)!
      const r = rows.get(key(c.workerId, c.groupId))
      if (!r) continue
      r.due += x.amount
      r.payer = x.payerType
    }
    for (const p of data.pays) {
      const r = rows.get(key(p.cobro!.workerId, p.cobro!.groupId))
      if (!r) continue
      r.paid += p.amount
      r.by[p.method] = (r.by[p.method] ?? 0) + p.amount
    }
    const by = new Map<string, GroupBlock>()
    for (const r of rows.values()) {
      const g = by.get(r.groupId) ?? { id: r.groupId, name: L.group(r.groupId)?.name ?? 'Sin grupo', rows: [], due: 0, paid: 0, payer: r.payer }
      g.rows.push(r)
      g.due += r.due
      g.paid += Math.min(r.paid, r.due)
      by.set(r.groupId, g)
    }
    const name = (w: Worker) => (w.lastNames || w.firstNames)
    for (const g of by.values()) g.rows.sort((a, b) => name(a.worker).localeCompare(name(b.worker)))
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [L, data])

  if (!L || !data) return <Loading />
  const full = (w: Worker) => (w.lastNames ? `${w.firstNames} ${w.lastNames}` : w.firstNames)
  const words = q.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean)
  const visible = (r: Row) => {
    const st = status(r.due, r.paid)
    if (filter === 'falta' && (st === 'pagado' || st === 'nada')) return false
    if (filter === 'pagaron' && st !== 'pagado') return false
    if (!words.length) return true
    const t = `${full(r.worker)} ${r.worker.docNumber}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    return words.every((x) => t.includes(x))
  }
  const total = groups.reduce((s, g) => s + g.due, 0)
  const paid = groups.reduce((s, g) => s + g.paid, 0)
  const byMethod = COBRO_METHODS.map((m) => [m, groups.reduce((s, g) => s + g.rows.reduce((t, r) => t + (r.by[m] ?? 0), 0), 0)] as const)
  const people = groups.reduce((s, g) => s + g.rows.length, 0)
  const paidPeople = groups.reduce((s, g) => s + g.rows.filter((r) => status(r.due, r.paid) === 'pagado').length, 0)
  const k = (r: Row): CobroKey => ({ workerId: r.worker.id, groupId: r.groupId, from: period.from, to: period.to })
  const paidBy = (key: CobroKey, type: PayerType) => (type === 'trabajador' ? full(L.worker(key.workerId)!) : type === 'grupo' ? (L.group(key.groupId)?.name ?? 'Contrata') : (L.company(sector)?.name ?? 'Minera Fortuna'))

  const unmark = async (id: string, rows: Row[], done: string) => {
    setBusy(id)
    try {
      await unmarkCobros(db, user, rows.map(k))
      toast.ok(done)
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }
  const toggle = (r: Row) => {
    const id = `${r.groupId}|${r.worker.id}`
    if (status(r.due, r.paid) === 'pagado') return unmark(id, [r], `Quitado: ${full(r.worker)} vuelve a "falta pagar".`)
    setPaying({ title: full(r.worker), id, rows: [r] })
  }
  const pay = async (how: CobroHow) => {
    if (!paying) return
    const { id, rows, title, group } = paying
    setBusy(id)
    try {
      const added = await markCobros(db, user, rows.map(k), paidBy, how)
      const text = methodsText(typeof how === 'string' ? { [how]: added } : how)
      toast.ok(group ? `${group}: marqué ${rows.length} ${rows.length === 1 ? 'persona' : 'personas'} (${text}).` : `${title} pagó: ${text}.`)
      setPaying(null)
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }
  const sectorName = L.company(sector) ? sectorLabel(L.company(sector)!.name) : ''

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4">
      <PageHeader title="Cobrar" subtitle="Marca quién ya pagó. Lo pagado se ve en verde y lo que falta, en rojo." />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        {picker}
        <div className="grid grid-cols-2 gap-2 pb-0.5 sm:flex sm:gap-1">
          <Button variant="secondary" aria-label="Periodo anterior" onClick={() => shift(-1)}><ChevronLeft size={18} /><span className="sm:hidden">Anterior</span></Button>
          <Button variant="secondary" aria-label="Periodo siguiente" onClick={() => shift(1)}><span className="sm:hidden">Siguiente</span><ChevronRight size={18} /></Button>
        </div>
      </div>

      {/* Totales del periodo */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="elev rounded-2xl bg-surface p-3 ring-1 ring-line"><div className="text-xs text-muted sm:text-sm">Total del periodo</div><div className="num text-lg font-semibold sm:text-2xl">{money(total)}</div></div>
        <div className="elev rounded-2xl bg-ok/10 p-3 ring-1 ring-ok/30"><div className="text-xs text-ok sm:text-sm">Ya cobrado</div><div className="num text-lg font-semibold text-ok sm:text-2xl">{money(paid)}</div></div>
        <div className="elev rounded-2xl bg-bad/10 p-3 ring-1 ring-bad/30"><div className="text-xs text-bad sm:text-sm">Falta cobrar</div><div className="num text-lg font-semibold text-bad sm:text-2xl">{money(total - paid)}</div></div>
      </div>
      <div className="text-sm text-muted">{formatDate(period.from)} al {formatDate(period.to)} · {sectorName} · pagaron {paidPeople} de {people} personas</div>
      {byMethod.some(([, v]) => v > 0) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {byMethod.map(([m, v]) => <span key={m} className="flex items-center gap-1.5">{METHOD_ICON[m]} {m} <b className="num">{money(v)}</b></span>)}
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre" aria-label="Buscar por nombre" className="h-12 w-full rounded-xl border border-line bg-surface pl-10 pr-3 text-base" />
        </div>
        <div role="tablist" className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-surface p-1 sm:w-96">
          {([['todos', 'Todos'], ['falta', 'Falta pagar'], ['pagaron', 'Ya pagaron']] as const).map(([v, t]) => (
            <button key={v} role="tab" aria-selected={filter === v} onClick={() => setFilter(v)} className={cx('h-10 rounded-lg text-sm font-semibold', filter === v ? 'bg-brand text-white' : 'text-muted hover:bg-bg')}>{t}</button>
          ))}
        </div>
      </div>

      {groups.length === 0 && <p className="rounded-xl border border-dashed border-line bg-surface p-6 text-center text-muted">No hay comidas marcadas en {sectorName || 'este sector'} en este periodo.</p>}

      {groups.map((g) => {
        const rows = g.rows.filter(visible)
        if (!rows.length && (q || filter !== 'todos')) return null
        const open = !closed.has(g.id) || !!q
        const allPaid = g.paid >= g.due && g.due > 0
        const pct = g.due ? Math.round((g.paid / g.due) * 100) : 0
        return (
          <section key={g.id} className={cx('elev overflow-hidden rounded-2xl bg-surface ring-1', allPaid ? 'ring-ok/40' : 'ring-line')}>
            <header className={cx('flex flex-wrap items-center gap-3 p-3 sm:p-4', allPaid && 'bg-ok/10')}>
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n })} aria-expanded={open}>
                <ChevronDown size={20} className={cx('shrink-0 text-muted transition-transform', !open && '-rotate-90')} />
                <span className="min-w-0">
                  <span className="block truncate text-lg font-semibold">{g.name}</span>
                  <span className="block text-sm text-muted">{PAYER_TEXT[g.payer]}{g.name === 'Platos extras' ? '' : ` · ${g.rows.length} ${g.rows.length === 1 ? 'persona' : 'personas'}`}</span>
                </span>
              </button>
              <div className="text-right">
                <div className="num font-semibold">{money(g.paid)} <span className="font-normal text-muted">de {money(g.due)}</span></div>
                <div className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-bg"><div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} /></div>
              </div>
              <Button size="sm" variant={allPaid ? 'secondary' : 'success'} disabled={busy === g.id || g.due <= 0} onClick={() => (allPaid ? setAsk(g) : setPaying({ title: `Todo el grupo ${g.name}`, id: g.id, group: g.name, rows: g.rows.filter((r) => ['debe', 'parcial'].includes(status(r.due, r.paid))) }))} className="w-full sm:w-auto">
                {allPaid ? 'Quitar pagado del grupo' : <><Check size={16} /> Todo el grupo pagó</>}
              </Button>
            </header>
            {open && (
              <ul className="divide-y divide-line border-t border-line">
                {rows.map((r) => {
                  const st = status(r.due, r.paid)
                  const id = `${r.groupId}|${r.worker.id}`
                  return (
                    <li key={id} className={cx('flex items-center gap-3 px-3 py-2.5 sm:px-4', st === 'pagado' && 'bg-ok/10', st === 'parcial' && 'bg-warn/10')}>
                      <span className={cx('h-10 w-1.5 shrink-0 rounded-full', st === 'pagado' ? 'bg-ok' : st === 'parcial' ? 'bg-warn' : st === 'debe' ? 'bg-bad' : 'bg-line')} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{full(r.worker)}</span>
                        <span className="block text-sm text-muted">{r.qty} {r.worker.kind === 'extras' ? (r.qty === 1 ? 'plato' : 'platos') : r.qty === 1 ? 'comida' : 'comidas'} · <span className="num">{money(r.due)}</span>{st === 'parcial' && <span className="text-warn"> · falta {money(r.due - r.paid)}</span>}</span>
                        {r.paid > 0 && <span className="block text-sm text-ok">{methodsText(r.by)}</span>}
                      </span>
                      <button
                        disabled={busy === id || st === 'nada'}
                        aria-pressed={st === 'pagado'}
                        onClick={() => toggle(r)}
                        className={cx('flex h-11 min-w-28 shrink-0 items-center justify-center gap-1.5 rounded-lg border-2 px-3 text-sm font-semibold transition-colors disabled:opacity-50', st === 'pagado' ? 'border-ok bg-ok text-white' : st === 'parcial' ? 'border-warn text-warn' : 'border-line bg-bg text-ink hover:border-ok')}
                      >
                        {st === 'pagado' ? <><Check size={18} strokeWidth={3} /> Pagó</> : st === 'parcial' ? 'Completar' : 'Marcar pagó'}
                      </button>
                    </li>
                  )
                })}
                {!rows.length && <li className="p-3 text-center text-sm text-muted">Nadie en este filtro.</li>}
              </ul>
            )}
          </section>
        )
      })}

      {paying && <PayHow title={paying.title} detail={`${paying.group ? `${paying.rows.length} ${paying.rows.length === 1 ? 'persona' : 'personas'} · ` : ''}${formatDate(period.from)} al ${formatDate(period.to)}`} keys={paying.rows.map(k)} busy={busy === paying.id} onPay={pay} onClose={() => setPaying(null)} />}

      <Modal open={!!ask} onClose={() => setAsk(null)} title="¿Quitar la marca de pagado?" footer={<><Button variant="secondary" onClick={() => setAsk(null)}><X size={16} /> Cancelar</Button><Button variant="danger" onClick={() => { if (!ask) return; const rows = ask.rows.filter((r) => r.paid > 0); setAsk(null); void unmark(ask.id, rows, `${ask.name}: quité la marca a ${rows.length} personas.`) }}>Sí, quitar</Button></>}>
        {ask && <p>Las personas de <b>{ask.name}</b> vuelven a "falta pagar" en este periodo. Los pagos quedan anulados en el historial.</p>}
      </Modal>
    </div>
  )
}
