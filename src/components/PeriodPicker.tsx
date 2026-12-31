import { useLiveQuery } from 'dexie-react-hooks'
import { useKept } from '../lib/autoUpdate'
import { db } from '../db/schema'
import { useSectorId } from '../lib/hooks'
import { addDays, currentQuincena, DEFAULT_ANCHOR, sectorAnchor, formatDate, fortnight14, parseISO, today, toISODate, week, type Period } from '../lib/dates'
import type { ISODate } from '../db/schema'
import { Field, Input, Select } from './ui'

export type PeriodKind = 'dia' | 'semana' | 'c14' | 'quincena' | 'mes' | 'rango'

/** Inicio de las campañas de 14 días del sector elegido (cada sector tiene sus fechas). */
export function useAnchor(): string {
  const sector = useSectorId()
  return useLiveQuery(async () => {
    const [company, settings] = await Promise.all([db.companies.get(sector), db.settings.toArray()])
    return sectorAnchor(company, (k) => settings.find((x) => x.key === k)?.value)
  }, [sector]) ?? DEFAULT_ANCHOR
}

const LENGTH: Record<'semana' | 'c14' | 'quincena', number> = { semana: 7, c14: 14, quincena: 15 }

/** Un mes desde la fecha de inicio: del 05/11 al 04/12, o del 01/12 al 31/12. */
function monthFrom(start: ISODate): ISODate {
  const d = parseISO(start)
  const next = new Date(d.getFullYear(), d.getMonth() + 1, d.getDate())
  if (next.getDate() !== d.getDate()) next.setDate(0) // 31/01 → fin de febrero
  return addDays(toISODate(next), -1)
}
function monthBack(start: ISODate): ISODate {
  const d = parseISO(start)
  return toISODate(new Date(d.getFullYear(), d.getMonth() - 1, d.getDate()))
}

function defaultStart(kind: PeriodKind, anchor: string): ISODate {
  const t = today()
  if (kind === 'semana') return week(t).from
  if (kind === 'c14') return fortnight14(t, anchor).from
  if (kind === 'quincena') return currentQuincena(t).from
  if (kind === 'mes') return `${t.slice(0, 7)}-01`
  return t
}

function endOf(kind: PeriodKind, start: ISODate): ISODate {
  if (kind === 'dia') return start
  if (kind === 'mes') return monthFrom(start)
  return addDays(start, LENGTH[kind as keyof typeof LENGTH] - 1)
}

export function usePeriod(initial: PeriodKind = 'c14') {
  const anchor = useAnchor()
  const [kind, setKindRaw] = useKept<PeriodKind>('kind', initial)
  const [start, setStart] = useKept<ISODate | null>('start', null) // null = según el calendario normal
  const [from, setFrom] = useKept('from', () => currentQuincena(today()).from)
  const [to, setTo] = useKept('to', today)
  const s = start ?? defaultStart(kind, anchor)
  const period: Period = kind === 'rango' ? { from, to, label: `Del ${formatDate(from)} al ${formatDate(to)}` } : (() => {
    // sin fecha elegida, la quincena es la del calendario (1–15 o 16–fin de mes)
    const e = kind === 'quincena' && !start ? currentQuincena(today()).to : endOf(kind, s)
    return { from: s, to: e, label: kind === 'dia' ? formatDate(s) : `Del ${formatDate(s)} al ${formatDate(e)}` }
  })()
  const setKind = (k: PeriodKind) => {
    setKindRaw(k)
    setStart(null)
  }

  const picker = (
    <div className="no-print grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
      <Field label="Periodo">
        <Select value={kind} onChange={(e) => setKind(e.target.value as PeriodKind)} className="w-full sm:w-44">
          <option value="dia">Un día</option>
          <option value="semana">Semana (7 días)</option>
          <option value="c14">14 días</option>
          <option value="quincena">Quincena (15 días)</option>
          <option value="mes">Mes</option>
          <option value="rango">Elegir desde y hasta</option>
        </Select>
      </Field>
      {kind !== 'rango' ? (
        <Field label={kind === 'dia' ? 'Fecha' : 'Empieza el'}>
          <Input type="date" value={s} onChange={(e) => e.target.value && setStart(e.target.value)} className="w-full sm:w-44" />
        </Field>
      ) : (
        <>
          <Field label="Desde">
            <Input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="w-full sm:w-44" />
          </Field>
          <Field label="Hasta">
            <Input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} className="w-full sm:w-44" />
          </Field>
        </>
      )}
      {kind !== 'rango' && kind !== 'dia' && <span className="col-span-2 text-sm text-muted sm:pb-3">{period.label}</span>}
    </div>
  )
  /** Pasa al periodo anterior o siguiente del mismo largo. */
  const shift = (n: number) => {
    if (kind === 'rango') return
    if (kind === 'mes') setStart(n < 0 ? monthBack(s) : addDays(period.to, 1))
    else if (kind === 'dia') setStart(addDays(s, n))
    else setStart(addDays(s, n * LENGTH[kind]))
  }
  return { period, picker, kind, shift }
}
