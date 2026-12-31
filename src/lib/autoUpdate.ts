import { useEffect, useState } from 'react'
import { CLOUD_ENABLED, onSyncState, syncState, type SyncState } from './cloud'

/**
 * La app se pone al día sola, sin cerrarla:
 * - busca versión nueva cada 10 minutos, al volver a la app y al volver el internet;
 * - cuando ya está descargada, espera a que nadie la esté usando y se recarga;
 * - vuelve a la misma pantalla, con el mismo día, grupo, periodo y búsqueda (useKept).
 */

const CHECK_EVERY = 10 * 60_000
/** Sin tocar la pantalla este tiempo, se considera que nadie la está usando. */
export const IDLE = 2 * 60_000
/** Un formulario abandonado sin nada escrito deja de frenar la actualización. */
const ABANDONED = 30 * 60_000
/** Nunca se recarga sola dos veces seguidas. */
const MIN_BETWEEN = 5 * 60_000
/** Pantallas con formulario a la vista (en las demás se llena en una ventana aparte). */
const FORM_ROUTES = /^#\/(registrar|extras|precio|configuracion)\b/

export interface Snapshot {
  /** Milisegundos desde el último toque, tecla o desplazamiento. */
  idle: number
  /** Hay una ventana abierta, una contraseña a medio escribir o un proceso largo en marcha. */
  busy: boolean
  /** Se tocó el formulario de esta pantalla. */
  touched: boolean
  /** Hay algo escrito en esta pantalla. */
  typed: boolean
  online: boolean
  sync: Pick<SyncState, 'status' | 'pending'>
  sinceLast: number
}

/** ¿Se puede recargar ahora sin cortar nada? */
export function canReload(s: Snapshot): boolean {
  if (s.idle < IDLE || s.busy || !s.online || s.sinceLast < MIN_BETWEEN) return false
  if (s.touched && (s.typed || s.idle < ABANDONED)) return false
  if (s.sync.status === 'sincronizando' || s.sync.status === 'sin-internet') return false
  // con un error al enviar no se espera: lo pendiente está guardado y quizá la versión nueva lo corrige
  return s.sync.pending === 0 || s.sync.status === 'error'
}

/* ---------------------------------------------------------------- Lo que se conserva al recargar */

const KEEP = 'fortuna-update-keep'
const LAST = 'fortuna-update-at'
const SCROLL = 'scroll'
const live = new Map<string, unknown>()
const kept: Record<string, unknown> = (() => {
  try {
    const raw = sessionStorage.getItem(KEEP)
    sessionStorage.removeItem(KEEP)
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
  } catch {
    return {}
  }
})()

/** Como useState, pero el valor sobrevive a la recarga de una actualización (no a cerrar la app). */
export function useKept<T>(name: string, initial: T | (() => T)) {
  const [key] = useState(() => `${location.hash || '#/'}|${name}`)
  const state = useState<T>(() => (key in kept ? (kept[key] as T) : typeof initial === 'function' ? (initial as () => T)() : initial))
  const value = state[0]
  useEffect(() => {
    delete kept[key] // solo sirve la primera vez que se abre la pantalla
    live.set(key, value)
    return () => { live.delete(key) }
  }, [key, value])
  return state
}

function restoreScroll() {
  const y = Number(kept[SCROLL] ?? 0)
  delete kept[SCROLL]
  if (!y) return
  let tries = 0
  const t = setInterval(() => {
    if (activity > 0 || ++tries > 50) return clearInterval(t)
    if (document.documentElement.scrollHeight < y + innerHeight) return // la lista todavía está cargando
    clearInterval(t)
    scrollTo(0, y)
  }, 100)
}

/* ---------------------------------------------------------------- Espera del momento libre */

let waiting = false
/** 0 = todavía nadie tocó nada desde que se abrió. */
let activity = 0
let touched = false
const watchers = new Set<() => void>()

const typedInForm = () => [...document.querySelectorAll<HTMLInputElement>('main input, main textarea')].some((x) => !['date', 'checkbox', 'radio', 'file', 'search'].includes(x.type) && x.value.trim() !== '')

function snapshot(): Snapshot {
  // la barra de avance de Marcar comidas (con aria-valuemin) siempre está: no es un proceso en marcha
  const busy =
    !!document.querySelector('[aria-modal="true"], [role="status"], [role="progressbar"]:not([aria-valuemin])') ||
    [...document.querySelectorAll<HTMLInputElement>('form input, input[type="password"]')].some((x) => x.value !== '')
  return {
    idle: Date.now() - activity,
    busy,
    touched,
    typed: typedInForm(),
    online: navigator.onLine,
    sync: CLOUD_ENABLED ? syncState() : { status: 'apagado', pending: 0 },
    sinceLast: Date.now() - Number(sessionStorage.getItem(LAST) ?? 0),
  }
}

/** Recarga con la versión nueva, conservando la pantalla. */
export function applyUpdate() {
  try {
    sessionStorage.setItem(KEEP, JSON.stringify({ ...Object.fromEntries(live), [SCROLL]: scrollY }))
    sessionStorage.setItem(LAST, String(Date.now()))
  } catch { /* sin espacio: se recarga igual */ }
  location.reload()
}

const tryNow = () => { if (waiting && canReload(snapshot())) applyUpdate() }

export function startAutoUpdate() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const sw = navigator.serviceWorker
  // la primera instalación también "toma el control", pero no es una actualización
  let controlled = !!sw.controller
  sw.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return }
    waiting = true
    for (const f of watchers) f()
    tryNow()
  })

  const used = () => { activity = Date.now() }
  for (const e of ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove'] as const) window.addEventListener(e, used, { capture: true, passive: true })
  const touch = (e: Event) => { if (FORM_ROUTES.test(location.hash) && (e.target as Element | null)?.closest?.('main')) touched = true }
  window.addEventListener('pointerdown', touch, true)
  window.addEventListener('input', touch, true)
  window.addEventListener('hashchange', () => { touched = false })
  restoreScroll()

  void sw.register('./sw.js', { scope: './' }).then((reg) => {
    let last = Date.now()
    const check = (gap: number) => {
      if (!navigator.onLine || Date.now() - last < gap) return
      last = Date.now()
      reg.update().catch(() => {}) // sin señal: se intenta en la próxima
    }
    setInterval(() => check(CHECK_EVERY), 60_000)
    window.addEventListener('online', () => check(0))
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      tryNow()
      check(60_000)
    })
  }).catch(() => {})
  setInterval(tryNow, 5_000)
  onSyncState((s) => { if (s.status === 'al-dia') tryNow() })
}

/** Hay una versión nueva esperando un momento libre. */
export function useUpdateWaiting() {
  const [on, setOn] = useState(waiting)
  useEffect(() => {
    const f = () => setOn(true)
    watchers.add(f)
    return () => { watchers.delete(f) }
  }, [])
  return on
}
