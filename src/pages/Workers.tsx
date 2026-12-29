import { useLiveQuery } from 'dexie-react-hooks'
import { Download, Plus, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUser } from '../auth'
import { Badge, Button, Card, DataTable, Field, Input, Modal, Money, PageHeader, Select, useToast } from '../components/ui'
import { db, type Worker } from '../db/schema'
import { addDays, formatDate, today } from '../lib/dates'
import { can, createWorker, setPayerRule } from '../lib/engine'
import { PAYER_OPTIONS } from '../components/PayerChoice'
import { useSector } from '../components/Sector'
import { downloadFile, fullName, toCSV, useLookups, type Lookups } from '../lib/hooks'

export const STATUS_TONE = { activo: 'ok', retirado: 'bad', inactivo: 'neutral' } as const

export function CompanyGroupFields({ L, companyId, groupId, area, onChange }: { L: Lookups; companyId: string; groupId: string; area?: string; onChange: (v: { companyId: string; groupId: string; area?: string }) => void }) {
  return (
    <>
      <Field label="Sector">
        <Select required value={companyId} onChange={(e) => onChange({ companyId: e.target.value, groupId: '', area })}>
          <option value="">Selecciona…</option>
          {L.companies.filter((c) => c.active).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Grupo">
        <Select required value={groupId} onChange={(e) => onChange({ companyId, groupId: e.target.value, area })} disabled={!companyId}>
          <option value="">Selecciona…</option>
          {L.groups.filter((g) => g.companyId === companyId && g.active).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Área (opcional)">
        <Input value={area ?? ''} onChange={(e) => onChange({ companyId, groupId, area: e.target.value })} />
      </Field>
    </>
  )
}

function NewWorkerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const nav = useNavigate()
  const [f, setF] = useState({ docNumber: '', firstNames: '', lastNames: '', companyId: '', groupId: '', area: '', startDate: today() })
  const [payer, setPayer] = useState('auto')
  const [saving, setSaving] = useState(false)
  const [sector] = useSector(L)
  if (!L) return null
  // el sector viene puesto con el que está abierto; si se cambia de sector, lo elegido antes ya no vale
  const place = L.companies.some((c) => c.active && c.id === f.companyId) ? { companyId: f.companyId, groupId: f.groupId } : { companyId: sector, groupId: '' }
  const save = async () => {
    // sin DNI nada más impide que un doble toque cree a la persona dos veces
    if (saving) return
    setSaving(true)
    try {
      const w = await createWorker(db, user, { ...f, ...place })
      if (payer !== 'auto') await setPayerRule(db, user, { scope: 'trabajador', scopeId: w.id, mode: payer as 'empresa', from: '2000-01-01' })
      toast.ok('Trabajador registrado.')
      onClose()
      setF({ ...f, docNumber: '', firstNames: '', lastNames: '' })
      nav(`/trabajadores/${w.id}`)
    } catch (e) {
      toast.error(e)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="Nuevo trabajador" footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save} disabled={saving}>Guardar</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="DNI o código (opcional)" hint="Si no lo tienes, déjalo vacío. Se puede poner después en “Editar”." className="sm:col-span-2">
          <Input autoFocus value={f.docNumber} onChange={(e) => setF({ ...f, docNumber: e.target.value })} inputMode="text" />
        </Field>
        <Field label="Nombres">
          <Input value={f.firstNames} onChange={(e) => setF({ ...f, firstNames: e.target.value })} />
        </Field>
        <Field label="Apellidos (opcional)">
          <Input value={f.lastNames} onChange={(e) => setF({ ...f, lastNames: e.target.value })} />
        </Field>
        <CompanyGroupFields L={L} {...place} area={f.area} onChange={(v) => setF({ ...f, ...v, area: v.area ?? '' })} />
        <Field label="Fecha de ingreso">
          <Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} />
        </Field>
        <Field label="¿Quién paga su comida?">
          <Select value={payer} onChange={(e) => setPayer(e.target.value)}>
            <option value="auto">Como su grupo</option>
            {PAYER_OPTIONS.map((o) => <option key={o.mode} value={o.mode}>{o.title} ({o.hint.toLowerCase()})</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  )
}

export function Workers() {
  const L = useLookups()
  const user = useUser()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('activo')
  const [companyId, setCompanyId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [special, setSpecial] = useState('')
  const [open, setOpen] = useState(false)

  const balances = useLiveQuery(async () => {
    const m = new Map<string, number>()
    for (const c of await db.charges.toArray()) if (c.status === 'vigente' && c.payerType === 'trabajador') m.set(c.payerId, (m.get(c.payerId) ?? 0) + c.amount)
    for (const p of await db.payments.toArray()) if (p.status === 'vigente' && p.accountType === 'trabajador') m.set(p.accountId, (m.get(p.accountId) ?? 0) - p.amount)
    const assignments = await db.assignments.toArray()
    const periods = await db.servicePeriods.toArray()
    return { m, assignments, periods }
  })

  const rows = useMemo(() => {
    if (!L || !balances) return []
    const s = q.trim().toLowerCase()
    const since = addDays(today(), -30)
    return L.workers.filter((w) => {
      if (w.kind === 'extras') return false
      const a = L.current.get(w.id)
      if (status && w.status !== status) return false
      if (companyId && a?.companyId !== companyId) return false
      if (groupId && a?.groupId !== groupId) return false
      if (special === 'deuda' && !((balances.m.get(w.id) ?? 0) > 0)) return false
      if (special === 'nuevos' && !balances.periods.some((p) => p.workerId === w.id && p.start >= since)) return false
      if (special === 'trasladados') {
        const list = balances.assignments.filter((x) => x.workerId === w.id).sort((x, y) => x.from.localeCompare(y.from))
        if (!list.some((x, i) => i > 0 && list[i - 1].to && addDays(list[i - 1].to!, 1) === x.from)) return false
      }
      if (s && !`${w.docNumber} ${w.firstNames} ${w.lastNames}`.toLowerCase().includes(s)) return false
      return true
    })
  }, [L, balances, q, status, companyId, groupId, special])

  if (!L || !balances) return null

  const exportCSV = () =>
    downloadFile(
      `trabajadores-${today()}.csv`,
      toCSV([
        ['DNI/Código', 'Apellidos', 'Nombres', 'Empresa', 'Grupo', 'Área', 'Estado', 'Desde', 'Saldo pendiente (S/)'],
        ...rows.map((w) => {
          const a = L.current.get(w.id)
          return [w.docNumber, w.lastNames, w.firstNames, L.company(a?.companyId)?.name ?? '', L.group(a?.groupId)?.name ?? '', a?.area ?? '', w.status, a?.from ?? '', ((balances.m.get(w.id) ?? 0) / 100).toFixed(2)]
        }),
      ]),
    )

  return (
    <div>
      <PageHeader
        title="Trabajadores"
        subtitle={`${rows.length} de ${L.workers.length} trabajadores`}
        actions={
          <>
            <Button variant="secondary" onClick={exportCSV}>
              <Download size={16} /> Exportar
            </Button>
            {can(user, 'gestionarPersonal') && (
              <Button onClick={() => setOpen(true)}>
                <Plus size={16} /> Nuevo trabajador
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative sm:col-span-2 lg:col-span-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input className="pl-9" placeholder="Buscar nombre o DNI" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado">
            <option value="activo">Activos</option>
            <option value="retirado">Retirados</option>
            <option value="">Todos los estados</option>
          </Select>
          {L.companies.length > 1 && (
            <Select value={companyId} onChange={(e) => { setCompanyId(e.target.value); setGroupId('') }} aria-label="Sector">
            <option value="">Todos los sectores</option>
            {L.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          )}
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label="Grupo">
            <option value="">Todos los grupos</option>
            {L.groups.filter((g) => !companyId || g.companyId === companyId).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
          <Select value={special} onChange={(e) => setSpecial(e.target.value)} aria-label="Filtro">
            <option value="">Sin filtro adicional</option>
            <option value="deuda">Con deuda pendiente</option>
            <option value="nuevos">Nuevos ingresos (30 días)</option>
            <option value="trasladados">Trasladados</option>
          </Select>
        </div>
        <DataTable<Worker>
          rows={rows}
          rowKey={(w) => w.id}
          onRowClick={(w) => nav(`/trabajadores/${w.id}`)}
          empty="No hay trabajadores con estos filtros."
          columns={[
            { key: 'n', header: 'Trabajador', primary: true, render: (w) => <span className="font-medium">{fullName(w)}</span> },
            { key: 'd', header: 'DNI / código', render: (w) => w.docNumber },
            { key: 'c', header: 'Sector', render: (w) => L.company(L.current.get(w.id)?.companyId)?.name },
            { key: 'g', header: 'Grupo', render: (w) => L.group(L.current.get(w.id)?.groupId)?.name },
            { key: 'f', header: 'Desde', wideOnly: true, render: (w) => formatDate(L.current.get(w.id)?.from) },
            { key: 's', header: 'Estado', render: (w) => <Badge tone={STATUS_TONE[w.status]}>{w.status}</Badge> },
            { key: 'b', header: 'Saldo propio', align: 'right', render: (w) => <Money value={balances.m.get(w.id) ?? 0} tone="debt" /> },
          ]}
        />
      </Card>
      <NewWorkerModal open={open} onClose={() => setOpen(false)} />
    </div>
  )
}
