import { useLiveQuery } from 'dexie-react-hooks'
import {
  BadgeCheck,
  UtensilsCrossed,
  BarChart3,
  CheckSquare,
  Building2,
  ClipboardList,
  FileText,
  HardDrive,
  History,
  LayoutDashboard,
  Tag,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  Table2,
  UserRound,
  Users,
  UsersRound,
  Wallet,
  X,
  Cloud,
  CloudOff,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { LOGIN_ENABLED, useAuth, useUser } from '../auth'
import { db } from '../db/schema'
import { can, type Permission } from '../lib/engine'
import { applyPayerSetup, ensureSectors, organizeOneCompany } from '../lib/organize'
import { ResetModal } from './ResetData'
import { CLOUD_ENABLED, onSyncState, syncNow, syncState, type SyncState } from '../lib/cloud'
import { applyUpdate, useUpdateWaiting } from '../lib/autoUpdate'
import { OneTimeExcelReload } from './ExcelImport'
import { ProfileButton, ProfilePicker, sectorsOf } from './Sector'
import { useLookups, useSectorId } from '../lib/hooks'
import { cx, useToast } from './ui'

interface Item {
  to: string
  label: string
  icon: ReactNode
  perm?: Permission
}

const SECTIONS: { title: string; items: Item[] }[] = [
  {
    title: 'Día a día',
    items: [
      { to: '/', label: 'Marcar comidas', icon: <CheckSquare size={18} />, perm: 'registrarConsumo' },
      { to: '/planilla', label: 'Cuadro de 14 días', icon: <Table2 size={18} />, perm: 'registrarConsumo' },
      { to: '/extras', label: 'Platos extras', icon: <UtensilsCrossed size={18} /> },
    ],
  },
  {
    title: 'Cuentas',
    items: [
      { to: '/cobrar', label: 'Cobrar (quién pagó)', icon: <BadgeCheck size={18} /> },
      { to: '/pendientes', label: 'Cuánto debe cada uno', icon: <ClipboardList size={18} /> },
      { to: '/pagos', label: 'Pagos recibidos', icon: <Wallet size={18} /> },
      { to: '/liquidaciones', label: 'Liquidaciones', icon: <FileText size={18} /> },
    ],
  },
  {
    title: 'Personal',
    items: [
      { to: '/trabajadores', label: 'Trabajadores', icon: <UserRound size={18} /> },
      { to: '/empresas', label: 'Sectores', icon: <Building2 size={18} /> },
      { to: '/grupos', label: 'Grupos', icon: <UsersRound size={18} /> },
    ],
  },
  {
    title: 'Más',
    items: [
      { to: '/resumen', label: 'Resumen', icon: <LayoutDashboard size={18} /> },
      { to: '/precio', label: 'Precio de las comidas', icon: <Tag size={18} /> },
      { to: '/consumos', label: 'Historial', icon: <History size={18} /> },
      { to: '/reportes', label: 'Reportes', icon: <BarChart3 size={18} /> },
      ...(LOGIN_ENABLED ? [{ to: '/usuarios', label: 'Usuarios y permisos', icon: <Users size={18} />, perm: 'usuarios' as Permission }] : []),
      { to: '/configuracion', label: 'Configuración y copias', icon: <Settings size={18} /> },
    ],
  },
]

const ROLE_LABEL = { admin: 'Administrador', contador: 'Contador', encargado: 'Encargado del comedor', supervisor: 'Supervisor', consulta: 'Consulta' }

function useDark() {
  const [dark, setDark] = useState(() => localStorage.getItem('fortuna-theme') === 'dark')
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('fortuna-theme', dark ? 'dark' : 'light')
  }, [dark])
  return [dark, setDark] as const
}

function SyncStatus() {
  const [st, setSt] = useState<SyncState>(syncState())
  useEffect(() => {
    const off = onSyncState(setSt)
    return () => { off() }
  }, [])
  if (!CLOUD_ENABLED) return null
  const map: Record<SyncState['status'], { text: string; cls: string }> = {
    apagado: { text: '', cls: '' },
    'sin-sesion': { text: 'Sin sesión', cls: 'bg-warn/15 text-warn' },
    sincronizando: { text: 'Enviando…', cls: 'bg-info/15 text-info' },
    'al-dia': { text: st.pending ? `${st.pending} por enviar` : 'Al día', cls: st.pending ? 'bg-info/15 text-info' : 'bg-ok/15 text-ok' },
    'sin-internet': { text: st.pending ? `Sin internet · ${st.pending} por enviar` : 'Sin internet', cls: 'bg-warn/15 text-warn' },
    error: { text: 'Error al enviar', cls: 'bg-bad/15 text-bad' },
  }
  const m = map[st.status]
  return (
    <button type="button" onClick={() => void syncNow()} title={st.error ?? 'Tocar para enviar y recibir ahora'} aria-label={`Conexión: ${m.text}`} className={cx('flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-medium sm:py-1', m.cls)}>
      {st.status === 'sin-internet' ? <CloudOff size={14} /> : <Cloud size={14} />}
      <span className="hidden whitespace-nowrap sm:inline">{m.text}</span>
    </button>
  )
}

/** Versión nueva esperando a que nadie use la app; tocar para no esperar. */
function UpdateStatus({ menu }: { menu?: boolean }) {
  if (!useUpdateWaiting()) return null
  const label = 'Hay una versión nueva. Tocar para actualizar ahora'
  // en el celular va en el menú "Más": en la cabecera taparía el nombre del sector
  if (menu) return (
    <button type="button" onClick={applyUpdate} aria-label={label} className="mx-3 flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-white/15 text-sm font-semibold text-white">
      <RefreshCw size={16} /> Actualizar la app
    </button>
  )
  return (
    <button type="button" onClick={applyUpdate} title="Se actualiza sola cuando nadie la esté usando. Tocar para hacerlo ahora." aria-label={label} className="hidden items-center gap-1.5 whitespace-nowrap rounded-full bg-info/15 px-2.5 py-1 text-xs font-medium text-info sm:flex">
      <RefreshCw size={14} /> Actualizar
    </button>
  )
}

function BackupStatus() {
  const last = useLiveQuery(() => db.settings.get('lastBackupAt'))
  const count = useLiveQuery(() => db.consumptions.count())
  if (last === undefined && count === undefined) return null
  const at = last?.value as string | undefined
  const days = at ? Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000) : null
  const stale = !count ? false : days === null || days >= 1
  return (
    <NavLink to="/configuracion" aria-label="Copia de seguridad" className={cx('flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-medium sm:py-1', stale ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok')}>
      <HardDrive size={14} />
      <span className="hidden whitespace-nowrap sm:inline">{days === null ? (count ? 'Sin copia' : 'Datos locales') : days === 0 ? 'Copia de hoy' : `Copia: hace ${days} d`}</span>
    </NavLink>
  )
}

export function Layout() {
  const user = useUser()
  const { signOut } = useAuth()
  const [dark, setDark] = useDark()
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  const toast = useToast()
  // el usuario pidió (22/12/2026) empezar de cero: se le pregunta una sola vez al abrir
  const offer = useLiveQuery(async () => ({ s: (await db.settings.get('resetOffer'))?.value, n: await db.consumptions.count() }))
  const [resetOpen, setResetOpen] = useState(false)
  useEffect(() => {
    if (!CLOUD_ENABLED && offer && !offer.s && offer.n > 0) setResetOpen(true)
  }, [offer?.s, offer?.n])
  const closeReset = () => {
    setResetOpen(false)
    db.settings.put({ key: 'resetOffer', value: 'preguntado' })
  }
  useEffect(() => {
    organizeOneCompany(db, user)
      .then(async (changed) => {
        if (changed) toast.ok('Ordené tus datos en Minera Fortuna 0.')
        const n = await applyPayerSetup(db, user)
        if (n) toast.ok('Actualicé quién paga: cada contrata paga lo de su gente, los campañistas pagan lo suyo y el resto lo paga la mina.')
        if (await ensureSectors(db, user)) toast.ok('Ahora hay dos sectores: Fortuna 0 (tus trabajadores de siempre) y Fortuna Cortada (vacío por ahora).')
      })
      .catch(toast.error)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id])
  useEffect(() => setOpen(false), [loc.pathname])
  const L = useLookups()
  const sectorId = useSectorId()
  const [picking, setPicking] = useState(false)
  const sectors = L ? sectorsOf(L) : []
  const mustPick = sectors.length > 1 && !sectors.some((c) => c.id === sectorId)
  const sections = SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => !i.perm || can(user, i.perm)) })).filter((s) => s.items.length)

  const nav = (
    <nav className="flex flex-col gap-5">
      {sections.map((s) => (
        <div key={s.title}>
          <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-white/50">{s.title}</div>
          <ul className="flex flex-col gap-0.5">
            {s.items.map((i) => (
              <li key={i.to}>
                <NavLink end={i.to === '/'} to={i.to} className={({ isActive }) => cx('flex h-10 items-center gap-3 rounded-lg px-3 text-sm', isActive ? 'bg-white/15 font-semibold text-white' : 'text-white/80 hover:bg-white/10')}>
                  {i.icon}
                  {i.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )

  const brand = (
    <div className="flex items-center gap-2.5 px-3">
      <img src="./icon.svg" alt="" className="h-8 w-8 rounded-lg ring-1 ring-white/20" />
      <div className="leading-tight">
        <div className="text-sm font-semibold text-white">Comedor Fortuna</div>
        <div className="text-[11px] text-white/60">Gestión contable</div>
      </div>
    </div>
  )

  const bottom: Item[] = [
    ...(can(user, 'registrarConsumo') ? [{ to: '/', label: 'Marcar', icon: <CheckSquare size={22} /> }, { to: '/planilla', label: 'Cuadro', icon: <Table2 size={22} /> }] : [{ to: '/resumen', label: 'Resumen', icon: <LayoutDashboard size={22} /> }]),
    { to: '/cobrar', label: 'Cobrar', icon: <BadgeCheck size={22} /> },
    { to: '/trabajadores', label: 'Personal', icon: <UserRound size={22} /> },
  ]

  return (
    <div className="flex min-h-full">
      {/* Barra lateral: tablet (plegable) y computadora */}
      <aside className="no-print sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-6 overflow-y-auto bg-brand py-4 lg:flex">
        {brand}
        <div className="px-2">{nav}</div>
      </aside>

      {open && (
        <div className="no-print fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setOpen(false)}>
          <aside className="flex h-full w-72 flex-col gap-6 overflow-y-auto bg-brand py-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between pr-3">
              {brand}
              <button aria-label="Cerrar menú" className="rounded-lg p-2 text-white hover:bg-white/10" onClick={() => setOpen(false)}>
                <X size={20} />
              </button>
            </div>
            <UpdateStatus menu />
            <div className="px-2">{nav}</div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-line bg-surface/95 px-3 backdrop-blur md:px-6">
          <button aria-label="Abrir menú" className="rounded-lg p-2 hover:bg-bg lg:hidden" onClick={() => setOpen(true)}>
            <Menu size={20} />
          </button>
          {L && <ProfileButton L={L} onOpen={() => setPicking(true)} />}
          <div className="ml-auto flex items-center gap-2">
            <UpdateStatus />
            <SyncStatus />
            {!CLOUD_ENABLED && <BackupStatus />}
            <button aria-label={dark ? 'Modo claro' : 'Modo oscuro'} className="rounded-lg p-2 hover:bg-bg" onClick={() => setDark(!dark)}>
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            {LOGIN_ENABLED && (
              <>
                <div className="hidden text-right leading-tight sm:block">
                  <div className="text-sm font-medium">{user.name}</div>
                  <div className="text-xs text-muted">{ROLE_LABEL[user.role]}</div>
                </div>
                <button aria-label="Cerrar sesión" title="Cerrar sesión" className="rounded-lg p-2 hover:bg-bg" onClick={signOut}>
                  <LogOut size={18} />
                </button>
              </>
            )}
          </div>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-7xl flex-1 px-3 pb-24 pt-4 md:px-6 lg:pb-8">
          <Outlet />
        </main>
      </div>

      <ResetModal open={resetOpen && !mustPick} onClose={closeReset} />
      <OneTimeExcelReload />
      {L && <ProfilePicker L={L} open={picking || mustPick} forced={mustPick} onClose={() => setPicking(false)} />}
      {/* Barra inferior: celular y tablet */}
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden" style={{ gridTemplateColumns: `repeat(${bottom.length + 1}, 1fr)` }}>
        {bottom.map((i) => (
          <NavLink key={i.to} end={i.to === '/'} to={i.to} className={({ isActive }) => cx('group flex h-16 flex-col items-center justify-center gap-0.5 text-xs', isActive ? 'active font-semibold text-primary' : 'text-muted')}>
            <span className="flex h-8 w-14 items-center justify-center rounded-full group-[.active]:bg-primary/10">{i.icon}</span>
            {i.label}
          </NavLink>
        ))}
        <button className="flex h-16 flex-col items-center justify-center gap-0.5 text-xs text-muted" onClick={() => setOpen(true)}>
          <span className="flex h-8 w-14 items-center justify-center"><Menu size={22} /></span>
          Más
        </button>
      </nav>
    </div>
  )
}
