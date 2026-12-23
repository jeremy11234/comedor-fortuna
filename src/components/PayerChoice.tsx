import { useLiveQuery } from 'dexie-react-hooks'
import { Building2, HardHat, User } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useUser } from '../auth'
import { db, type PayerRule } from '../db/schema'
import { can, clearPayerRule, setPayerRule } from '../lib/engine'
import { MAIN_COMPANY } from '../lib/organize'
import { cx, useToast } from './ui'

type Simple = 'empresa' | 'grupo' | 'trabajador'
export const PAYER_OPTIONS: { mode: Simple; title: string; hint: string; icon: ReactNode }[] = [
  { mode: 'empresa', title: `Paga ${MAIN_COMPANY.replace(' 0', '')}`, hint: 'La mina paga su comida', icon: <Building2 size={20} /> },
  { mode: 'grupo', title: 'Paga su contrata', hint: 'La contrata paga lo de su gente', icon: <HardHat size={20} /> },
  { mode: 'trabajador', title: 'Campañista: paga él mismo', hint: 'Cada persona paga su propia cuenta', icon: <User size={20} /> },
]
export const payerShort = (m?: PayerRule['mode']) => (m === 'grupo' ? 'Su contrata' : m === 'trabajador' ? 'Él mismo (campañista)' : m === 'mixto' ? 'Mixto' : MAIN_COMPANY.replace(' 0', ''))

/** Regla general para todas las comidas que rige hoy en ese alcance, si existe. */
export function ownRule(rules: PayerRule[] | undefined, scope: string, id: string | null) {
  return rules?.find((r) => r.active && r.scope === scope && (r.scopeId ?? null) === id && !r.mealTypeId && !r.to)
}

/** Las 3 opciones de quién paga, en botones grandes. Para un trabajador, también "Como su grupo". */
export function PayerChoice({ scope, id, groupId }: { scope: 'grupo' | 'trabajador'; id: string; groupId?: string }) {
  const user = useUser()
  const toast = useToast()
  const rules = useLiveQuery(() => db.payerRules.toArray())
  const [busy, setBusy] = useState(false)
  if (!rules) return null
  const own = ownRule(rules, scope, id)
  const fromGroup = groupId ? ownRule(rules, 'grupo', groupId) ?? ownRule(rules, 'general', null) : ownRule(rules, 'general', null)
  const current: string = own ? own.mode : scope === 'trabajador' ? 'auto' : fromGroup?.mode ?? 'empresa'
  const editable = can(user, 'gestionarEmpresas')
  const choose = async (mode: Simple | 'auto') => {
    if (busy || mode === current) return
    setBusy(true)
    try {
      if (mode === 'auto') await clearPayerRule(db, user, scope, id)
      else if (scope === 'grupo' && mode === 'empresa' && !own) {
        /* ya es lo general */
      } else if (scope === 'grupo' && mode === 'empresa') await clearPayerRule(db, user, 'grupo', id)
      else await setPayerRule(db, user, { scope, scopeId: id, mode, from: '2000-01-01' })
      toast.ok('Listo. Las cuentas se actualizaron, salvo los periodos ya liquidados.')
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  const opts: { mode: Simple | 'auto'; title: string; hint: string; icon?: ReactNode }[] = [
    ...(scope === 'trabajador' ? [{ mode: 'auto' as const, title: 'Como su grupo', hint: payerShort(fromGroup?.mode) }] : []),
    ...PAYER_OPTIONS,
  ]
  return (
    <div className={cx('grid gap-2', scope === 'trabajador' ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3')}>
      {opts.map((o) => {
        const on = o.mode === current
        return (
          <button
            key={o.mode}
            disabled={!editable || busy}
            aria-pressed={on}
            onClick={() => choose(o.mode)}
            className={cx('flex min-h-16 flex-col items-start justify-center gap-0.5 rounded-lg border-2 px-3 py-2 text-left disabled:cursor-default', on ? 'border-primary bg-primary/10' : 'border-line bg-surface hover:border-primary/50', busy && 'opacity-60')}
          >
            <span className="flex items-center gap-2 font-semibold">{o.icon}{o.title}</span>
            <span className="text-xs text-muted">{o.hint}</span>
          </button>
        )
      })}
    </div>
  )
}
