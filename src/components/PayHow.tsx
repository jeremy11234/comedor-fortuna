import { useLiveQuery } from 'dexie-react-hooks'
import { Banknote, Landmark, Smartphone, Split } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { db } from '../db/schema'
import { COBRO_METHODS, pendingCobros, type CobroHow, type CobroKey, type CobroMethod } from '../lib/engine'
import { centsToInput, money, parseMoney } from '../lib/money'
import { Button, Input, Loading, Modal, cx } from './ui'

export const METHOD_ICON: Record<CobroMethod, ReactNode> = {
  Efectivo: <Banknote size={20} className="shrink-0 text-ok" />,
  Yape: <Smartphone size={20} className="shrink-0 text-info" />,
  BCP: <Landmark size={20} className="shrink-0 text-warn" />,
}
const LABEL: Record<CobroMethod, string> = { Efectivo: 'Todo en efectivo', Yape: 'Todo en Yape', BCP: 'Todo en BCP' }

/** Pregunta con qué se pagó: todo en un medio, o una parte en cada uno. */
export function PayHow({ title, detail, keys, busy, onPay, onClose }: { title: string; detail: string; keys: CobroKey[]; busy: boolean; onPay: (how: CobroHow) => void; onClose: () => void }) {
  const total = useLiveQuery(() => pendingCobros(db, keys), [JSON.stringify(keys)])
  const [split, setSplit] = useState(false)
  const [text, setText] = useState<Record<CobroMethod, string>>({ Efectivo: '', Yape: '', BCP: '' })
  if (total === undefined) return <Modal open onClose={onClose} title={title}><Loading /></Modal>

  const amounts = COBRO_METHODS.map((m) => [m, text[m].trim() ? parseMoney(text[m]) : 0] as const)
  const bad = amounts.some(([, v]) => Number.isNaN(v))
  const left = total - amounts.reduce((t, [, v]) => t + (v || 0), 0)
  const ready = total > 0 && !bad && left === 0
  const message = bad ? 'Escribe los montos así: 20.50' : left > 0 ? `Falta repartir ${money(left)}` : left < 0 ? `Te pasaste por ${money(-left)}` : 'Los montos están completos'
  const confirm = () => ready && onPay(Object.fromEntries(amounts.filter(([, v]) => v > 0)))

  const option = (label: string, icon: ReactNode, onClick: () => void, on?: boolean) => (
    <button key={label} type="button" disabled={busy || total <= 0} aria-pressed={on} onClick={onClick} className={cx('flex min-h-14 items-center gap-3 rounded-lg border-2 px-4 text-left text-base font-semibold disabled:opacity-50', on ? 'border-primary bg-primary/10' : 'border-line bg-surface hover:border-primary/50')}>{icon}{label}</button>
  )
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>{split && <Button variant="success" disabled={busy || !ready} onClick={confirm}>Guardar pago</Button>}</>}
    >
      <div className="text-sm text-muted">{detail}</div>
      <div className="num text-3xl font-semibold">{money(total)}</div>
      <p className="mb-2 mt-3 font-medium">¿Cómo pagó?</p>
      <div className="grid gap-2">
        {!split && COBRO_METHODS.map((m) => option(LABEL[m], METHOD_ICON[m], () => onPay(m)))}
        {option('Una parte en cada uno', <Split size={20} className="shrink-0 text-muted" />, () => setSplit(!split), split)}
      </div>
      {split && (
        <div className="mt-3 flex flex-col gap-2">
          {COBRO_METHODS.map((m) => (
            <div key={m} className="flex items-center gap-2">
              <label htmlFor={`pago-${m}`} className="flex w-24 shrink-0 items-center gap-2 text-sm font-medium">{METHOD_ICON[m]} {m}</label>
              <Input id={`pago-${m}`} inputMode="decimal" autoComplete="off" placeholder="0.00" value={text[m]} onChange={(e) => setText({ ...text, [m]: e.target.value })} className="num min-w-0" />
              <Button variant="secondary" className="shrink-0" disabled={bad || left <= 0} aria-label={`Poner el resto en ${m}`} onClick={() => setText({ ...text, [m]: centsToInput((parseMoney(text[m]) || 0) + left) })}>El resto</Button>
            </div>
          ))}
          <p role="status" className={cx('text-sm font-medium', bad || left < 0 ? 'text-bad' : left > 0 ? 'text-warn' : 'text-ok')}>{message}</p>
        </div>
      )}
    </Modal>
  )
}
