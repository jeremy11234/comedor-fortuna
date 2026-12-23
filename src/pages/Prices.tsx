import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { useUser } from '../auth'
import { Button, Card, Field, Input, Modal, PageHeader, useToast, Loading } from '../components/ui'
import { db } from '../db/schema'
import { formatDate, today } from '../lib/dates'
import { generalPriceOn, setMealPrice } from '../lib/engine'
import { money, parseMoney } from '../lib/money'

/** Precio de las comidas: ver el precio de hoy y cambiarlo desde una fecha. */
export function Prices() {
  const user = useUser()
  const toast = useToast()
  const [amount, setAmount] = useState('')
  const [from, setFrom] = useState(today())
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const meals = (await db.mealTypes.toArray()).filter((m) => m.active).sort((a, b) => a.order - b.order)
    const rules = await db.priceRules.toArray()
    const affected = from ? (await db.consumptions.where('date').aboveOrEqual(from).toArray()).filter((c) => c.status === 'vigente').length : 0
    return { meals, rules, affected }
  }, [from])
  if (!data) return <Loading />
  const { meals, rules } = data
  const nowPrice = meals.map((m) => generalPriceOn(rules, m.id, today())?.amount)
  const same = nowPrice.every((x) => x === nowPrice[0])
  // historial: un tramo por fecha de inicio (los tres precios juntos)
  const history = [...new Map(rules.filter((r) => r.active && r.scope === 'general').sort((a, b) => b.from.localeCompare(a.from)).map((r) => [r.from, r])).values()]
  const cents = parseMoney(amount)
  const valid = !Number.isNaN(cents) && cents > 0 && !!from
  const save = async () => {
    setBusy(true)
    try {
      const r = await setMealPrice(db, user, { amount: cents, from })
      toast.ok(`Listo: ${money(cents)} por comida desde el ${formatDate(from)}.${r.repriced ? ` Recalculé ${r.repriced.toLocaleString('es-PE')} comidas ya marcadas.` : ''}${r.locked ? ` ${r.locked} de periodos ya liquidados no se tocaron.` : ''}`)
      setConfirm(false)
      setAmount('')
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-4">
      <PageHeader title="Precio de las comidas" subtitle="Un mismo precio para desayuno, almuerzo y cena. Incluye IGV." />
      <Card>
        <p className="text-sm text-muted">Precio de hoy, {formatDate(today())}</p>
        {same ? (
          <p className="mt-1 text-4xl font-bold tabular-nums">{nowPrice[0] ? `${money(nowPrice[0])}` : 'Sin precio'}<span className="ml-2 text-base font-normal text-muted">por comida</span></p>
        ) : (
          <ul className="mt-2 grid gap-1">{meals.map((m, i) => <li key={m.id} className="flex justify-between"><span>{m.name}</span><b className="tabular-nums">{nowPrice[i] ? `${money(nowPrice[i]!)}` : '—'}</b></li>)}</ul>
        )}
      </Card>

      <Card title="Cambiar el precio">
        <div className="flex flex-col gap-4">
          <Field label="Nuevo precio por comida (S/)">
            <div className="flex flex-wrap gap-2">
              {['12', '13', '15'].map((v) => (
                <Button key={v} variant={amount === v ? 'primary' : 'secondary'} onClick={() => setAmount(v)} className="min-w-20">S/ {v}</Button>
              ))}
              <Input inputMode="decimal" placeholder="Otro, ej. 14.50" value={['12', '13', '15'].includes(amount) ? '' : amount} onChange={(e) => setAmount(e.target.value)} className="w-40" aria-label="Otro precio" />
            </div>
          </Field>
          <Field label="¿Desde qué día rige?" hint="Las comidas ya marcadas desde ese día se recalculan con el nuevo precio. Las de periodos ya liquidados no cambian.">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full sm:w-52" />
          </Field>
          <div><Button size="lg" disabled={!valid} onClick={() => setConfirm(true)}>Guardar nuevo precio</Button></div>
        </div>
      </Card>

      <Card title="Precios anteriores">
        {history.length === 0 ? <p className="text-sm text-muted">Todavía no hay precios.</p> : (
          <ul className="divide-y divide-line">
            {history.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                <span>Desde el {formatDate(r.from)}{r.to ? ` hasta el ${formatDate(r.to)}` : ' en adelante'}</span>
                <b className="tabular-nums">{money(r.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="¿Cambiar el precio?" footer={<><Button variant="secondary" onClick={() => setConfirm(false)}>Cancelar</Button><Button disabled={busy} onClick={save}>{busy ? 'Guardando…' : 'Sí, cambiar'}</Button></>}>
        <p>Desde el <b>{formatDate(from)}</b>, cada comida costará <b>{valid ? money(cents) : ''}</b>.</p>
        {data.affected > 0 && <p className="mt-2">Hay <b>{data.affected.toLocaleString('es-PE')}</b> comidas ya marcadas desde ese día: se recalculan con el nuevo precio, salvo las de periodos ya liquidados.</p>}
        <p className="mt-2 text-sm text-muted">Puedes volver a cambiarlo cuando quieras.</p>
      </Modal>
    </div>
  )
}
