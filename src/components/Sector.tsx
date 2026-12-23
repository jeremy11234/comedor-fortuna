import { useLiveQuery } from 'dexie-react-hooks'
import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { db } from '../db/schema'
import type { Company } from '../db/schema'
import { MAIN_COMPANY } from '../lib/organize'
import { setSectorId, type Lookups } from '../lib/hooks'
import { cx } from './ui'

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

/** Botón de perfil en la cabecera: grande, para que siempre se vea en qué sector estás. */
export function ProfileButton({ L, onOpen }: { L: Lookups; onOpen: () => void }) {
  const list = sectorsOf(L)
  const [current] = useSector(L)
  const c = list.find((x) => x.id === current)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none sm:gap-3">
      <img src="./icon.svg" alt="" className="hidden h-9 w-9 shrink-0 rounded-xl sm:block lg:hidden" />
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
  if (!open) return null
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
                onClick={() => { set(c.id); onClose() }}
                className={cx('flex items-center gap-4 rounded-2xl border-2 p-4 text-left transition-colors', on ? 'border-primary bg-primary/5' : 'border-line hover:border-primary')}
              >
                <span className={cx('flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-lg font-bold', on ? 'bg-primary text-on-primary' : 'bg-brand text-white')}>
                  {sectorLabel(c.name).replace('Fortuna ', '').slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold">{sectorLabel(c.name)}</span>
                  <span className="block text-sm text-muted">{n ? `${n} trabajadores` : 'Todavía sin trabajadores'}</span>
                </span>
                {on && <Check size={22} className="text-primary" />}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
