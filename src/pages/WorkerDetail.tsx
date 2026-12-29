import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, ArrowRightLeft, LogOut, Pencil, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useUser } from '../auth'
import { AccountPanel } from '../components/AccountPanel'
import { usePeriod } from '../components/PeriodPicker'
import { PayerChoice } from '../components/PayerChoice'
import { Badge, Button, Card, DataTable, Field, Input, Modal, PageHeader, useToast } from '../components/ui'
import { db } from '../db/schema'
import { formatDate, formatDateTime, today } from '../lib/dates'
import { can, reactivateWorker, retireWorker, transferWorker, updateWorkerData } from '../lib/engine'
import { fullName, useLookups } from '../lib/hooks'
import { CompanyGroupFields, STATUS_TONE } from './Workers'

type Dialog = null | 'edit' | 'transfer' | 'retire' | 'reactivate'

export function WorkerDetail() {
  const { id = '' } = useParams()
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const { period, picker } = usePeriod()
  const [tab, setTab] = useState<'cuenta' | 'historial'>('cuenta')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const hist = useLiveQuery(async () => ({
    assignments: (await db.assignments.where('workerId').equals(id).toArray()).sort((a, b) => b.from.localeCompare(a.from)),
    periods: (await db.servicePeriods.where('workerId').equals(id).toArray()).sort((a, b) => b.start.localeCompare(a.start)),
    audit: (await db.audit.where('entityId').equals(id).toArray()).reverse(),
  }), [id])
  const w = L?.worker(id)
  if (!L || !hist) return null
  if (!w) return <p>Trabajador no encontrado.</p>
  const a = L.current.get(w.id)
  const manage = can(user, 'gestionarPersonal')

  const open = (d: Dialog) => {
    setForm(
      d === 'edit'
        ? { docNumber: w.docNumber, firstNames: w.firstNames, lastNames: w.lastNames }
        : d === 'retire'
          ? { date: today(), reason: '' }
          : { date: today(), companyId: a?.companyId ?? '', groupId: d === 'transfer' ? '' : (a?.groupId ?? ''), area: a?.area ?? '' },
    )
    setDialog(d)
  }

  async function submit() {
    try {
      if (dialog === 'edit') await updateWorkerData(db, user, w!.id, form)
      if (dialog === 'transfer') await transferWorker(db, user, w!.id, { date: form.date, companyId: form.companyId, groupId: form.groupId, area: form.area })
      if (dialog === 'retire') await retireWorker(db, user, w!.id, { date: form.date, reason: form.reason })
      if (dialog === 'reactivate') await reactivateWorker(db, user, w!.id, { date: form.date, companyId: form.companyId, groupId: form.groupId, area: form.area })
      toast.ok({ edit: 'Datos actualizados.', transfer: 'Traslado registrado.', retire: 'Retiro registrado. Su historial y saldo se conservan.', reactivate: 'Trabajador reactivado.' }[dialog!])
      setDialog(null)
    } catch (e) {
      toast.error(e)
    }
  }

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  return (
    <div className="flex flex-col gap-4">
      <Link to="/trabajadores" className="no-print inline-flex items-center gap-1 text-sm text-primary">
        <ArrowLeft size={16} /> Trabajadores
      </Link>
      <PageHeader
        title={fullName(w)}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[w.status]}>{w.status}</Badge>
            <span>DNI/código {w.docNumber}</span>·<span>{L.company(a?.companyId)?.name}</span>·<span>{L.group(a?.groupId)?.name}</span>
            {a?.area && <span>· {a.area}</span>}
          </span>
        }
        actions={
          manage && (
            <>
              <Button variant="secondary" onClick={() => open('edit')}>
                <Pencil size={16} /> Editar
              </Button>
              {w.status === 'activo' ? (
                <>
                  <Button variant="secondary" onClick={() => open('transfer')}>
                    <ArrowRightLeft size={16} /> Trasladar
                  </Button>
                  <Button variant="danger" onClick={() => open('retire')}>
                    <LogOut size={16} /> Registrar retiro
                  </Button>
                </>
              ) : (
                <Button variant="success" onClick={() => open('reactivate')}>
                  <RotateCcw size={16} /> Reactivar
                </Button>
              )}
            </>
          )
        }
      />
      <Card title="¿Quién paga su comida?">
        <PayerChoice scope="trabajador" id={w.id} groupId={a?.groupId} />
      </Card>
      <div className="no-print flex gap-2 border-b border-line">
        {(['cuenta', 'historial'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === t ? 'border-primary text-primary' : 'border-transparent text-muted'}`}>
            {t === 'cuenta' ? 'Estado de cuenta' : 'Historial'}
          </button>
        ))}
      </div>
      {tab === 'cuenta' ? (
        <>
          {picker}
          <AccountPanel type="trabajador" id={w.id} period={period} title={`${fullName(w)} (${w.docNumber})`} />
        </>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Periodos de servicio">
            <DataTable
              rows={hist.periods}
              rowKey={(p) => p.id}
              columns={[
                { key: 's', header: 'Ingreso', primary: true, render: (p) => formatDate(p.start) },
                { key: 'e', header: 'Retiro', render: (p) => (p.end ? formatDate(p.end) : <Badge tone="ok">vigente</Badge>) },
                { key: 'r', header: 'Motivo', render: (p) => p.reason ?? '—' },
              ]}
            />
          </Card>
          <Card title="Asignaciones (empresa y grupo)">
            <DataTable
              rows={hist.assignments}
              rowKey={(x) => x.id}
              columns={[
                { key: 'f', header: 'Desde', primary: true, render: (x) => formatDate(x.from) },
                { key: 't', header: 'Hasta', render: (x) => (x.to ? formatDate(x.to) : 'vigente') },
                { key: 'c', header: 'Empresa', render: (x) => L.company(x.companyId)?.name },
                { key: 'g', header: 'Grupo', render: (x) => L.group(x.groupId)?.name },
              ]}
            />
          </Card>
          <Card title="Registro de cambios" className="lg:col-span-2">
            <DataTable
              rows={hist.audit}
              rowKey={(x) => String(x.id)}
              columns={[
                { key: 'a', header: 'Fecha', primary: true, render: (x) => formatDateTime(x.at) },
                { key: 'c', header: 'Acción', render: (x) => x.action },
                { key: 'u', header: 'Usuario', render: (x) => x.userId.slice(0, 8) },
              ]}
            />
          </Card>
        </div>
      )}

      <Modal
        open={!!dialog}
        onClose={() => setDialog(null)}
        title={{ edit: 'Editar datos', transfer: 'Trasladar trabajador', retire: 'Registrar retiro', reactivate: 'Reactivar trabajador' }[dialog ?? 'edit']}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Cancelar
            </Button>
            <Button variant={dialog === 'retire' ? 'danger' : 'primary'} onClick={submit}>
              Confirmar
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {dialog === 'edit' && (
            <>
              <Field label="DNI o código (opcional)" className="sm:col-span-2">
                <Input value={form.docNumber ?? ''} onChange={set('docNumber')} />
              </Field>
              <Field label="Nombres">
                <Input value={form.firstNames ?? ''} onChange={set('firstNames')} />
              </Field>
              <Field label="Apellidos (opcional)">
                <Input value={form.lastNames ?? ''} onChange={set('lastNames')} />
              </Field>
              <p className="text-xs text-muted sm:col-span-2">Para cambiar empresa, grupo o área usa “Trasladar”, así queda la fecha efectiva.</p>
            </>
          )}
          {dialog === 'retire' && (
            <>
              <p className="text-sm sm:col-span-2">El trabajador dejará de aparecer en las listas activas y no podrá registrar consumos después de esta fecha. Sus consumos, pagos y deudas se conservan.</p>
              <Field label="Fecha de retiro">
                <Input type="date" value={form.date ?? ''} onChange={set('date')} />
              </Field>
              <Field label="Motivo (opcional)">
                <Input value={form.reason ?? ''} onChange={set('reason')} />
              </Field>
            </>
          )}
          {(dialog === 'transfer' || dialog === 'reactivate') && (
            <>
              {dialog === 'transfer' && <p className="text-sm sm:col-span-2">Los consumos anteriores a la fecha efectiva se quedan con la empresa y grupo actuales. Los siguientes irán a la nueva asignación.</p>}
              <Field label={dialog === 'transfer' ? 'Fecha efectiva del traslado' : 'Nueva fecha de ingreso'} className="sm:col-span-2">
                <Input type="date" value={form.date ?? ''} onChange={set('date')} />
              </Field>
              <CompanyGroupFields L={L} companyId={form.companyId ?? ''} groupId={form.groupId ?? ''} area={form.area} onChange={(v) => setForm({ ...form, ...v, area: v.area ?? '' })} />
            </>
          )}
        </div>
      </Modal>
    </div>
  )
}
