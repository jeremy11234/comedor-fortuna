import { useLiveQuery } from 'dexie-react-hooks'
import { AlertTriangle, Utensils } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useUser } from '../auth'
import { BarList } from '../components/charts'
import { Badge, Button, Card, DataTable, Money, PageHeader, Stat, Loading } from '../components/ui'
import { db } from '../db/schema'
import { addDays, formatDateTime, fortnight14, month, parseISO, today } from '../lib/dates'
import { useAnchor, usePeriod } from '../components/PeriodPicker'
import { ChevronLeft, ChevronRight, Coffee, Moon, Soup } from 'lucide-react'
import { CLOUD_ENABLED } from '../lib/cloud'
import { can } from '../lib/engine'
import { fullName, sectorFilter, useLookups, useSectorId } from '../lib/hooks'

export function Dashboard() {
  const user = useUser()
  const L = useLookups()
  const nav = useNavigate()
  const t = today()
  const anchor = useAnchor()
  const q = fortnight14(t, anchor)
  const pq = fortnight14(addDays(q.from, -1), anchor)
  const d = parseISO(t)
  const m = month(d.getFullYear(), d.getMonth() + 1)

  const { period: cp, picker: cPicker, shift: cShift } = usePeriod('c14')
  const sector = useSectorId()
  const collect = useLiveQuery(async () => {
    const sf = await sectorFilter(sector)
    const ch = (await db.charges.where('date').between(cp.from, cp.to, true, true).toArray()).filter((c) => c.status === 'vigente' && sf.charge(c))
    const pays = (await db.payments.where('date').between(cp.from, cp.to, true, true).toArray()).filter((p) => p.status === 'vigente' && sf.pay(p))
    return { ch, pays }
  }, [cp.from, cp.to, sector])

  const data = useLiveQuery(async () => {
    const sf = await sectorFilter(sector)
    const cons = (await db.consumptions.where('date').between(pq.from, t, true, true).toArray()).filter((c) => c.status === 'vigente' && sf.cons(c))
    const monthCons = (await db.consumptions.where('date').between(m.from, m.to, true, true).toArray()).filter((c) => c.status === 'vigente' && sf.cons(c))
    const charges = (await db.charges.toArray()).filter((c) => c.status === 'vigente' && sf.charge(c))
    const payments = (await db.payments.toArray()).filter((p) => p.status === 'vigente' && sf.pay(p))
    const latest = (await db.consumptions.orderBy('date').reverse().limit(200).toArray()).filter(sf.cons)
    const payerRules = await db.payerRules.toArray()
    const lastBackup = (await db.settings.get('lastBackupAt'))?.value as string | undefined
    return { cons, monthCons, charges, payments, latest: latest.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8), payerRules, lastBackup }
  }, [pq.from, t, m.from, m.to, sector])

  if (!L || !data || !collect) return <Loading />
  // cuánto cobrar a cada responsable en el periodo elegido
  type Row = { key: string; name: string; kind: string; amount: number; paid: number; people: Set<string>; link: string }
  const rowsMap = new Map<string, Row>()
  for (const c of collect.ch) {
    const wg = c.payerType === 'trabajador' ? L.current.get(c.payerId)?.groupId : undefined
    const k = c.payerType === 'trabajador' ? `trabajador:${wg}` : `${c.payerType}:${c.payerId}`
    const r = rowsMap.get(k) ?? {
      key: k,
      name: c.payerType === 'trabajador' ? `${L.group(wg)?.name ?? 'Otros'} (cada uno paga lo suyo)` : c.payerType === 'grupo' ? `Contrata ${L.group(c.payerId)?.name ?? ''}` : L.company(c.payerId)?.name ?? '—',
      kind: c.payerType === 'trabajador' ? 'Personas' : c.payerType === 'grupo' ? 'Contrata' : 'Mina',
      amount: 0,
      paid: 0,
      people: new Set<string>(),
      link: c.payerType === 'trabajador' ? `/grupos/${wg}` : c.payerType === 'grupo' ? `/grupos/${c.payerId}` : `/empresas/${c.payerId}`,
    }
    r.amount += c.amount
    if (c.payerType === 'trabajador') r.people.add(c.payerId)
    rowsMap.set(k, r)
  }
  for (const p of collect.pays) {
    const k = p.accountType === 'trabajador' ? `trabajador:${L.current.get(p.accountId)?.groupId}` : `${p.accountType}:${p.accountId}`
    const r = rowsMap.get(k)
    if (r) r.paid += p.amount
  }
  const collectRows = [...rowsMap.values()].sort((a, b) => (a.kind === 'Mina' ? -1 : b.kind === 'Mina' ? 1 : b.amount - a.amount))
  const collectTotal = collectRows.reduce((s, r) => s + r.amount, 0)
  const sum = (xs: { total: number }[]) => xs.reduce((s, x) => s + x.total, 0)
  const todayCons = data.cons.filter((c) => c.date === t)
  const qCons = data.cons.filter((c) => c.date >= q.from && c.date <= q.to)
  const pqCons = data.cons.filter((c) => c.date >= pq.from && c.date <= pq.to)
  const totalCharged = data.charges.reduce((s, c) => s + c.amount, 0)
  const totalPaid = data.payments.reduce((s, p) => s + p.amount, 0)
  const monthPaid = data.payments.filter((p) => p.date >= m.from && p.date <= m.to).reduce((s, p) => s + p.amount, 0)
  const active = L.workers.filter((w) => w.status === 'activo').length
  const retired = L.workers.filter((w) => w.status === 'retirado').length

  const by = <K extends string>(xs: typeof qCons, key: (c: (typeof qCons)[number]) => K) => {
    const map = new Map<K, number>()
    for (const c of xs) map.set(key(c), (map.get(key(c)) ?? 0) + c.total)
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }
  const byGroup = by(qCons, (c) => c.groupId).slice(0, 6).map(([id, v]) => ({ label: L.group(id)?.name ?? '—', value: v }))
  const byMeal = L.meals.map((ml) => ({ label: ml.name, value: qCons.filter((c) => c.mealTypeId === ml.id).reduce((s, c) => s + c.total, 0) }))

  const alerts: string[] = []
  const withoutRule = L.companies.filter((c) => c.active && !data.payerRules.some((r) => r.active && r.scope === 'empresa' && r.scopeId === c.id) && !data.payerRules.some((r) => r.active && r.scope === 'general'))
  if (withoutRule.length) alerts.push(`${withoutRule.length} empresa(s) sin responsable de pago configurado: ${withoutRule.map((c) => c.name).join(', ')}. No se podrán registrar consumos de sus trabajadores.`)
  const days = data.lastBackup ? Math.floor((Date.now() - new Date(data.lastBackup).getTime()) / 86_400_000) : null
  // con la base en línea la copia diaria se hace sola (Configuración > Conexión)
  if (!CLOUD_ENABLED && data.cons.length && (days === null || days >= 1)) alerts.push(days === null ? 'Aún no se ha hecho ninguna copia de seguridad. Los datos solo están en este equipo.' : `La última copia de seguridad fue hace ${days} día(s).`)

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Resumen"
        subtitle={`Hoy ${t.split('-').reverse().join('/')} · Periodo actual: ${q.label.toLowerCase()}`}
        actions={
          can(user, 'registrarConsumo') && (
            <Link to="/">
              <Button size="lg">
                <Utensils size={18} /> Marcar comidas
              </Button>
            </Link>
          )
        }
      />
      {alerts.map((a) => (
        <div key={a} className="flex items-start gap-3 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm text-ink">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" />
          <span>{a}</span>
        </div>
      ))}
      <Card title="Hoy">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { id: 'desayuno', label: 'Desayunos', icon: <Coffee size={18} /> },
            { id: 'almuerzo', label: 'Almuerzos', icon: <Soup size={18} /> },
            { id: 'cena', label: 'Cenas', icon: <Moon size={18} /> },
          ].map((x) => (
            <div key={x.id} className="rounded-lg bg-bg p-3">
              <div className="flex items-center gap-1.5 text-sm text-muted">{x.icon}{x.label}</div>
              <div className="num mt-1 text-2xl font-semibold">{todayCons.filter((c) => c.mealTypeId === x.id).reduce((s, c) => s + c.qty, 0)}</div>
            </div>
          ))}
          <div className="rounded-lg bg-bg p-3">
            <div className="text-sm text-muted">Importe del día</div>
            <div className="mt-1 text-2xl font-semibold"><Money value={sum(todayCons)} /></div>
          </div>
        </div>
      </Card>
      <Card
        title="Cuánto cobrar en el periodo"
        actions={
          <div className="flex items-center gap-1">
            <Button size="sm" variant="secondary" aria-label="Periodo anterior" onClick={() => cShift(-1)}><ChevronLeft size={16} /></Button>
            <Button size="sm" variant="secondary" aria-label="Periodo siguiente" onClick={() => cShift(1)}><ChevronRight size={16} /></Button>
          </div>
        }
      >
        <div className="mb-3">{cPicker}</div>
        <DataTable
          rows={collectRows}
          rowKey={(r) => r.key}
          empty="No hay consumos en este periodo. Usa las flechas para ver el periodo anterior."
          onRowClick={(r) => nav(r.link)}
          columns={[
            { key: 'n', header: 'Quién paga', primary: true, render: (r) => <span className="font-medium">{r.name}{r.kind === 'Personas' && <span className="text-muted"> · {r.people.size} personas</span>}</span> },
            { key: 'k', header: 'Tipo', render: (r) => <Badge>{r.kind}</Badge> },
            { key: 'a', header: 'Consumido', align: 'right', render: (r) => <Money value={r.amount} /> },
            { key: 'p', header: 'Pagado', align: 'right', render: (r) => <Money value={r.paid} /> },
            { key: 's', header: 'Por cobrar', align: 'right', render: (r) => <Money value={r.amount - r.paid} tone="debt" /> },
          ]}
        />
        {collectRows.length > 0 && <div className="mt-3 flex justify-between border-t border-line pt-3 font-semibold"><span>Total del periodo</span><Money value={collectTotal} /></div>}
      </Card>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Consumo de hoy" value={<Money value={sum(todayCons)} />} sub={`${todayCons.reduce((s, c) => s + c.qty, 0)} servicios`} />
        <Stat label="Consumo del mes" value={<Money value={sum(data.monthCons)} />} sub={m.label} />
        <Stat label="Pagos del mes" value={<Money value={monthPaid} />} tone="ok" sub="Ingresos registrados" />
        <Stat label="Pendiente de cobro" value={<Money value={totalCharged - totalPaid} />} tone={totalCharged - totalPaid > 0 ? 'bad' : 'ok'} sub="Total de todas las cuentas" />
        <Stat label="Trabajadores activos" value={active} />
        <Stat label="Trabajadores retirados" value={retired} />
        <Stat label="Periodo actual (14 días)" value={<Money value={sum(qCons)} />} sub={q.label} />
        <Stat label="Periodo anterior" value={<Money value={sum(pqCons)} />} sub={pq.label} />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Card title="Consumo por responsable" className="lg:col-span-1">
          <BarList items={collectRows.map((r) => ({ label: r.name, value: r.amount }))} />
        </Card>
        <Card title="Consumo por grupo (top 6)">
          <BarList items={byGroup} />
        </Card>
        <Card title="Consumo por comida">
          <BarList items={byMeal} />
        </Card>
        <Card title="Comparación de periodos">
          <BarList
            items={[
              { label: pq.label, value: sum(pqCons), muted: true },
              { label: q.label + ' (en curso)', value: sum(qCons) },
            ]}
          />
        </Card>
        <Card title="Pagado frente a pendiente">
          <BarList
            items={[
              { label: 'Total cargado a cuentas', value: totalCharged, muted: true },
              { label: 'Pagado', value: totalPaid },
              { label: 'Pendiente', value: totalCharged - totalPaid },
            ]}
          />
        </Card>
        <Card title="Últimos registros" actions={<Link className="text-sm font-medium text-primary" to="/consumos">Ver todo</Link>}>
          <DataTable
            rows={data.latest}
            rowKey={(c) => c.id}
            empty="Aún no hay consumos registrados."
            columns={[
              { key: 'w', header: 'Trabajador', primary: true, render: (c) => fullName(L.worker(c.workerId)) },
              { key: 'm', header: 'Comida', render: (c) => (c.status === 'anulado' ? <Badge tone="bad">{L.meal(c.mealTypeId)?.name} anulado</Badge> : L.meal(c.mealTypeId)?.name) },
              { key: 't', header: 'Hora', render: (c) => formatDateTime(c.createdAt) },
            ]}
          />
        </Card>
      </div>
    </div>
  )
}
