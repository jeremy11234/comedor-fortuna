import { useLiveQuery } from 'dexie-react-hooks'
import { Download, KeyRound, Plus, Upload } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useUser } from '../auth'
import { CampaignPdfButton } from '../components/CampaignPdfButton'
import { usePeriod } from '../components/PeriodPicker'
import { Badge, Button, Card, DataTable, Field, Input, Modal, Money, PageHeader, Select, useToast, Loading } from '../components/ui'
import { db, type Consumption, type Role, type User } from '../db/schema'
import { sectorAnchor, formatDate, formatDateTime, today } from '../lib/dates'
import { ExcelImportButtons, ExcelImportReport } from '../components/ExcelImport'
import { CloudCard } from '../components/CloudGate'
import { CLOUD_ENABLED } from '../lib/cloud'
import { ResetModal } from '../components/ResetData'
import { can, createUser, exportBackup, importBackup, PERMISSIONS, setPassword, setPrice, voidConsumption } from '../lib/engine'
import { downloadFile, fullName, sectorFilter, toCSV, useLookups, useSectorId } from '../lib/hooks'
import { money, parseMoney } from '../lib/money'
import { accountName } from './Finance'

export const ROLES: Record<Role, string> = { admin: 'Administrador general', contador: 'Contador', encargado: 'Encargado del comedor', supervisor: 'Supervisor', consulta: 'Consulta' }

/* ------------------------------------------------ Historial de consumos */

export function History() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const { period, picker } = usePeriod('dia')
  const [f, setF] = useState({ companyId: '', groupId: '', mealTypeId: '', status: 'vigente', q: '' })
  const [voiding, setVoiding] = useState<{ c: Consumption; reason: string } | null>(null)
  const sector = useSectorId()
  const rows = useLiveQuery(async () => { const sf = await sectorFilter(sector); return (await db.consumptions.where('date').between(period.from, period.to, true, true).toArray()).filter(sf.cons) }, [period.from, period.to, sector])
  const users = useLiveQuery(() => db.users.toArray())
  const filtered = useMemo(() => {
    if (!rows || !L) return []
    const q = f.q.trim().toLowerCase()
    return rows
      .filter((c) => (!f.companyId || c.companyId === f.companyId) && (!f.groupId || c.groupId === f.groupId) && (!f.mealTypeId || c.mealTypeId === f.mealTypeId) && (!f.status || c.status === f.status))
      .filter((c) => !q || `${L.worker(c.workerId)?.docNumber} ${fullName(L.worker(c.workerId))}`.toLowerCase().includes(q))
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
  }, [rows, L, f])
  if (!L || !rows || !users) return <Loading />
  const uname = (id: string) => users.find((u) => u.id === id)?.name ?? '—'
  const total = filtered.filter((c) => c.status === 'vigente').reduce((s, c) => s + c.total, 0)
  const exportCSV = () =>
    downloadFile(`consumos-${period.from}-${period.to}.csv`, toCSV([['Fecha', 'Hora de registro', 'DNI', 'Trabajador', 'Empresa', 'Grupo', 'Comida', 'Cantidad', 'Precio', 'Importe', 'Estado', 'Motivo anulación', 'Registró'], ...filtered.map((c) => [c.date, formatDateTime(c.createdAt), L.worker(c.workerId)?.docNumber ?? '', fullName(L.worker(c.workerId)), L.company(c.companyId)?.name ?? '', L.group(c.groupId)?.name ?? '', L.meal(c.mealTypeId)?.name ?? '', c.qty, (c.unitPrice / 100).toFixed(2), (c.total / 100).toFixed(2), c.status, c.voidReason ?? '', uname(c.createdBy)])]))
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Historial de consumos" subtitle={`${filtered.length} registros · ${money(total)}`} actions={<Button variant="secondary" onClick={exportCSV}><Download size={16} /> Exportar</Button>} />
      {picker}
      <Card>
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <Input placeholder="Buscar nombre o DNI" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <Select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value, groupId: '' })} aria-label="Empresa"><option value="">Todas las empresas</option>{L.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          <Select value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })} aria-label="Grupo"><option value="">Todos los grupos</option>{L.groups.filter((g) => !f.companyId || g.companyId === f.companyId).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select>
          <Select value={f.mealTypeId} onChange={(e) => setF({ ...f, mealTypeId: e.target.value })} aria-label="Comida"><option value="">Todas las comidas</option>{L.meals.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Estado"><option value="vigente">Vigentes</option><option value="anulado">Anulados</option><option value="">Todos</option></Select>
        </div>
        <DataTable
          rows={filtered.slice(0, 500)}
          rowKey={(c) => c.id}
          empty="Sin consumos con estos filtros."
          columns={[
            { key: 'd', header: 'Fecha', primary: true, render: (c) => formatDate(c.date) },
            { key: 'w', header: 'Trabajador', render: (c) => fullName(L.worker(c.workerId)) },
            { key: 'c', header: 'Empresa', wideOnly: true, render: (c) => L.company(c.companyId)?.name },
            { key: 'g', header: 'Grupo', render: (c) => L.group(c.groupId)?.name },
            { key: 'm', header: 'Comida', render: (c) => L.meal(c.mealTypeId)?.name },
            { key: 'u', header: 'Registró', wideOnly: true, render: (c) => `${uname(c.createdBy)} · ${formatDateTime(c.createdAt).slice(11)}` },
            { key: 's', header: 'Estado', render: (c) => (c.status === 'anulado' ? <span title={c.voidReason}><Badge tone="bad">anulado</Badge></span> : <Badge tone="ok">vigente</Badge>) },
            { key: 't', header: 'Importe', align: 'right', primary: true, render: (c) => <Money value={c.total} /> },
            ...(can(user, 'anularConsumo') ? [{ key: 'x', header: '', render: (c: Consumption) => c.status === 'vigente' && <button className="text-xs font-medium text-bad hover:underline" onClick={() => setVoiding({ c, reason: '' })}>Anular</button> }] : []),
          ]}
        />
        {filtered.length > 500 && <p className="mt-2 text-xs text-muted">Se muestran 500 de {filtered.length}. Exporta para ver todos.</p>}
      </Card>
      <Modal open={!!voiding} onClose={() => setVoiding(null)} title="Anular consumo" footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>Cancelar</Button><Button variant="danger" disabled={!voiding?.reason.trim()} onClick={() => voiding && voidConsumption(db, user, voiding.c.id, voiding.reason).then(() => { toast.ok('Consumo anulado.'); setVoiding(null) }, toast.error)}>Anular</Button></>}>
        <p className="text-sm">{voiding && `${L.meal(voiding.c.mealTypeId)?.name} de ${fullName(L.worker(voiding.c.workerId))} el ${formatDate(voiding.c.date)}.`} No se borra: queda en el historial como anulado.</p>
        <Field label="Motivo" className="mt-3"><Input autoFocus value={voiding?.reason ?? ''} onChange={(e) => voiding && setVoiding({ ...voiding, reason: e.target.value })} /></Field>
      </Modal>
    </div>
  )
}

/* ------------------------------------------------ Usuarios */

export function Users() {
  const user = useUser()
  const toast = useToast()
  const users = useLiveQuery(() => db.users.toArray())
  const [f, setF] = useState<{ username: string; name: string; role: Role; password: string } | null>(null)
  const [pw, setPw] = useState<{ u: User; password: string } | null>(null)
  if (!users) return null
  const permRows = Object.entries(PERMISSIONS) as [keyof typeof PERMISSIONS, readonly Role[]][]
  const PERM_LABEL: Record<string, string> = { registrarConsumo: 'Registrar consumos', anularConsumo: 'Anular consumos', forzarDuplicado: 'Autorizar comida repetida', gestionarPersonal: 'Trabajadores (alta, traslado, retiro)', gestionarEmpresas: 'Empresas, grupos y responsables de pago', pagos: 'Registrar y anular pagos', liquidar: 'Aprobar liquidaciones', reabrir: 'Reabrir liquidaciones', precios: 'Cambiar precios', usuarios: 'Usuarios', respaldo: 'Restaurar copia de seguridad' }
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Usuarios y permisos" actions={<Button onClick={() => setF({ username: '', name: '', role: 'encargado', password: '' })}><Plus size={16} /> Nuevo usuario</Button>} />
      <Card>
        <DataTable
          rows={users}
          rowKey={(u) => u.id}
          columns={[
            { key: 'n', header: 'Nombre', primary: true, render: (u) => u.name },
            { key: 'u', header: 'Usuario', render: (u) => u.username },
            { key: 'r', header: 'Rol', render: (u) => ROLES[u.role] },
            { key: 's', header: 'Estado', render: (u) => (!u.active ? <Badge>inactivo</Badge> : u.failedAttempts >= 5 ? <Badge tone="bad">bloqueado</Badge> : <Badge tone="ok">activo</Badge>) },
            { key: 'x', header: '', render: (u) => <span className="flex gap-3"><button className="text-xs font-medium text-primary hover:underline" onClick={() => setPw({ u, password: '' })}><KeyRound size={12} className="inline" /> Contraseña</button>{u.id !== user.id && <button className="text-xs font-medium text-muted hover:underline" onClick={() => db.users.update(u.id, { active: !u.active }).then(() => db.audit.add({ at: new Date().toISOString(), userId: user.id, action: u.active ? 'desactivar' : 'activar', entity: 'usuario', entityId: u.id }))}>{u.active ? 'Desactivar' : 'Activar'}</button>}</span> },
          ]}
        />
      </Card>
      <Card title="Permisos por rol">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="py-2 pr-3">Permiso</th>{Object.values(ROLES).map((r) => <th key={r} className="px-2 py-2 text-center">{r}</th>)}</tr></thead>
            <tbody>{permRows.map(([k, roles]) => <tr key={k} className="border-b border-line/60"><td className="py-2 pr-3">{PERM_LABEL[k]}</td>{(Object.keys(ROLES) as Role[]).map((r) => <td key={r} className="text-center">{roles.includes(r) ? <span className="text-ok">●</span> : <span className="text-muted/40">—</span>}</td>)}</tr>)}</tbody>
          </table>
          <p className="mt-2 text-xs text-muted">Todos los roles pueden consultar cuentas y reportes.</p>
        </div>
      </Card>
      <Modal open={!!f} onClose={() => setF(null)} title="Nuevo usuario" footer={<><Button variant="secondary" onClick={() => setF(null)}>Cancelar</Button><Button onClick={() => f && createUser(db, user, f).then(() => { toast.ok('Usuario creado.'); setF(null) }, toast.error)}>Crear</Button></>}>
        {f && (
          <div className="grid gap-3">
            <Field label="Nombre completo"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Usuario"><Input autoCapitalize="none" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></Field>
            <Field label="Rol"><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <Field label="Contraseña inicial" hint="Mínimo 8 caracteres."><Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
      <Modal open={!!pw} onClose={() => setPw(null)} title={`Nueva contraseña · ${pw?.u.name ?? ''}`} footer={<><Button variant="secondary" onClick={() => setPw(null)}>Cancelar</Button><Button onClick={() => pw && setPassword(db, user, pw.u.id, pw.password).then(() => { toast.ok('Contraseña cambiada y usuario desbloqueado.'); setPw(null) }, toast.error)}>Guardar</Button></>}>
        <Field label="Contraseña" hint="Mínimo 8 caracteres."><Input type="password" autoComplete="new-password" value={pw?.password ?? ''} onChange={(e) => pw && setPw({ ...pw, password: e.target.value })} /></Field>
      </Modal>
    </div>
  )
}

/* ------------------------------------------------ Configuración y respaldo */

export function Settings() {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const prices = useLiveQuery(() => db.priceRules.toArray())
  const settings = useLiveQuery(() => db.settings.toArray())
  const audit = useLiveQuery(() => db.audit.orderBy('id').reverse().limit(100).toArray())
  const users = useLiveQuery(() => db.users.toArray())
  const [p, setP] = useState({ mealTypeId: 'almuerzo', scope: 'general', scopeId: '', amount: '', from: today() })
  const [restore, setRestore] = useState<File | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const sectorId = useSectorId()
  if (!L || !prices || !settings || !audit || !users) return <Loading />
  const get = (k: string) => settings.find((s) => s.key === k)?.value
  const backup = async () => {
    const data = await exportBackup(db)
    downloadFile(`copia-comedor-fortuna-${today()}-${new Date().toTimeString().slice(0, 5).replace(':', '')}.json`, JSON.stringify(data), 'application/json')
    await db.settings.put({ key: 'lastBackupAt', value: new Date().toISOString() })
    await db.audit.add({ at: new Date().toISOString(), userId: user.id, action: 'copia de seguridad', entity: 'sistema', entityId: '-' })
    toast.ok('Copia descargada. Guárdala en un USB o en otro equipo.')
  }
  const doRestore = async () => {
    try {
      const json = JSON.parse(await restore!.text())
      await importBackup(db, user, json)
      toast.ok('Copia restaurada.')
      setRestore(null)
    } catch (e) {
      toast.error(e)
    }
  }
  const savePrice = async () => {
    try {
      const amount = parseMoney(p.amount)
      if (Number.isNaN(amount)) throw new Error('Precio no válido. Usa el formato 15.00')
      await setPrice(db, user, { mealTypeId: p.mealTypeId, scope: p.scope as 'general', scopeId: p.scope === 'general' ? null : p.scopeId, amount, from: p.from })
      toast.ok('Precio registrado. Los consumos anteriores conservan su precio.')
    } catch (e) {
      toast.error(e)
    }
  }
  const priceRows = prices.filter((r) => r.active).sort((a, b) => a.mealTypeId.localeCompare(b.mealTypeId) || a.scope.localeCompare(b.scope) || b.from.localeCompare(a.from))
  const uname = (id: string) => users.find((u) => u.id === id)?.name ?? id.slice(0, 8)
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Configuración y respaldo" />
      <CloudCard />
      <Card title="Copia de seguridad">
        {CLOUD_ENABLED ? (
          <p className="text-sm">Los datos están en la base en línea y en cada equipo. Igual descarga una copia <b>una vez al día</b> en el equipo principal y guárdala aparte: el plan gratis de la base no guarda copias propias.</p>
        ) : (
          <p className="text-sm">Los datos se guardan solo en este equipo. Descarga una copia <b>al menos una vez al día</b> y guárdala en un USB u otro equipo. Si el equipo se daña o se borra el navegador, la copia es la única forma de recuperar la información.</p>
        )}
        <p className="mt-2 text-sm text-muted">Última copia: {get('lastBackupAt') ? formatDateTime(String(get('lastBackupAt'))) : 'nunca'}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={backup}><Download size={16} /> Descargar copia ahora</Button>
          {can(user, 'respaldo') && !CLOUD_ENABLED && (
            <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-bg">
              <Upload size={16} /> Restaurar copia
              <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => setRestore(e.target.files?.[0] ?? null)} />
            </label>
          )}
        </div>
      </Card>
      {can(user, 'respaldo') && !CLOUD_ENABLED && (
        <Card title="Empezar de cero">
          <p className="text-sm">Borra las comidas registradas, las marcas, las deudas, los pagos y las liquidaciones. Se conservan los trabajadores, grupos, contratas, quién paga y los precios.</p>
          <div className="mt-3"><Button variant="danger" onClick={() => setResetOpen(true)}>Empezar de cero</Button></div>
          <ResetModal open={resetOpen} onClose={() => setResetOpen(false)} />
        </Card>
      )}
      {can(user, 'respaldo') && !CLOUD_ENABLED && (
        <Card title="Datos de los Excel">
          <p className="text-sm">Carga los trabajadores, empresas, grupos y consumos de los cuadros en Excel. Reemplaza todo lo que hay en este equipo.</p>
          <div className="mt-3 flex flex-wrap gap-2"><ExcelImportButtons /></div>
          {!!get('excelImport') && !!(get('excelImport') as { checks?: unknown[] }).checks?.length && (
            <div className="mt-4">
              <p className="mb-2 text-sm text-muted">Última carga: {formatDateTime(String((get('excelImport') as { at: string }).at))}</p>
              <ExcelImportReport info={get('excelImport') as Parameters<typeof ExcelImportReport>[0]['info']} />
            </div>
          )}
          {!!get('sectorImport:Minera Fortuna Cortada') && (
            <div className="mt-4">
              <p className="mb-2 text-sm font-semibold">Fortuna Cortada</p>
              <p className="mb-2 text-sm text-muted">Cargado: {formatDateTime(String((get('sectorImport:Minera Fortuna Cortada') as { at: string }).at))}</p>
              <ExcelImportReport info={get('sectorImport:Minera Fortuna Cortada') as Parameters<typeof ExcelImportReport>[0]['info']} />
            </div>
          )}
        </Card>
      )}
      {can(user, 'usuarios') && (
        <Card title="Datos del comedor">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Nombre que aparece en los reportes"><Input className="w-72" value={name ?? String(get('comedorName') ?? '')} onChange={(e) => setName(e.target.value)} /></Field>
            <Button variant="secondary" disabled={name === null} onClick={() => db.settings.put({ key: 'comedorName', value: name }).then(() => { setName(null); toast.ok('Guardado.') })}>Guardar</Button>
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Field label={`Primer día de las campañas de 14 días (${L.company(sectorId)?.name.replace(/^Minera\s+/i, '') ?? 'sector'})`} hint="Un lunes con el que empezó una campaña. Ej.: 09/11/2026 → 09/11–22/11, 23/11–06/12… Cada sector tiene el suyo.">
              <Input type="date" className="w-56" value={anchor ?? sectorAnchor(L.allCompanies.find((c) => c.id === sectorId), get)} onChange={(e) => setAnchor(e.target.value)} />
            </Field>
            <Button variant="secondary" disabled={!anchor} onClick={() => db.settings.put({ key: `periodAnchor:${sectorId}`, value: anchor }).then(() => { setAnchor(null); toast.ok('Guardado.') })}>Guardar</Button>
          </div>
        </Card>
      )}
      <Card title="Precios (IGV incluido)">
        <DataTable
          rows={priceRows}
          rowKey={(r) => r.id}
          columns={[
            { key: 'm', header: 'Comida', primary: true, render: (r) => L.meal(r.mealTypeId)?.name },
            { key: 's', header: 'Aplica a', render: (r) => (r.scope === 'general' ? 'Todas las empresas' : accountName(L, r.scope, r.scopeId)) },
            { key: 'f', header: 'Desde', render: (r) => formatDate(r.from === '2000-01-01' ? null : r.from) },
            { key: 't', header: 'Hasta', render: (r) => (r.to ? formatDate(r.to) : <Badge tone="ok">vigente</Badge>) },
            { key: 'a', header: 'Precio', align: 'right', primary: true, render: (r) => <Money value={r.amount} /> },
          ]}
        />
        {can(user, 'precios') && (
          <div className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-6">
            <Field label="Comida"><Select value={p.mealTypeId} onChange={(e) => setP({ ...p, mealTypeId: e.target.value })}>{L.meals.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
            <Field label="Aplica a"><Select value={p.scope} onChange={(e) => setP({ ...p, scope: e.target.value, scopeId: '' })}><option value="general">Todas</option><option value="empresa">Una empresa</option><option value="grupo">Un grupo</option></Select></Field>
            {p.scope !== 'general' && (
              <Field label={p.scope === 'empresa' ? 'Empresa' : 'Grupo'}>
                <Select value={p.scopeId} onChange={(e) => setP({ ...p, scopeId: e.target.value })}>
                  <option value="">Selecciona…</option>
                  {(p.scope === 'empresa' ? L.companies : L.groups).map((x) => <option key={x.id} value={x.id}>{p.scope === 'empresa' ? x.name : accountName(L, 'grupo', x.id)}</option>)}
                </Select>
              </Field>
            )}
            <Field label="Nuevo precio (S/)"><Input inputMode="decimal" placeholder="15.00" value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} /></Field>
            <Field label="Vigente desde"><Input type="date" value={p.from} onChange={(e) => setP({ ...p, from: e.target.value })} /></Field>
            <div className="flex items-end"><Button onClick={savePrice}>Registrar precio</Button></div>
          </div>
        )}
      </Card>
      <Card title="Comidas y horarios">
        <p className="mb-2 text-sm text-muted">El horario solo sirve para preseleccionar la comida al registrar. Máximo por día: cuántas veces puede recibir esa comida un trabajador sin autorización.</p>
        <DataTable
          rows={L.meals}
          rowKey={(m) => m.id}
          columns={[
            { key: 'n', header: 'Comida', primary: true, render: (m) => m.name },
            { key: 'h', header: 'Horario', render: (m) => `${m.startHour}:00 a ${m.endHour}:00` },
            { key: 'x', header: 'Máximo por día', align: 'right', render: (m) => m.maxPerDay },
          ]}
        />
      </Card>
      <Card title="Registro de actividad (últimos 100)">
        <DataTable
          rows={audit}
          rowKey={(a) => String(a.id)}
          columns={[
            { key: 'a', header: 'Fecha', primary: true, render: (a) => formatDateTime(a.at) },
            { key: 'u', header: 'Usuario', render: (a) => uname(a.userId) },
            { key: 'x', header: 'Acción', render: (a) => a.action },
            { key: 'e', header: 'Sobre', render: (a) => a.entity },
          ]}
        />
      </Card>
      <Modal open={!!restore} onClose={() => setRestore(null)} title="Restaurar copia de seguridad" footer={<><Button variant="secondary" onClick={() => setRestore(null)}>Cancelar</Button><Button variant="danger" onClick={doRestore}>Reemplazar datos</Button></>}>
        <p className="text-sm">Todos los datos actuales de este equipo se reemplazarán por los del archivo <b>{restore?.name}</b>. Descarga antes una copia de los datos actuales si los necesitas.</p>
      </Modal>
    </div>
  )
}

/* ------------------------------------------------ Reportes */

export function Reports() {
  const L = useLookups()
  const { period, picker } = usePeriod()
  const sector = useSectorId()
  const data = useLiveQuery(async () => {
    const sf = await sectorFilter(sector)
    return {
      cons: (await db.consumptions.where('date').between(period.from, period.to, true, true).toArray()).filter((c) => c.status === 'vigente' && sf.cons(c)),
      payments: (await db.payments.where('date').between(period.from, period.to, true, true).toArray()).filter((p) => p.status === 'vigente' && sf.pay(p)),
      assignments: await db.assignments.toArray(),
      periods: await db.servicePeriods.toArray(),
    }
  }, [period.from, period.to, sector])
  if (!L || !data) return <Loading />
  const tag = `${period.from}_${period.to}`
  const csv = (name: string, rows: (string | number)[][]) => downloadFile(`${name}-${tag}.csv`, toCSV(rows))
  const s2 = (c: number) => (c / 100).toFixed(2)
  const reports: { name: string; desc: string; run: () => void }[] = [
    {
      name: 'Resumen por empresa y grupo',
      desc: 'Cantidades e importes por comida, para cada grupo de cada empresa.',
      run: () => {
        const rows: (string | number)[][] = [['Empresa', 'Grupo', ...L.meals.flatMap((m) => [`${m.name} (cant.)`, `${m.name} (S/)`]), 'Total servicios', 'Total S/']]
        for (const g of L.groups) {
          const cs = data.cons.filter((c) => c.groupId === g.id)
          if (!cs.length) continue
          rows.push([L.company(g.companyId)?.name ?? '', g.name, ...L.meals.flatMap((m) => { const x = cs.filter((c) => c.mealTypeId === m.id); return [x.reduce((s, c) => s + c.qty, 0), s2(x.reduce((s, c) => s + c.total, 0))] }), cs.reduce((s, c) => s + c.qty, 0), s2(cs.reduce((s, c) => s + c.total, 0))])
        }
        rows.push(['TOTAL', '', ...L.meals.flatMap((m) => { const x = data.cons.filter((c) => c.mealTypeId === m.id); return [x.reduce((s, c) => s + c.qty, 0), s2(x.reduce((s, c) => s + c.total, 0))] }), data.cons.reduce((s, c) => s + c.qty, 0), s2(data.cons.reduce((s, c) => s + c.total, 0))])
        csv('resumen-empresa-grupo', rows)
      },
    },
    {
      name: 'Resumen por trabajador',
      desc: 'Desayunos, almuerzos y cenas de cada trabajador en el periodo.',
      run: () => {
        const ids = [...new Set(data.cons.map((c) => c.workerId))]
        csv('resumen-trabajadores', [['DNI', 'Trabajador', 'Empresa', 'Grupo', ...L.meals.map((m) => m.name), 'Total S/'], ...ids.map((id) => { const cs = data.cons.filter((c) => c.workerId === id); const last = cs.sort((a, b) => b.date.localeCompare(a.date))[0]; return [L.worker(id)?.docNumber ?? '', fullName(L.worker(id)), L.company(last.companyId)?.name ?? '', L.group(last.groupId)?.name ?? '', ...L.meals.map((m) => cs.filter((c) => c.mealTypeId === m.id).reduce((s, c) => s + c.qty, 0)), s2(cs.reduce((s, c) => s + c.total, 0))] })])
      },
    },
    { name: 'Resumen diario', desc: 'Servicios e importes por día.', run: () => { const days = [...new Set(data.cons.map((c) => c.date))].sort(); csv('resumen-diario', [['Fecha', ...L.meals.map((m) => m.name), 'Total S/'], ...days.map((d) => { const cs = data.cons.filter((c) => c.date === d); return [d, ...L.meals.map((m) => cs.filter((c) => c.mealTypeId === m.id).reduce((s, c) => s + c.qty, 0)), s2(cs.reduce((s, c) => s + c.total, 0))] })]) } },
    { name: 'Historial de pagos', desc: 'Todos los pagos vigentes del periodo.', run: () => csv('pagos', [['Fecha', 'Tipo de cuenta', 'Cuenta', 'Pagó', 'Medio', 'N.º operación', 'Importe S/'], ...data.payments.map((p) => [p.date, p.accountType, accountName(L, p.accountType, p.accountId), p.paidBy, p.method, p.reference ?? '', s2(p.amount)])]) },
    { name: 'Nuevos ingresos', desc: 'Trabajadores que ingresaron en el periodo.', run: () => csv('nuevos-ingresos', [['Fecha ingreso', 'DNI', 'Trabajador'], ...data.periods.filter((p) => p.start >= period.from && p.start <= period.to).map((p) => [p.start, L.worker(p.workerId)?.docNumber ?? '', fullName(L.worker(p.workerId))])]) },
    { name: 'Retiros', desc: 'Trabajadores retirados en el periodo.', run: () => csv('retiros', [['Fecha retiro', 'DNI', 'Trabajador', 'Motivo'], ...data.periods.filter((p) => p.end && p.end >= period.from && p.end <= period.to).map((p) => [p.end!, L.worker(p.workerId)?.docNumber ?? '', fullName(L.worker(p.workerId)), p.reason ?? ''])]) },
    {
      name: 'Traslados',
      desc: 'Cambios de empresa o grupo con fecha efectiva en el periodo.',
      run: () => {
        const rows: (string | number)[][] = [['Fecha efectiva', 'DNI', 'Trabajador', 'Empresa anterior', 'Grupo anterior', 'Empresa nueva', 'Grupo nuevo']]
        for (const a of data.assignments.filter((x) => x.from >= period.from && x.from <= period.to)) {
          const prev = data.assignments.find((x) => x.workerId === a.workerId && x.to && x.to < a.from && !data.periods.some((p) => p.workerId === a.workerId && p.start === a.from))
          if (prev) rows.push([a.from, L.worker(a.workerId)?.docNumber ?? '', fullName(L.worker(a.workerId)), L.company(prev.companyId)?.name ?? '', L.group(prev.groupId)?.name ?? '', L.company(a.companyId)?.name ?? '', L.group(a.groupId)?.name ?? ''])
        }
        csv('traslados', rows)
      },
    },
  ]
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Reportes" subtitle="El reporte de la campaña sale en PDF; los demás, en CSV (se abre en Excel). Los estados de cuenta en PDF se imprimen desde la ficha de cada trabajador, grupo o empresa." />
      {picker}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card title="Reporte de la campaña (PDF)">
          <p className="mb-3 text-sm text-muted">Todos los grupos, cada uno con sus trabajadores y las comidas de cada día, como el cuadro de 14 días.</p>
          <CampaignPdfButton period={period} />
        </Card>
        {reports.map((r) => (
          <Card key={r.name} title={r.name}>
            <p className="mb-3 text-sm text-muted">{r.desc}</p>
            <Button variant="secondary" onClick={r.run}><Download size={16} /> Descargar</Button>
          </Card>
        ))}
      </div>
    </div>
  )
}
