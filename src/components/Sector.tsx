import { useLiveQuery } from 'dexie-react-hooks'
import { Check, ChevronDown, Eye, EyeOff, Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import { db } from '../db/schema'
import type { Company } from '../db/schema'
import { CORTADA, MAIN_COMPANY } from '../lib/organize'
import { setSectorId, type Lookups } from '../lib/hooks'
import { CLOUD_ENABLED, checkPassword } from '../lib/cloud'
import { Button, cx } from './ui'

const KEY = 'fortuna-sector'

/** Sectores de trabajo (Fortuna 0, Fortuna Cortada): cada empresa activa es un sector. */
export function sectorsOf(L: Lookups): Company[] {
  return L.allCompanies.filter((c) => c.active).sort((a, b) => (a.name === MAIN_COMPANY ? -1 : b.name === MAIN_COMPANY ? 1 : a.name.localeCompare(b.name)))
}

export const sectorLabel = (name: string) => name.replace(/^Minera\s+/i, '')

/** Sector elegido; se recuerda en el equipo y es el mismo en todas las pantallas. */
export function useSector(L: Lookups | undefined): [string, (id: string) => void] {
  const [id, setId] = useState(() => localStorage.getItem(KEY) ?? '')
  useEffect(() => {
    const on = () => setId(localStorage.getItem(KEY) ?? '')
    window.addEventListener('fortuna-sector', on)
    return () => window.removeEventListener('fortuna-sector', on)
  }, [])
  const list = L ? sectorsOf(L) : []
  const current = list.find((c) => c.id === id)?.id ?? list[0]?.id ?? ''
  const set = (v: string) => setSectorId(v)
  return [current, set]
}

/** Botones grandes para cambiar de sector. No se muestra si hay un solo sector. */
export function SectorTabs({ L, value, onChange }: { L: Lookups; value: string; onChange: (id: string) => void }) {
  const list = sectorsOf(L)
  if (list.length < 2) return null
  return (
    <div role="tablist" aria-label="Sector" className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-surface p-1">
      {list.map((c) => (
        <button
          key={c.id}
          role="tab"
          aria-selected={c.id === value}
          onClick={() => onChange(c.id)}
          className={cx('h-11 min-w-0 truncate rounded-lg px-2 text-base font-semibold transition', c.id === value ? 'bg-brand text-white shadow-sm' : 'text-muted hover:bg-bg')}
        >
          {sectorLabel(c.name)}
        </button>
      ))}
    </div>
  )
}

/** A qué sector pertenece una selección "g:grupo" o "c:empresa". */
export function sectorOfScope(L: Lookups, scope: string): string | undefined {
  const [k, sid] = scope.split(':')
  return k === 'g' ? L.group(sid)?.companyId : k === 'c' ? sid : undefined
}

/** Grupo con el que se abre un sector: Cortada abre con todos sus grupos; los demás, sin elegir. */
export function defaultScope(L: Pick<Lookups, 'allCompanies'> | undefined, sector: string): string {
  return L?.allCompanies.some((c) => c.id === sector && c.name === CORTADA) ? `c:${sector}` : ''
}

/**
 * Grupo elegido en una pantalla. Mientras no se elija otro vale el del sector (defaultScope)
 * o, si no tiene, `saved`. Al cambiar de sector se vuelve a empezar.
 */
export function useScope(L: Lookups | undefined, sector: string, saved?: () => string): [string, (scope: string) => void] {
  const [picked, setPicked] = useState<{ sector: string; scope: string } | null>(null)
  useEffect(() => setPicked(null), [sector])
  const scope = picked?.sector === sector ? picked.scope : defaultScope(L, sector) || saved?.() || ''
  return [scope, (v) => setPicked({ sector, scope: v })]
}

/** Botón de perfil en la cabecera: grande, para que siempre se vea en qué sector estás. */
export function ProfileButton({ L, onOpen }: { L: Lookups; onOpen: () => void }) {
  const list = sectorsOf(L)
  const [current] = useSector(L)
  const c = list.find((x) => x.id === current)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none sm:gap-3">
      <img src="./icon.svg" alt="" className="h-9 w-9 shrink-0 rounded-xl shadow-sm lg:hidden" />
      <span className="hidden text-base font-semibold md:block lg:hidden">Comedor Fortuna</span>
      {c && (
        <button
          onClick={onOpen}
          disabled={list.length < 2}
          aria-label={`Sector: ${sectorLabel(c.name)}. Tocar para cambiar`}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-2xl border-2 border-primary/40 bg-primary/10 py-1 pl-3 pr-2 text-left transition-colors hover:border-primary disabled:hover:border-primary/40"
        >
          <span className="min-w-0 leading-tight">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted">Sector</span>
            <span className="block truncate text-lg font-bold text-primary sm:text-xl">{sectorLabel(c.name)}</span>
          </span>
          {list.length > 1 && (
            <span className="flex shrink-0 items-center gap-0.5 rounded-lg bg-primary px-2 py-1 text-xs font-semibold text-on-primary">
              <span className="hidden sm:inline">Cambiar</span> <ChevronDown size={16} />
            </span>
          )}
        </button>
      )}
    </div>
  )
}

/** Elegir perfil: al abrir la app por primera vez, o al tocar el botón de la cabecera. */
export function ProfilePicker({ L, open, forced, onClose }: { L: Lookups; open: boolean; forced?: boolean; onClose: () => void }) {
  const list = sectorsOf(L)
  const [current, set] = useSector(L)
  const counts = useLiveQuery(async () => {
    const m = new Map<string, Set<string>>()
    for (const a of await db.assignments.toArray()) {
      const s = m.get(a.companyId) ?? new Set<string>()
      s.add(a.workerId)
      m.set(a.companyId, s)
    }
    return m
  }, [])
  const [asking, setAsking] = useState<Company | null>(null)
  useEffect(() => { if (!open) setAsking(null) }, [open])
  if (!open) return null
  const pick = (c: Company) => {
    // cambiar de un sector a otro pide la contraseña del comedor (la primera elección, al entrar, no)
    if (!forced && c.id !== current && CLOUD_ENABLED) return setAsking(c)
    set(c.id)
    onClose()
  }
  if (asking) return <SectorPassword sector={sectorLabel(asking.name)} onOk={() => { set(asking.id); setAsking(null); onClose() }} onCancel={() => { setAsking(null); onClose() }} />
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={forced ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-label="Elegir sector" className="w-full max-w-lg rounded-t-3xl bg-surface p-5 pb-8 shadow-xl sm:rounded-3xl sm:pb-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center gap-3">
          <img src="./icon.svg" alt="" className="h-10 w-10 rounded-xl" />
          <div>
            <h2 className="text-xl font-bold tracking-tight">¿En qué sector vas a trabajar?</h2>
            <p className="text-sm text-muted">Cada sector tiene su propia gente y sus cuentas. No se mezclan.</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3">
          {list.map((c) => {
            const n = counts?.get(c.id)?.size ?? 0
            const on = c.id === current && !forced
            return (
              <button
                key={c.id}
                onClick={() => pick(c)}
                className={cx('flex items-center gap-4 rounded-2xl border-2 p-4 text-left transition-colors', on ? 'border-primary bg-primary/5' : 'border-line hover:border-primary')}
              >
                <span className={cx('flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-lg font-bold', on ? 'bg-primary text-on-primary' : 'bg-brand text-white')}>
                  {sectorLabel(c.name).replace('Fortuna ', '').slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold">{sectorLabel(c.name)}</span>
                  <span className="block text-sm text-muted">{n ? `${n} trabajadores` : 'Todavía sin trabajadores'}</span>
                </span>
                {on ? <Check size={22} className="text-primary" /> : !forced && CLOUD_ENABLED && <Lock size={18} className="text-muted" aria-label="Pide contraseña" />}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** Pide la contraseña del comedor antes de pasar a otro sector. */
function SectorPassword({ sector, onOk, onCancel }: { sector: string; onOk: () => void; onCancel: () => void }) {
  const [pw, setPw] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!pw) return
    setBusy(true); setError('')
    try {
      if (await checkPassword(pw)) onOk()
      else { setError('Contraseña incorrecta.'); setPw('') }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onCancel}>
      <form role="dialog" aria-modal="true" aria-label="Contraseña para cambiar de sector" onSubmit={submit} className="w-full max-w-sm rounded-t-3xl bg-surface p-5 pb-8 shadow-xl sm:rounded-3xl sm:pb-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Lock size={22} /></span>
          <div>
            <h2 className="text-lg font-bold">Cambiar a {sector}</h2>
            <p className="text-sm text-muted">Escribe la contraseña del comedor.</p>
          </div>
        </div>
        <div className="relative mt-4">
          <input
            autoFocus
            type={show ? 'text' : 'password'}
            autoComplete="current-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            aria-label="Contraseña"
            className="h-12 w-full rounded-xl border border-line bg-bg px-3 pr-12 text-base outline-none focus:border-primary"
          />
          <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Ocultar contraseña' : 'Ver contraseña'} className="absolute right-1 top-1 grid h-10 w-10 place-items-center rounded-lg text-muted hover:bg-surface">
            {show ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-sm font-medium text-bad">{error}</p>}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button type="submit" disabled={!pw || busy}>{busy ? 'Comprobando…' : 'Cambiar'}</Button>
        </div>
      </form>
    </div>
  )
}
