import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, ChevronRight, Plus, Trash2, UtensilsCrossed } from 'lucide-react'
import { useState } from 'react'
import { useUser } from '../auth'
import { usePeriod } from '../components/PeriodPicker'
import { sectorLabel, useSector } from '../components/Sector'
import { Button, Card, Field, Input, Modal, PageHeader, useToast } from '../components/ui'
import { db, type Consumption } from '../db/schema'
import { formatDate, today } from '../lib/dates'
import { EXTRA_MEAL, registerExtra, voidConsumption } from '../lib/engine'
import { useLookups } from '../lib/hooks'
import { money, parseMoney } from '../lib/money'

const empty = () => ({ date: today(), dish: '', qty: '1', price: '', forWhom: 'Sociedad' })

/** Platos extras (p. ej. para la sociedad): cada registro con su plato, cantidad y precio. */
export function Extras() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const [sector] = useSector(L)
  const { period, picker, shift } = usePeriod('c14')
  const [f, setF] = useState(empty)
  const [busy, setBusy] = useState(false)
  const [del, setDel] = useState<Consumption | null>(null)
  const list = useLiveQuery(async () => (await db.consumptions.where('date').between(period.from, period.to, true, true).toArray())
    .filter((c) => c.mealTypeId === EXTRA_MEAL.id && c.status === 'vigente' && c.companyId === sector)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)), [period.from, period.to, sector])
  const recent = useLiveQuery(async () => {
    const all = (await db.consumptions.where('mealTypeId').equals(EXTRA_MEAL.id).toArray()).filter((c) => c.status === 'vigente' && c.dish)
    return [...new Map(all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((c) => [c.dish!.toLowerCase(), c])).values()].slice(0, 6)
  }, [])
  if (!L || !list) return null
  const price = parseMoney(f.price)
  const qty = Number(f.qty)
  const valid = f.dish.trim() && Number.isInteger(qty) && qty > 0 && !Number.isNaN(price) && price > 0 && f.date
  const save = async () => {
    setBusy(true)
    try {
      await registerExtra(db, user, { companyId: sector, date: f.date, dish: f.dish, qty, unitPrice: price, forWhom: f.forWhom })
      toast.ok(`Plato extra registrado: ${qty} × ${f.dish.trim()} = ${money(price * qty)}.`)
      setF({ ...empty(), date: f.date, forWhom: f.forWhom })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!del) return
    try {
      await voidConsumption(db, user, del.id, 'Borrado en Platos extras')
      toast.ok('Plato extra borrado.')
    } catch (e) {
      toast.error(e)
    }
    setDel(null)
  }
  const total = list.reduce((s, c) => s + c.total, 0)
  const sectorName = L.company(sector) ? sectorLabel(L.company(sector)!.name) : ''
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-4">
      <PageHeader title="Platos extras" subtitle="Platos especiales, por ejemplo para la sociedad. Escribe el precio cada vez. Los paga Minera Fortuna." />

      <Card title={<span className="flex items-center gap-2"><Plus size={18} /> Registrar plato extra</span>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Plato" className="sm:col-span-2">
            <Input value={f.dish} onChange={(e) => setF({ ...f, dish: e.target.value })} placeholder="Ej.: Pachamanca, Trucha frita…" />
          </Field>
          {recent && recent.length > 0 && (
            <div className="-mt-1 flex flex-wrap gap-2 sm:col-span-2">
              {recent.map((c) => (
                <button key={c.id} onClick={() => setF({ ...f, dish: c.dish!, price: (c.unitPrice / 100).toString() })} className="h-9 rounded-full border border-line bg-bg px-3 text-sm hover:border-primary">
                  {c.dish} · {money(c.unitPrice)}
                </button>
              ))}
            </div>
          )}
          <Field label="Cantidad de platos">
            <div className="flex items-center gap-2">
              <Button variant="secondary" aria-label="Menos" onClick={() => setF({ ...f, qty: String(Math.max(1, (Number(f.qty) || 1) - 1)) })}>−</Button>
              <Input inputMode="numeric" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} className="w-20 text-center" aria-label="Cantidad" />
              <Button variant="secondary" aria-label="Más" onClick={() => setF({ ...f, qty: String((Number(f.qty) || 0) + 1) })}>+</Button>
            </div>
          </Field>
          <Field label="Precio por plato (S/)">
            <Input inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} placeholder="Ej.: 25.00" />
          </Field>
          <Field label="Día">
            <Input type="date" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </Field>
          <Field label="Para quién">
            <Input value={f.forWhom} onChange={(e) => setF({ ...f, forWhom: e.target.value })} placeholder="Sociedad" />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-lg">Total: <b className="num">{valid ? money(price * qty) : '—'}</b></span>
          <Button size="lg" disabled={!valid || busy} onClick={save}><UtensilsCrossed size={18} /> {busy ? 'Guardando…' : 'Guardar plato extra'}</Button>
        </div>
      </Card>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        {picker}
        <div className="grid grid-cols-2 gap-2 pb-0.5 sm:flex sm:gap-1">
          <Button variant="secondary" aria-label="Periodo anterior" onClick={() => shift(-1)}><ChevronLeft size={18} /><span className="sm:hidden">Anterior</span></Button>
          <Button variant="secondary" aria-label="Periodo siguiente" onClick={() => shift(1)}><span className="sm:hidden">Siguiente</span><ChevronRight size={18} /></Button>
        </div>
      </div>

      <Card title={`Platos extras de ${sectorName}: ${formatDate(period.from)} al ${formatDate(period.to)}`} actions={<span className="num text-lg font-bold">{money(total)}</span>}>
        {list.length === 0 ? <p className="text-center text-muted">No hay platos extras en este periodo.</p> : (
          <ul className="-my-2 divide-y divide-line">
            {list.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{c.qty} × {c.dish}</span>
                  <span className="block text-sm text-muted">{formatDate(c.date)} · {money(c.unitPrice)} c/u{c.forWhom ? ` · para ${c.forWhom}` : ''}</span>
                </span>
                <b className="num shrink-0">{money(c.total)}</b>
                <button aria-label="Borrar" onClick={() => setDel(c)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-bad/10 hover:text-bad"><Trash2 size={18} /></button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal open={!!del} onClose={() => setDel(null)} title="¿Borrar este plato extra?" footer={<><Button variant="secondary" onClick={() => setDel(null)}>Cancelar</Button><Button variant="danger" onClick={remove}>Sí, borrar</Button></>}>
        {del && <p>{del.qty} × {del.dish} del {formatDate(del.date)} por <b>{money(del.total)}</b>. Queda anulado en el historial.</p>}
      </Modal>
    </div>
  )
}
