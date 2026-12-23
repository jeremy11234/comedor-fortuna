import { useLiveQuery } from 'dexie-react-hooks'
import { ownRule, PayerChoice, payerShort } from '../components/PayerChoice'
import { ArrowLeft, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useUser } from '../auth'
import { AccountPanel } from '../components/AccountPanel'
import { usePeriod } from '../components/PeriodPicker'
import { Badge, Button, Card, DataTable, Field, Input, Modal, Money, PageHeader, Select, useToast } from '../components/ui'
import { db, type Company, type Group, type PayerRule } from '../db/schema'
import { formatDate, today } from '../lib/dates'
import { can, saveCompany, saveGroup, setPayerRule } from '../lib/engine'
import { fullName, useLookups } from '../lib/hooks'
import { money, parseMoney } from '../lib/money'

/** Saldos por cuenta responsable (cargos − pagos). */
function useBalances() {
  return useLiveQuery(async () => {
    const m = new Map<string, number>()
    for (const c of await db.charges.toArray()) if (c.status === 'vigente') m.set(`${c.payerType}:${c.payerId}`, (m.get(`${c.payerType}:${c.payerId}`) ?? 0) + c.amount)
    for (const p of await db.payments.toArray()) if (p.status === 'vigente') m.set(`${p.accountType}:${p.accountId}`, (m.get(`${p.accountType}:${p.accountId}`) ?? 0) - p.amount)
    return m
  })
}

export function payerRuleText(r?: PayerRule) {
  if (!r) return 'Sin configurar'
  if (r.mode === 'mixto') return `Mixto: la empresa paga ${money(r.companyShare ?? 0)} por comida y el trabajador el resto`
  return { trabajador: 'Paga el trabajador', grupo: 'Paga el grupo', empresa: 'Paga la empresa' }[r.mode]
}

function activeRules(rules: PayerRule[], scope: 'empresa' | 'grupo', id: string) {
  const t = today()
  return rules.filter((r) => r.active && r.scope === scope && r.scopeId === id && (!r.to || r.to >= t)).sort((a, b) => (a.mealTypeId ?? '').localeCompare(b.mealTypeId ?? '') || b.from.localeCompare(a.from))
}

/* ------------------------------------------------ Regla de pago */

function PayerRuleModal({ open, onClose, scope, scopeId, name }: { open: boolean; onClose: () => void; scope: 'empresa' | 'grupo'; scopeId: string; name: string }) {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const [f, setF] = useState({ mode: '', share: '', mealTypeId: '', from: today() })
  if (!L) return null
  const save = async () => {
    try {
      if (!f.mode) throw new Error('Elige quién paga.')
      await setPayerRule(db, user, { scope, scopeId, mealTypeId: f.mealTypeId || null, mode: f.mode as PayerRule['mode'], companyShare: f.mode === 'mixto' ? parseMoney(f.share) : undefined, from: f.from })
      toast.ok('Responsable de pago actualizado. Se aplica a los consumos desde la fecha indicada.')
      onClose()
    } catch (e) {
      toast.error(e)
    }
  }
  return (
    <Modal open={open} onClose={onClose} title={`Responsable de pago · ${name}`} footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save}>Guardar</Button></>}>
      <div className="grid gap-3">
        <Field label="¿Quién paga los consumos?">
          <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
            <option value="">Selecciona…</option>
            <option value="empresa">La empresa paga todo</option>
            {scope === 'grupo' && <option value="grupo">El grupo paga todo</option>}
            <option value="trabajador">Cada trabajador paga lo suyo</option>
            <option value="mixto">Mixto: la empresa paga una parte fija y el trabajador el resto</option>
          </Select>
        </Field>
        {f.mode === 'mixto' && (
          <Field label="Monto que paga la empresa por cada comida (S/)" hint="Ejemplo: 10.00 → de S/ 15.00 la empresa paga S/ 10.00 y el trabajador S/ 5.00">
            <Input inputMode="decimal" value={f.share} onChange={(e) => setF({ ...f, share: e.target.value })} placeholder="10.00" />
          </Field>
        )}
        <Field label="Aplica a" hint="Puedes crear una regla distinta para una comida específica.">
          <Select value={f.mealTypeId} onChange={(e) => setF({ ...f, mealTypeId: e.target.value })}>
            <option value="">Todas las comidas</option>
            {L.meals.map((m) => <option key={m.id} value={m.id}>Solo {m.name.toLowerCase()}</option>)}
          </Select>
        </Field>
        <Field label="Vigente desde">
          <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
        <p className="text-xs text-muted">Los consumos ya registrados conservan el responsable con el que se registraron.</p>
      </div>
    </Modal>
  )
}

function RulesList({ rules }: { rules: PayerRule[] }) {
  const L = useLookups()
  if (!rules.length) return <p className="text-sm text-bad">Sin regla propia.</p>
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {rules.map((r) => (
        <li key={r.id}>
          <b>{r.mealTypeId ? L?.meal(r.mealTypeId)?.name : 'Todas las comidas'}:</b> {payerRuleText(r)} <span className="text-muted">(desde {formatDate(r.from)})</span>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------------------------ Empresas */

function CompanyModal({ company, onClose }: { company: Partial<Company> | null; onClose: () => void }) {
  const user = useUser()
  const toast = useToast()
  const [f, setF] = useState<Partial<Company>>(company ?? {})
  const [mode, setMode] = useState('')
  const [share, setShare] = useState('')
  if (!company) return null
  const set = (k: keyof Company) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })
  const save = async () => {
    try {
      if (!f.id && !mode) throw new Error('Elige quién paga los consumos de esta empresa.')
      const c = await saveCompany(db, user, { ...(f as Company), name: f.name ?? '' })
      if (!f.id) await setPayerRule(db, user, { scope: 'empresa', scopeId: c.id, mode: mode as PayerRule['mode'], companyShare: mode === 'mixto' ? parseMoney(share) : undefined, from: '2000-01-01' })
      toast.ok('Empresa guardada.')
      onClose()
    } catch (e) {
      toast.error(e)
    }
  }
  return (
    <Modal open onClose={onClose} title={f.id ? 'Editar empresa' : 'Nueva empresa'} footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save}>Guardar</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre" className="sm:col-span-2"><Input autoFocus value={f.name ?? ''} onChange={set('name')} /></Field>
        <Field label="RUC (opcional)"><Input inputMode="numeric" value={f.ruc ?? ''} onChange={set('ruc')} /></Field>
        <Field label="Responsable"><Input value={f.contact ?? ''} onChange={set('contact')} /></Field>
        <Field label="Teléfono"><Input inputMode="tel" value={f.phone ?? ''} onChange={set('phone')} /></Field>
        <Field label="Correo"><Input type="email" value={f.email ?? ''} onChange={set('email')} /></Field>
        <Field label="Dirección" className="sm:col-span-2"><Input value={f.address ?? ''} onChange={set('address')} /></Field>
        {f.id ? (
          <Field label="Estado">
            <Select value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}>
              <option value="1">Activa</option>
              <option value="0">Desactivada (conserva su historial)</option>
            </Select>
          </Field>
        ) : (
          <>
            <Field label="¿Quién paga los consumos?" className="sm:col-span-2">
              <Select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="">Selecciona…</option>
                <option value="empresa">La empresa paga todo</option>
                <option value="trabajador">Cada trabajador paga lo suyo</option>
                <option value="mixto">Mixto: la empresa paga una parte fija y el trabajador el resto</option>
              </Select>
            </Field>
            {mode === 'mixto' && (
              <Field label="La empresa paga por cada comida (S/)" className="sm:col-span-2">
                <Input inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} placeholder="10.00" />
              </Field>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

export function Companies() {
  const L = useLookups()
  const user = useUser()
  const nav = useNavigate()
  const bal = useBalances()
  const rules = useLiveQuery(() => db.payerRules.toArray())
  const [editing, setEditing] = useState<Partial<Company> | null>(null)
  if (!L || !bal || !rules) return null
  return (
    <div>
      <PageHeader title="Empresas" subtitle="Contratistas y empresas a las que se brinda alimentación." actions={can(user, 'gestionarEmpresas') && <Button onClick={() => setEditing({})}><Plus size={16} /> Nueva empresa</Button>} />
      <Card>
        <DataTable
          rows={L.companies}
          rowKey={(c) => c.id}
          onRowClick={(c) => nav(`/empresas/${c.id}`)}
          empty="Aún no hay empresas. Crea la primera."
          columns={[
            { key: 'n', header: 'Empresa', primary: true, render: (c) => <span className="font-medium">{c.name}</span> },
            { key: 'r', header: 'RUC', wideOnly: true, render: (c) => c.ruc ?? '—' },
            { key: 'g', header: 'Grupos', align: 'right', render: (c) => L.groups.filter((g) => g.companyId === c.id).length },
            { key: 'w', header: 'Activos', align: 'right', render: (c) => L.workers.filter((w) => w.status === 'activo' && L.current.get(w.id)?.companyId === c.id).length },
            { key: 'p', header: 'Responsable de pago', render: (c) => { const r = activeRules(rules, 'empresa', c.id); return r.length ? <span className="text-sm">{payerRuleText(r.find((x) => !x.mealTypeId) ?? r[0])}{r.length > 1 && ' + reglas'}</span> : <Badge tone="bad">Sin configurar</Badge> } },
            { key: 's', header: 'Estado', wideOnly: true, render: (c) => <Badge tone={c.active ? 'ok' : 'neutral'}>{c.active ? 'activa' : 'desactivada'}</Badge> },
            { key: 'b', header: 'Saldo', align: 'right', render: (c) => <Money value={bal.get(`empresa:${c.id}`) ?? 0} tone="debt" /> },
          ]}
        />
      </Card>
      {editing && <CompanyModal company={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

export function CompanyDetail() {
  const { id = '' } = useParams()
  const L = useLookups()
  const user = useUser()
  const nav = useNavigate()
  const bal = useBalances()
  const rules = useLiveQuery(() => db.payerRules.toArray())
  const settlements = useLiveQuery(() => db.settlements.where('scopeType').equals('empresa').filter((s) => s.scopeId === id).reverse().sortBy('number'), [id])
  const { period, picker } = usePeriod()
  const [editing, setEditing] = useState<Partial<Company> | null>(null)
  const [ruleOpen, setRuleOpen] = useState(false)
  const [groupEdit, setGroupEdit] = useState<Partial<Group> | null>(null)
  const c = L?.company(id)
  if (!L || !bal || !rules || !settlements) return null
  if (!c) return <p>Empresa no encontrada.</p>
  const groups = L.groups.filter((g) => g.companyId === id)
  const manage = can(user, 'gestionarEmpresas')
  return (
    <div className="flex flex-col gap-4">
      <Link to="/empresas" className="no-print inline-flex items-center gap-1 text-sm text-primary"><ArrowLeft size={16} /> Empresas</Link>
      <PageHeader
        title={c.name}
        subtitle={[c.ruc && `RUC ${c.ruc}`, c.contact, c.phone, c.email].filter(Boolean).join(' · ') || undefined}
        actions={manage && <><Button variant="secondary" onClick={() => setEditing(c)}><Pencil size={16} /> Editar</Button><Button variant="secondary" onClick={() => setGroupEdit({ companyId: c.id })}><Plus size={16} /> Nuevo grupo</Button></>}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Responsable de pago" actions={manage && <Button size="sm" variant="secondary" onClick={() => setRuleOpen(true)}>Cambiar</Button>}>
          <RulesList rules={activeRules(rules, 'empresa', id)} />
        </Card>
        <Card title={`Grupos (${groups.length})`}>
          <DataTable
            rows={groups}
            rowKey={(g) => g.id}
            onRowClick={(g) => nav(`/grupos/${g.id}`)}
            empty="Sin grupos. Crea uno con “Nuevo grupo”."
            columns={[
              { key: 'n', header: 'Grupo', primary: true, render: (g) => g.name },
              { key: 'w', header: 'Activos', align: 'right', render: (g) => L.workers.filter((w) => w.status === 'activo' && L.current.get(w.id)?.groupId === g.id).length },
              { key: 'b', header: 'Saldo del grupo', align: 'right', render: (g) => <Money value={bal.get(`grupo:${g.id}`) ?? 0} tone="debt" /> },
            ]}
          />
        </Card>
      </div>
      {picker}
      <AccountPanel type="empresa" id={id} period={period} title={c.name} />
      <Card title="Historial de liquidaciones">
        <DataTable
          rows={settlements}
          rowKey={(s) => s.id}
          empty="Sin liquidaciones."
          columns={[
            { key: 'n', header: 'N.º', primary: true, render: (s) => `#${s.number}` },
            { key: 'p', header: 'Periodo', render: (s) => `${formatDate(s.from)} – ${formatDate(s.to)}` },
            { key: 't', header: 'Consumido', align: 'right', render: (s) => <Money value={s.totals.consumed} /> },
            { key: 's', header: 'Estado', render: (s) => <Badge tone={s.status === 'aprobada' ? 'ok' : 'warn'}>{s.status}</Badge> },
          ]}
        />
      </Card>
      {editing && <CompanyModal company={editing} onClose={() => setEditing(null)} />}
      <PayerRuleModal open={ruleOpen} onClose={() => setRuleOpen(false)} scope="empresa" scopeId={id} name={c.name} />
      {groupEdit && <GroupModal group={groupEdit} onClose={() => setGroupEdit(null)} />}
    </div>
  )
}

/* ------------------------------------------------ Grupos */

function GroupModal({ group, onClose }: { group: Partial<Group>; onClose: () => void }) {
  const L = useLookups()
  const user = useUser()
  const toast = useToast()
  const [f, setF] = useState<Partial<Group>>(group)
  if (!L) return null
  const save = async () => {
    try {
      await saveGroup(db, user, { id: f.id, companyId: f.companyId ?? '', name: f.name ?? '', responsible: f.responsible, active: f.active })
      toast.ok('Grupo guardado.')
      onClose()
    } catch (e) {
      toast.error(e)
    }
  }
  return (
    <Modal open onClose={onClose} title={f.id ? 'Editar grupo' : 'Nuevo grupo'} footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save}>Guardar</Button></>}>
      <div className="grid gap-3">
        <Field label="Empresa">
          <Select value={f.companyId ?? ''} disabled={!!f.id} onChange={(e) => setF({ ...f, companyId: e.target.value })}>
            <option value="">Selecciona…</option>
            {L.companies.filter((c) => c.active || c.id === f.companyId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Nombre del grupo" hint="Ej.: Operaciones, Mantenimiento, Seguridad, Geología, Transporte">
          <Input autoFocus value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Responsable del grupo">
          <Input value={f.responsible ?? ''} onChange={(e) => setF({ ...f, responsible: e.target.value })} />
        </Field>
        {f.id && (
          <Field label="Estado">
            <Select value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })}>
              <option value="1">Activo</option>
              <option value="0">Desactivado (conserva su historial)</option>
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  )
}

export function Groups() {
  const L = useLookups()
  const user = useUser()
  const nav = useNavigate()
  const bal = useBalances()
  const [editing, setEditing] = useState<Partial<Group> | null>(null)
  const [companyId, setCompanyId] = useState('')
  const groupRules = useLiveQuery(() => db.payerRules.toArray())
  if (!L || !bal || !groupRules) return null
  const rows = L.groups.filter((g) => !companyId || g.companyId === companyId)
  return (
    <div>
      <PageHeader title="Grupos" subtitle="Grupos de trabajadores dentro de cada empresa." actions={can(user, 'gestionarEmpresas') && <Button onClick={() => setEditing({ companyId })}><Plus size={16} /> Nuevo grupo</Button>} />
      <Card>
        <Select className="mb-3 sm:w-72" value={companyId} onChange={(e) => setCompanyId(e.target.value)} aria-label="Empresa">
          <option value="">Todas las empresas</option>
          {L.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <DataTable
          rows={rows}
          rowKey={(g) => g.id}
          onRowClick={(g) => nav(`/grupos/${g.id}`)}
          empty="Aún no hay grupos."
          columns={[
            { key: 'n', header: 'Grupo', primary: true, render: (g) => <span className="font-medium">{g.name}</span> },
            { key: 'c', header: '¿Quién paga?', render: (g) => payerShort((ownRule(groupRules, 'grupo', g.id) ?? ownRule(groupRules, 'general', null))?.mode) },
            { key: 'r', header: 'Responsable', wideOnly: true, render: (g) => g.responsible ?? '—' },
            { key: 'w', header: 'Activos', align: 'right', render: (g) => L.workers.filter((w) => w.status === 'activo' && L.current.get(w.id)?.groupId === g.id).length },
            { key: 's', header: 'Estado', wideOnly: true, render: (g) => <Badge tone={g.active ? 'ok' : 'neutral'}>{g.active ? 'activo' : 'desactivado'}</Badge> },
            { key: 'b', header: 'Saldo del grupo', align: 'right', render: (g) => <Money value={bal.get(`grupo:${g.id}`) ?? 0} tone="debt" /> },
          ]}
        />
      </Card>
      {editing && <GroupModal group={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

export function GroupDetail() {
  const { id = '' } = useParams()
  const L = useLookups()
  const user = useUser()
  const nav = useNavigate()
  const bal = useBalances()
  const rules = useLiveQuery(() => db.payerRules.toArray())
  const { period, picker } = usePeriod()
  const [editing, setEditing] = useState<Partial<Group> | null>(null)
  const [ruleOpen, setRuleOpen] = useState(false)
  const g = L?.group(id)
  if (!L || !bal || !rules) return null
  if (!g) return <p>Grupo no encontrado.</p>
  const workers = L.workers.filter((w) => w.status === 'activo' && L.current.get(w.id)?.groupId === id)
  const manage = can(user, 'gestionarEmpresas')
  const own = activeRules(rules, 'grupo', id)
  return (
    <div className="flex flex-col gap-4">
      <Link to="/grupos" className="no-print inline-flex items-center gap-1 text-sm text-primary"><ArrowLeft size={16} /> Grupos</Link>
      <PageHeader title={g.name} subtitle={<>{L.company(g.companyId)?.name}{g.responsible && ` · Responsable: ${g.responsible}`}</>} actions={manage && <Button variant="secondary" onClick={() => setEditing(g)}><Pencil size={16} /> Editar</Button>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="¿Quién paga la comida de este grupo?" className="lg:col-span-2" actions={manage && <Button size="sm" variant="ghost" onClick={() => setRuleOpen(true)}>Opciones avanzadas</Button>}>
          <PayerChoice scope="grupo" id={g.id} />
          {own.some((r) => r.mealTypeId || r.mode === 'mixto') && <div className="mt-3 text-sm"><RulesList rules={own} /></div>}
          <p className="mt-2 text-xs text-muted">Si una persona del grupo paga distinto, cámbialo en su ficha de trabajador.</p>
        </Card>
        <Card title={`Trabajadores activos (${workers.length})`}>
          <DataTable
            rows={workers}
            rowKey={(w) => w.id}
            onRowClick={(w) => nav(`/trabajadores/${w.id}`)}
            empty="Sin trabajadores activos."
            columns={[
              { key: 'n', header: 'Trabajador', primary: true, render: (w) => fullName(w) },
              { key: 'd', header: 'DNI', render: (w) => w.docNumber },
              { key: 'b', header: 'Saldo propio', align: 'right', render: (w) => <Money value={bal.get(`trabajador:${w.id}`) ?? 0} tone="debt" /> },
            ]}
          />
        </Card>
      </div>
      {picker}
      <AccountPanel type="grupo" id={id} period={period} title={`${g.name} · ${L.company(g.companyId)?.name}`} />
      {editing && <GroupModal group={editing} onClose={() => setEditing(null)} />}
      <PayerRuleModal open={ruleOpen} onClose={() => setRuleOpen(false)} scope="grupo" scopeId={id} name={g.name} />
    </div>
  )
}

