import { X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { BusinessError } from '../lib/engine'
import { money } from '../lib/money'

export function cx(...xs: (string | false | null | undefined)[]) {
  return xs.filter(Boolean).join(' ')
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'success'

export function Button({ variant = 'primary', size = 'md', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg' }) {
  const v = {
    primary: 'bg-primary text-on-primary hover:bg-primary-hover',
    success: 'bg-ok text-white hover:opacity-90 dark:text-bg',
    secondary: 'bg-surface text-ink border border-line hover:bg-bg',
    danger: 'bg-bad text-white hover:opacity-90 dark:text-bg',
    ghost: 'text-ink hover:bg-bg',
  }[variant]
  const s = { sm: 'h-9 px-3 text-sm', md: 'h-11 px-4 text-sm', lg: 'h-14 px-6 text-base' }[size]
  return <button className={cx('inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', v, s, className)} {...p} />
}

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('flex flex-col gap-1.5', className)}>
      <span className="text-sm font-medium text-ink">{label}</span>
      {children}
      {hint && !error && <span className="text-xs text-muted">{hint}</span>}
      {error && <span className="text-xs text-bad">{error}</span>}
    </label>
  )
}

const inputCls = 'h-11 w-full rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25'

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return <input className={cx(inputCls, className)} {...p} />
}

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(inputCls, 'pr-8', className)} {...p}>
      {children}
    </select>
  )
}

export function Textarea(p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(inputCls, 'h-auto min-h-20 py-2')} {...p} />
}

export function Card({ children, className, title, actions }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cx('elev rounded-2xl border border-line bg-surface', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Badge({ tone = 'neutral', children }: { tone?: 'ok' | 'bad' | 'warn' | 'info' | 'neutral'; children: ReactNode }) {
  const t = { ok: 'bg-ok/10 text-ok', bad: 'bg-bad/10 text-bad', warn: 'bg-warn/10 text-warn', info: 'bg-info/10 text-info', neutral: 'bg-muted/10 text-muted' }[tone]
  return <span className={cx('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold', t)}>{children}</span>
}

export function Money({ value, tone }: { value: number; tone?: 'auto' | 'debt' }) {
  const color = tone === 'debt' ? (value > 0 ? 'text-bad' : value < 0 ? 'text-ok' : 'text-ok') : ''
  return <span className={cx('num whitespace-nowrap', color)}>{money(value)}</span>
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'bad' | 'warn' }) {
  const c = tone ? { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn' }[tone] : 'text-ink'
  return (
    <div className="elev rounded-2xl border border-line bg-surface p-4">
      <div className="text-sm text-muted">{label}</div>
      <div className={cx('num mt-1 text-2xl font-semibold tracking-tight', c)}>{value}</div>
      {sub && <div className="mt-1 text-xs text-muted">{sub}</div>}
    </div>
  )
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-muted md:text-base">{subtitle}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line p-6 text-center text-sm text-muted">{children}</div>
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx('max-h-[92vh] w-full overflow-auto rounded-t-2xl bg-surface shadow-xl sm:rounded-2xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <header className="sticky top-0 flex items-center justify-between border-b border-line bg-surface px-4 py-3">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          <button aria-label="Cerrar" className="rounded-lg p-2 hover:bg-bg" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="p-4">{children}</div>
        {footer && <footer className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-line bg-surface px-4 py-3">{footer}</footer>}
      </div>
    </div>
  )
}

/* ---------- Tabla responsive: tabla en tablet/PC, tarjetas en celular ---------- */

export interface Column<T> {
  key: string
  header: string
  render: (row: T) => ReactNode
  align?: 'right' | 'left'
  /** Ocultar en pantallas medianas */
  wideOnly?: boolean
  /** Principal en la tarjeta móvil */
  primary?: boolean
}

export function DataTable<T>({ rows, columns, rowKey, onRowClick, empty = 'Sin registros.', footer }: { rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string; onRowClick?: (r: T) => void; empty?: string; footer?: ReactNode }) {
  if (!rows.length) return <Empty>{empty}</Empty>
  const primary = columns.filter((c) => c.primary)
  const rest = columns.filter((c) => !c.primary)
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              {columns.map((c) => (
                <th key={c.key} className={cx('px-3 py-2 font-semibold', c.align === 'right' && 'text-right', c.wideOnly && 'hidden lg:table-cell')}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} onClick={onRowClick && (() => onRowClick(r))} className={cx('border-b border-line/70 last:border-0', onRowClick && 'cursor-pointer hover:bg-bg')}>
                {columns.map((c) => (
                  <td key={c.key} className={cx('px-3 py-2.5', c.align === 'right' && 'num text-right', c.wideOnly && 'hidden lg:table-cell')}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {footer && <tfoot className="border-t-2 border-line font-semibold">{footer}</tfoot>}
        </table>
      </div>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => (
          <li key={rowKey(r)}>
            <div role={onRowClick ? 'button' : undefined} onClick={onRowClick && (() => onRowClick(r))} className={cx('rounded-lg border border-line p-3', onRowClick && 'active:bg-bg')}>
              <div className="flex items-start justify-between gap-2 font-medium">
                {primary.map((c) => (
                  <div key={c.key} className={c.align === 'right' ? 'num text-right' : ''}>
                    {c.render(r)}
                  </div>
                ))}
              </div>
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                {rest.map((c) => (
                  <div key={c.key} className="contents">
                    <dt className="text-muted">{c.header}</dt>
                    <dd className={cx('text-right', c.align === 'right' && 'num')}>{c.render(r)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

/* ---------- Avisos ---------- */

type Toast = { id: number; tone: 'ok' | 'bad' | 'info'; text: string; action?: { label: string; run: () => void } }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {})

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([])
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random()
    setList((l) => [...l, { ...t, id }])
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), t.action ? 8000 : 3500)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-3 md:bottom-6">
        {list.map((t) => (
          <div key={t.id} className={cx('pointer-events-auto flex max-w-md items-center gap-3 rounded-lg px-4 py-3 text-sm text-white shadow-lg', t.tone === 'ok' ? 'bg-ok' : t.tone === 'bad' ? 'bg-bad' : 'bg-brand')}>
            <span>{t.text}</span>
            {t.action && (
              <button
                className="rounded-md bg-white/20 px-2 py-1 font-semibold hover:bg-white/30"
                onClick={() => {
                  t.action!.run()
                  setList((l) => l.filter((x) => x.id !== t.id))
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

export function useToast() {
  const push = useContext(ToastCtx)
  return {
    ok: (text: string, action?: Toast['action']) => push({ tone: 'ok', text, action }),
    info: (text: string) => push({ tone: 'info', text }),
    error: (e: unknown) => push({ tone: 'bad', text: e instanceof BusinessError ? e.message : e instanceof Error ? `Error: ${e.message}` : String(e) }),
  }
}

export function moneyText(c: number) {
  return money(c)
}

/** Mientras se calculan los datos: en vez de una pantalla en blanco. */
export function Loading({ text = 'Calculando…' }: { text?: string }) {
  return (
    <div role="progressbar" aria-label={text} className="flex flex-col items-center justify-center gap-3 py-20 text-muted">
      <div className="h-9 w-9 animate-spin rounded-full border-4 border-line border-t-primary" />
      <p className="text-sm">{text}</p>
    </div>
  )
}
