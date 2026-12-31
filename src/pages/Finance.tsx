import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronDown, Download, Lock, Plus, Printer, Unlock } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUser } from '../auth'
import { useAnchor, usePeriod } from '../components/PeriodPicker'
import { Badge, Button, Card, DataTable, Field, Input, Modal, Money, PageHeader, Select, Stat, useToast, Loading } from '../components/ui'
import { db, type PayerType, type Payment, type Settlement, type SettlementTotals } from '../db/schema'
import { formatDate, formatDateTime, today } from '../lib/dates'
import { approveSettlement, can, debtByCampaign, computeSettlement, registerPayment, reopenSettlement, voidPayment } from '../lib/engine'
import { downloadFile, fullName, sectorFilter, toCSV, useLookups, useSectorId, type Lookups } from '../lib/hooks'
import { money, parseMoney } from '../lib/money'

export const METHODS = ['Efectivo', 'Transferencia', 'Depósito', 'Yape', 'BCP', 'Plin', 'Descuento por planilla', 'Otro']

export const TYPE_LABEL: Record<string, string> = { empresa: 'Minera', grupo: 'Contrata', trabajador: 'Persona' }

export function accountName(L: Lookups, type: PayerType | 'todo', id?: string | null) {
  if (type === 'todo') return 'Todo el comedor'
  if (type === 'trabajador') return fullName(L.worker(id))
  if (type === 'grupo') return L.companies.length > 1 ? `${L.group(id)?.name ?? '—'} (${L.company(L.group(id)?.companyId)?.name ?? ''})` : (L.group(id)?.name ?? '—')
  return L.company(id)?.name ?? '—'
}

function AccountSelect({ L, type, id, onChange, allowAll }: { L: Lookups; type: string; id: string; onChange: (type: string, id: string) => void; allowAll?: boolean }) {
  return (
    <>
      <Field label="Tipo de cuenta">
        <Select value={type} onChange={(e) => onChange(e.target.value, '')}>
          {allowAll && <option value="todo">Todo el comedor</option>}
          <option value="empresa">Empresa</option>
          <option value="grupo">Contrata o grupo</option>
          <option value="trabajador">Trabajador</option>
        </Select>
      </Field>
      {type !== 'todo' && (
        <Field label="Cuenta">
          <Select value={id} onChange={(e) => onChange(type, e.target.value)}>
            <option value="">Selecciona…</option>
            {type === 'empresa' && L.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {type === 'grupo' && L.groups.map((g) => <option key={g.id} value={g.id}>{accountName(L, 'grupo', g.id)}</option>)}
            {type === 'trabajador' && L.workers.map((w) => <option key={w.id} value={w.id}>{fullName(w)} · {w.docNumber}{w.status !== 'activo' ? ` (${w.status})` : ''}</option>)}
          </Select>
        </Field>
      )}
    </>
  )
}

/* ------------------------------------------------ Pagos */

export function Payments() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const { period, picker } = usePeriod('mes')
  const sector = useSectorId()
  const payments = useLiveQuery(async () => { const sf = await sectorFilter(sector); return (await db.payments.where('date').between(period.from, period.to, true, true).reverse().sortBy('date')).filter(sf.pay) }, [period.from, period.to, sector])
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ accountType: 'empresa', accountId: '', amount: '', method: 'Efectivo', reference: '', paidBy: '', date: today(), note: '' })
  const [voiding, setVoiding] = useState<{ p: Payment; reason: string } | null>(null)
  if (!L || !payments) return <Loading />
  const save = async () => {
    try {
      const amount = parseMoney(f.amount)
      if (!f.accountId) throw new Error('Selecciona la cuenta a la que se abona.')
      if (Number.isNaN(amount)) throw new Error('Importe no válido. Usa el formato 150.00')
      await registerPayment(db, user, { ...f, amount, accountType: f.accountType as PayerType })
      toast.ok(`Pago de ${money(amount)} registrado.`)
      setOpen(false)
      setF({ ...f, amount: '', reference: '', note: '' })
    } catch (e) {
      toast.error(e)
    }
  }
  const live = payments.filter((p) => p.status === 'vigente')
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Pagos" subtitle="Abonos recibidos de trabajadores, grupos y empresas." actions={can(user, 'pagos') && <Button onClick={() => setOpen(true)}><Plus size={16} /> Registrar pago</Button>} />
      {picker}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Pagos del periodo" value={<Money value={live.reduce((s, p) => s + p.amount, 0)} />} tone="ok" sub={`${live.length} pagos`} />
      </div>
      <Card>
        <DataTable
          rows={payments}
          rowKey={(p) => p.id}
          empty="Sin pagos en el periodo."
          columns={[
            { key: 'd', header: 'Fecha', primary: true, render: (p) => formatDate(p.date) },
            { key: 'c', header: 'Cuenta', render: (p) => `${TYPE_LABEL[p.accountType]}: ${accountName(L, p.accountType, p.accountId)}` },
            { key: 'b', header: 'Pagó', render: (p) => p.paidBy },
            { key: 'm', header: 'Medio', render: (p) => p.method },
            { key: 'r', header: 'N.º operación', wideOnly: true, render: (p) => p.reference?.split('#')[0] ?? '—' },
            { key: 'u', header: 'Registrado', wideOnly: true, render: (p) => formatDateTime(p.createdAt) },
            { key: 's', header: 'Estado', render: (p) => (p.status === 'anulado' ? <Badge tone="bad">anulado</Badge> : <Badge tone="ok">vigente</Badge>) },
            { key: 'a', header: 'Importe', align: 'right', primary: true, render: (p) => <Money value={p.amount} /> },
            ...(can(user, 'pagos') ? [{ key: 'x', header: '', render: (p: Payment) => p.status === 'vigente' && <button className="text-xs font-medium text-bad hover:underline" onClick={() => setVoiding({ p, reason: '' })}>Anular</button> }] : []),
          ]}
        />
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="Registrar pago" footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancelar</Button><Button variant="success" onClick={save}>Registrar pago</Button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <AccountSelect L={L} type={f.accountType} id={f.accountId} onChange={(t, i) => setF({ ...f, accountType: t, accountId: i })} />
          <Field label="Importe (S/)"><Input inputMode="decimal" placeholder="0.00" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Fecha del pago"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Medio de pago">
            <Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map((m) => <option key={m}>{m}</option>)}</Select>
          </Field>
          <Field label="N.º de operación o comprobante" hint="Evita registrar dos veces el mismo pago."><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label="¿Quién realizó el pago?" hint="Puede ser un tercero." className="sm:col-span-2"><Input value={f.paidBy} onChange={(e) => setF({ ...f, paidBy: e.target.value })} /></Field>
          <Field label="Nota (opcional)" className="sm:col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        </div>
      </Modal>
      <Modal
        open={!!voiding}
        onClose={() => setVoiding(null)}
        title="Anular pago"
        footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>Cancelar</Button><Button variant="danger" disabled={!voiding?.reason.trim()} onClick={() => voiding && voidPayment(db, user, voiding.p.id, voiding.reason).then(() => { toast.ok('Pago anulado.'); setVoiding(null) }, toast.error)}>Anular pago</Button></>}
      >
        <p className="text-sm">El pago de {voiding && money(voiding.p.amount)} quedará como anulado (no se borra) y el saldo de la cuenta volverá a subir.</p>
        <Field label="Motivo" className="mt-3"><Input autoFocus value={voiding?.reason ?? ''} onChange={(e) => voiding && setVoiding({ ...voiding, reason: e.target.value })} /></Field>
      </Modal>
    </div>
  )
}

/* ------------------------------------------------ Cuentas pendientes */

export function Pending() {
  const L = useLookups()
  const nav = useNavigate()
  const sector = useSectorId()
  const anchor = useAnchor()
  const data = useLiveQuery(async () => {
    const sf = await sectorFilter(sector)
    const charges = (await db.charges.toArray()).filter((c) => c.status === 'vigente' && sf.charge(c))
    const pays = (await db.payments.toArray()).filter((p) => p.status === 'vigente' && sf.pay(p))
    return debtByCampaign(charges, pays, anchor)
  }, [sector, anchor])
  const [type, setType] = useState('')
  if (!L || !data) return <Loading />
  const accounts = data.filter((r) => (!type || r.type === type) && r.balance !== 0)
  // campañas con deuda, la más reciente primero; cada una con sus cuentas
  const camps = new Map<string, { from: string; to: string; rows: { type: PayerType; id: string; charged: number; paid: number; balance: number }[] }>()
  for (const a of accounts)
    for (const c of a.campaigns) {
      if (c.balance === 0) continue
      const e = camps.get(c.from) ?? { from: c.from, to: c.to, rows: [] }
      e.rows.push({ type: a.type, id: a.id, charged: c.charged, paid: c.paid, balance: c.balance })
      camps.set(c.from, e)
    }
  const list = [...camps.values()].sort((x, y) => y.from.localeCompare(x.from))
  for (const c of list) c.rows.sort((x, y) => y.balance - x.balance)
  const total = accounts.filter((r) => r.balance > 0).reduce((s, r) => s + r.balance, 0)
  const credit = -accounts.filter((r) => r.balance < 0).reduce((s, r) => s + r.balance, 0)
  const go = (r: { type: PayerType; id: string }) => nav(r.type === 'trabajador' ? `/trabajadores/${r.id}` : r.type === 'grupo' ? `/grupos/${r.id}` : `/empresas/${r.id}`)
  const range = (c: { from: string; to: string }) => `${formatDate(c.from)} al ${formatDate(c.to)}`
  const exportCSV = () =>
    downloadFile(
      `cuentas-pendientes-${today()}.csv`,
      toCSV([['Campaña desde', 'Campaña hasta', 'Tipo', 'Cuenta', 'Cargado', 'Pagado', 'Debe'], ...list.flatMap((c) => c.rows.map((r) => [c.from, c.to, TYPE_LABEL[r.type], accountName(L, r.type, r.id), (r.charged / 100).toFixed(2), (r.paid / 100).toFixed(2), (r.balance / 100).toFixed(2)]))]),
    )
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Cuentas pendientes" subtitle="Lo que falta cobrar, separado por campaña de 14 días." actions={<Button variant="secondary" onClick={exportCSV}><Download size={16} /> Exportar</Button>} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total por cobrar" value={<Money value={total} />} tone={total > 0 ? 'bad' : 'ok'} />
        <Stat label="Campañas con deuda" value={list.filter((c) => c.rows.some((r) => r.balance > 0)).length} />
        <Stat label="Cuentas con deuda" value={accounts.filter((r) => r.balance > 0).length} />
        <Stat label="Saldos a favor" value={<Money value={credit} />} tone="ok" sub="Anticipos o pagos de más" />
      </div>
      <Select className="sm:w-60" value={type} onChange={(e) => setType(e.target.value)} aria-label="Tipo">
        <option value="">Todas las cuentas</option>
        <option value="empresa">Minera</option>
        <option value="grupo">Contratas</option>
        <option value="trabajador">Personas</option>
      </Select>
      {list.length === 0 && <Card><p className="text-sm text-muted">No hay cuentas pendientes.</p></Card>}
      {list.map((c, i) => {
        const owe = c.rows.filter((r) => r.balance > 0).reduce((s, r) => s + r.balance, 0)
        return (
          <details key={c.from} open={i === 0} className="elev group rounded-2xl bg-surface">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 p-4">
              <span className="min-w-0">
                <span className="block text-xs font-semibold uppercase tracking-wider text-muted">Campaña</span>
                <span className="block text-base font-bold tnum sm:text-lg">{range(c)}</span>
                <span className="block text-xs text-muted">{c.rows.filter((r) => r.balance > 0).length} cuentas con deuda</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-right">
                  <span className="block text-xs text-muted">Debe</span>
                  <span className="block text-lg font-bold"><Money value={owe} tone="debt" /></span>
                </span>
                <ChevronDown size={20} className="text-muted transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <div className="border-t border-line p-3">
              <DataTable
                rows={c.rows}
                rowKey={(r) => `${r.type}:${r.id}`}
                onRowClick={go}
                empty="Sin deuda en esta campaña."
                columns={[
                  { key: 'n', header: 'Cuenta', primary: true, render: (r) => <span className="font-medium">{accountName(L, r.type, r.id)}</span> },
                  { key: 't', header: 'Tipo', render: (r) => <Badge>{TYPE_LABEL[r.type]}</Badge> },
                  { key: 'c', header: 'Cargado', align: 'right', render: (r) => <Money value={r.charged} /> },
                  { key: 'p', header: 'Pagado', align: 'right', render: (r) => <Money value={r.paid} /> },
                  { key: 'b', header: 'Debe', align: 'right', primary: true, render: (r) => (r.balance < 0 ? <span className="text-ok">A favor <Money value={-r.balance} /></span> : <Money value={r.balance} tone="debt" />) },
                ]}
              />
            </div>
          </details>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------ Liquidaciones */

function TotalsTable({ L, t }: { L: Lookups; t: SettlementTotals }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-left text-xs uppercase text-muted"><th className="py-2">Comida</th><th className="py-2 text-right">Cantidad</th><th className="py-2 text-right">Importe</th></tr>
      </thead>
      <tbody>
        {L.meals.map((m) => (
          <tr key={m.id} className="border-b border-line/60"><td className="py-2">{m.name}</td><td className="num py-2 text-right">{t.byMeal[m.id]?.qty ?? 0}</td><td className="num py-2 text-right">{money(t.byMeal[m.id]?.amount ?? 0)}</td></tr>
        ))}
      </tbody>
      <tfoot className="font-semibold">
        <tr><td className="py-2">Total consumido</td><td className="num py-2 text-right">{t.qty}</td><td className="num py-2 text-right">{money(t.consumed)}</td></tr>
        <tr><td className="py-1" colSpan={2}>Cargado a la cuenta en el periodo</td><td className="num py-1 text-right">{money(t.charged)}</td></tr>
        <tr><td className="py-1 text-ok" colSpan={2}>Pagos del periodo</td><td className="num py-1 text-right text-ok">{money(t.paid)}</td></tr>
        <tr><td className="py-1 text-bad" colSpan={2}>Saldo pendiente acumulado</td><td className="num py-1 text-right text-bad">{money(t.balance)}</td></tr>
      </tfoot>
    </table>
  )
}

export function Settlements() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const { period, picker } = usePeriod()
  const [scope, setScope] = useState({ type: 'empresa', id: '' })
  const [reopen, setReopen] = useState<{ s: Settlement; reason: string } | null>(null)
  const [view, setView] = useState<Settlement | null>(null)
  const ready = scope.type === 'todo' || !!scope.id
  const preview = useLiveQuery(async () => (ready ? computeSettlement(db, scope.type as Settlement['scopeType'], scope.type === 'todo' ? null : scope.id, period.from, period.to) : null), [scope.type, scope.id, period.from, period.to, ready])
  const prev = useLiveQuery(async () => {
    if (!ready) return null
    const days = (new Date(period.to).getTime() - new Date(period.from).getTime()) / 86_400_000 + 1
    const to = new Date(new Date(period.from).getTime() - 86_400_000).toISOString().slice(0, 10)
    const from = new Date(new Date(to).getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
    return { from, to, totals: await computeSettlement(db, scope.type as Settlement['scopeType'], scope.type === 'todo' ? null : scope.id, from, to) }
  }, [scope.type, scope.id, period.from, period.to, ready])
  const sector = useSectorId()
  const list = useLiveQuery(async () => { const sf = await sectorFilter(sector); return (await db.settlements.orderBy('number').reverse().toArray()).filter(sf.settlement) }, [sector])
  const name = useMemo(() => (L ? accountName(L, scope.type as PayerType | 'todo', scope.id) : ''), [L, scope])
  if (!L || !list) return <Loading />

  const approve = async () => {
    try {
      const s = await approveSettlement(db, user, { scopeType: scope.type as Settlement['scopeType'], scopeId: scope.type === 'todo' ? null : scope.id, from: period.from, to: period.to })
      toast.ok(`Liquidación N.º ${s.number} aprobada. El periodo quedó cerrado.`)
      setView(s)
    } catch (e) {
      toast.error(e)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Liquidaciones y cierres" subtitle="1) Elige el periodo · 2) Elige empresa, grupo o trabajador · 3) Revisa y aprueba." />
      <Card title="Nueva liquidación">
        <div className="flex flex-col gap-3">
          {picker}
          <div className="grid gap-3 sm:grid-cols-2 lg:w-2/3">
            <AccountSelect L={L} allowAll type={scope.type} id={scope.id} onChange={(type, id) => setScope({ type, id })} />
          </div>
          {preview && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-line p-3">
                <div className="mb-2 font-semibold">{name} · {period.label}</div>
                <TotalsTable L={L} t={preview} />
              </div>
              {prev && (
                <div className="rounded-lg border border-line p-3">
                  <div className="mb-2 font-semibold text-muted">Periodo anterior equivalente ({formatDate(prev.from)} – {formatDate(prev.to)})</div>
                  <TotalsTable L={L} t={prev.totals} />
                  <p className="mt-2 text-sm">Diferencia de consumo: <b className="num">{money(preview.consumed - prev.totals.consumed)}</b></p>
                </div>
              )}
            </div>
          )}
          {can(user, 'liquidar') && (
            <div>
              <Button disabled={!ready || !preview?.qty} onClick={approve}><Lock size={16} /> Aprobar y cerrar periodo</Button>
              <p className="mt-1 text-xs text-muted">Al aprobar, no se podrán registrar ni anular consumos de este alcance en este periodo, salvo reapertura autorizada.</p>
            </div>
          )}
        </div>
      </Card>
      <Card title="Liquidaciones aprobadas">
        <DataTable
          rows={list}
          rowKey={(s) => s.id}
          onRowClick={setView}
          empty="Aún no hay liquidaciones."
          columns={[
            { key: 'n', header: 'N.º', primary: true, render: (s) => `#${s.number}` },
            { key: 'c', header: 'Cuenta', render: (s) => accountName(L, s.scopeType, s.scopeId) },
            { key: 'p', header: 'Periodo', render: (s) => `${formatDate(s.from)} – ${formatDate(s.to)}` },
            { key: 'q', header: 'Servicios', align: 'right', wideOnly: true, render: (s) => s.totals.qty },
            { key: 't', header: 'Consumido', align: 'right', render: (s) => <Money value={s.totals.consumed} /> },
            { key: 'b', header: 'Saldo al cierre', align: 'right', render: (s) => <Money value={s.totals.balance} tone="debt" /> },
            { key: 's', header: 'Estado', render: (s) => <Badge tone={s.status === 'aprobada' ? 'ok' : 'warn'}>{s.status === 'aprobada' ? 'cerrada' : 'reabierta'}</Badge> },
            ...(can(user, 'reabrir') ? [{ key: 'x', header: '', render: (s: Settlement) => s.status === 'aprobada' && <button className="text-xs font-medium text-warn hover:underline" onClick={(e) => { e.stopPropagation(); setReopen({ s, reason: '' }) }}>Reabrir</button> }] : []),
          ]}
        />
      </Card>
      <Modal open={!!view} onClose={() => setView(null)} title={view ? `Liquidación N.º ${view.number}` : ''} wide footer={<Button variant="secondary" onClick={() => window.print()}><Printer size={16} /> Imprimir / PDF</Button>}>
        {view && (
          <div className="print-area">
            <div className="mb-3 text-sm">
              <div className="text-lg font-semibold">{accountName(L, view.scopeType, view.scopeId)}</div>
              <div>Periodo: {formatDate(view.from)} – {formatDate(view.to)}</div>
              <div>Aprobada: {formatDateTime(view.createdAt)} · Estado: {view.status}{view.reopenReason && ` (motivo: ${view.reopenReason})`}</div>
            </div>
            <TotalsTable L={L} t={view.totals} />
          </div>
        )}
      </Modal>
      <Modal open={!!reopen} onClose={() => setReopen(null)} title="Reabrir liquidación" footer={<><Button variant="secondary" onClick={() => setReopen(null)}>Cancelar</Button><Button variant="danger" disabled={!reopen?.reason.trim()} onClick={() => reopen && reopenSettlement(db, user, reopen.s.id, reopen.reason).then(() => { toast.ok('Liquidación reabierta. Quedó registrado en auditoría.'); setReopen(null) }, toast.error)}><Unlock size={16} /> Reabrir</Button></>}>
        <p className="text-sm">Se permitirá modificar consumos del periodo. La liquidación original se conserva como “reabierta” y el motivo queda registrado.</p>
        <Field label="Motivo de la reapertura" className="mt-3"><Input autoFocus value={reopen?.reason ?? ''} onChange={(e) => reopen && setReopen({ ...reopen, reason: e.target.value })} /></Field>
      </Modal>
    </div>
  )
}
